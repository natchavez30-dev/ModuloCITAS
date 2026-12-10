/**
 * MÓDULO DE CITAS CEDIS · SUPERISSSTE — versión Google Sheets + Apps Script
 * Servidor: guarda los datos en las hojas de esta hoja de cálculo y aplica TODAS las reglas aquí
 * (la pantalla solo muestra; nada de lo que haga el navegador se toma como válido sin revisarse).
 *
 * Publicación: Implementar > Nueva implementación > Aplicación web
 *   Ejecutar como: YO · Quién tiene acceso: Cualquier persona
 * Las hojas NO deben compartirse con nadie más (guardan contraseñas cifradas).
 */

var TZ = 'America/Mexico_City';
var OFFSET_MX_H = 6;                 // México ya no usa horario de verano: siempre UTC-6
var MIN_INACTIVIDAD = 30;            // la sesión se cierra tras 30 min sin actividad
var VIDA_SESION_SEG = 21600;         // máximo que permite CacheService (6 h)
var MAX_INTENTOS = 5, VENTANA_SEG = 900, BLOQUEO_SEG = 900;
var ITER_HASH = 400;                 // vueltas del cifrado de contraseñas (sube la seguridad, baja la velocidad)

var COLS = {
  Perfiles: ['id', 'rol', 'nombre', 'tipo', 'correo_contacto', 'telefono', 'activo', 'debe_cambiar_password', 'sesion_v', 'pw_sal', 'pw_hash', 'creado_en', 'actualizado_en', 'usuario', 'num_prov', 'comprador', 'tipo_entrega'],
  Citas: ['id', 'proveedor_id', 'fecha', 'hora', 'estado', 'pedido', 'cajas', 'tarimas', 'tipo_unidad', 'placas', 'chofer', 'telefono_chofer', 'notas', 'motivo_cancelacion', 'creado_por', 'creado_en', 'actualizado_en'],
  Solicitudes: ['id', 'cita_id', 'proveedor_id', 'motivo', 'fecha_preferida', 'estado', 'respuesta', 'creada_en', 'resuelta_en', 'resuelta_por'],
  Bloqueos: ['fecha', 'motivo', 'creado_por', 'creado_en'],
  Config: ['clave', 'valor'],
  Auditoria: ['id', 'ocurrido_en', 'actor_id', 'actor_nombre', 'actor_rol', 'accion', 'tabla', 'registro_id', 'resumen']
};
var CONFIG_INICIAL = [['horas_bloques', '9,11,13,15,17'], ['max_basicos_lun_mie', '5'], ['max_volumen_jue_vie', '2'],
  ['dias_min_anticipacion', '1'], ['dias_max_anticipacion', '14'], ['hora_liberacion_basicos', '15'], ['max_citas_activas', '3']];
var ROLES = ['admin_principal', 'admin', 'directivo', 'proveedor'];
var STAFF = ['admin_principal', 'admin', 'directivo'];
var ROL_ETQ = { admin_principal: 'Administrador principal', admin: 'Administrador', directivo: 'Personal ISSSTE', proveedor: 'Proveedor' };
var ADMINS = ['admin_principal', 'admin'];

function ErrApp(mensaje, codigo) { this.message = mensaje; this.codigo = codigo || 'P0001'; this.esApp = true; }
function falla(msg) { throw new ErrApp(msg); }
function noAutorizado() { throw new ErrApp('No tienes permiso para hacer esto.', '42501'); }

// ---------------------------------------------------------------------------
// Instalación y menú (se usa desde la hoja de cálculo)
// ---------------------------------------------------------------------------
function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('Citas CEDIS')
      .addItem('1. Instalar / reparar hojas', 'menuInstalar')
      .addItem('2. Crear administrador principal', 'menuCrearPrincipal')
      .addItem('3. Activar modo rápido (recomendado)', 'menuModoRapido')
      .addItem('Desactivar modo rápido', 'menuQuitarModoRapido')
      .addItem('Reiniciar contraseña del administrador principal', 'menuReiniciarPrincipal')
      .addToUi();
  } catch (e) { /* sin interfaz (ejecución desde la web) */ }
}
function instalar() {
  var ss = SpreadsheetApp.getActive();
  Object.keys(COLS).forEach(function (n) {
    var h = ss.getSheetByName(n) || ss.insertSheet(n);
    var cols = COLS[n];
    if (h.getMaxColumns() < cols.length) h.insertColumnsAfter(h.getMaxColumns(), cols.length - h.getMaxColumns());
    h.getRange(1, 1, h.getMaxRows(), cols.length).setNumberFormat('@'); // todo como texto: fechas y horas no se transforman
    h.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold').setBackground('#f7e9ee');
    h.setFrozenRows(1);
  });
  var cfg = ss.getSheetByName('Config');
  if (cfg.getLastRow() < 2) cfg.getRange(2, 1, CONFIG_INICIAL.length, 2).setValues(CONFIG_INICIAL);
  var def = ss.getSheetByName('Hoja 1') || ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1 && def.getLastRow() === 0) ss.deleteSheet(def);
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('PIMIENTA')) props.setProperty('PIMIENTA', Utilities.getUuid() + Utilities.getUuid());
  return 'Hojas listas.';
}
function menuInstalar() { SpreadsheetApp.getUi().alert(instalar()); }
function menuCrearPrincipal() {
  var ui = SpreadsheetApp.getUi();
  instalar();
  if (leerTabla('Perfiles').some(function (p) { return p.rol === 'admin_principal'; })) {
    ui.alert('Ya existe un administrador principal. Si olvidó su contraseña, usa "Reiniciar contraseña del administrador principal".'); return;
  }
  var n = ui.prompt('Nombre completo del administrador principal:');
  if (n.getSelectedButton() !== ui.Button.OK) return;
  var u = ui.prompt('Nombre de usuario para iniciar sesión (sin espacios ni acentos, ej. nataly.guerrero):');
  if (u.getSelectedButton() !== ui.Button.OK) return;
  var c = ui.prompt('Correo (opcional, puedes dejarlo vacío):');
  if (c.getSelectedButton() !== ui.Button.OK) return;
  try { var r = crearPrincipal(n.getResponseText(), u.getResponseText(), c.getResponseText()); ui.alert('Listo.\nUsuario: ' + r.usuario + '\nContraseña temporal: ' + r.password + '\n\nAnótala: no se vuelve a mostrar.'); }
  catch (e) { ui.alert('No se pudo: ' + (e.message || e)); }
}
function menuReiniciarPrincipal() {
  var ui = SpreadsheetApp.getUi();
  var p = leerTabla('Perfiles').filter(function (x) { return x.rol === 'admin_principal'; })[0];
  if (!p) { ui.alert('Aún no hay administrador principal.'); return; }
  if (ui.alert('¿Reiniciar la contraseña de ' + p.nombre + '?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var pw = conCandado(function () { var t = generarPassword(); fijarPassword(p.id, t, true); return t; });
  ui.alert('Contraseña temporal: ' + pw + '\n\nAnótala: no se vuelve a mostrar.');
}
function crearPrincipal(nombre, usuario, correo) {
  var v = validarDatosPerfil({ rol: 'admin_principal', nombre: nombre, usuario: usuario, correo: correo });
  return conCandado(function () {
    var pw = generarPassword();
    var p = insertarPerfil(v, null);
    fijarPassword(p.id, pw, true);
    return { usuario: v.usuario, correo: v.correo_contacto, password: pw };
  });
}

// ---------------------------------------------------------------------------
// Página web
// ---------------------------------------------------------------------------
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Módulo de Citas CEDIS · SUPERISSSTE')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

// ---------------------------------------------------------------------------
// Utilidades de fechas (todas como texto 'AAAA-MM-DD'; zona horaria de la Ciudad de México)
// ---------------------------------------------------------------------------
function fechaMX(d) { return Utilities.formatDate(d || new Date(), TZ, 'yyyy-MM-dd'); }
function partesFecha(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '')); if (!m) return null; return [Number(m[1]), Number(m[2]), Number(m[3])]; }
function fechaValida(iso) {
  var p = partesFecha(iso); if (!p) return false;
  var d = new Date(Date.UTC(p[0], p[1] - 1, p[2])); return d.getUTCFullYear() === p[0] && d.getUTCMonth() === p[1] - 1 && d.getUTCDate() === p[2];
}
function sumarDias(iso, n) { var p = partesFecha(iso); var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)); return d.toISOString().slice(0, 10); }
function diasEntre(a, b) { var p = partesFecha(a), q = partesFecha(b); return Math.round((Date.UTC(q[0], q[1] - 1, q[2]) - Date.UTC(p[0], p[1] - 1, p[2])) / 86400000); }
function isoDow(iso) { var p = partesFecha(iso); var d = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay(); return d === 0 ? 7 : d; }
function ddmmaaaa(iso) { var p = partesFecha(iso); return ('0' + p[2]).slice(-2) + '/' + ('0' + p[1]).slice(-2) + '/' + p[0]; }
function ahoraISO() { return new Date().toISOString(); }

// ---------------------------------------------------------------------------
// Acceso a las hojas
// ---------------------------------------------------------------------------
var MEMO = {};
var OCULTAS_BITACORA = { perfiles_insert: 1, perfiles_update: 1, perfiles_edicion: 1, password_propia: 1 };
// Caché compartida entre llamadas (CacheService): leer la hoja es lo más lento. Cada tabla tiene una "versión";
// al escribir se cambia la versión y las copias viejas dejan de usarse. Dentro del candado siempre se lee la hoja.
var CACHEABLES = { Perfiles: 1, Citas: 1, Solicitudes: 1, Bloqueos: 1, Config: 1 };
var FRESCAS = { Citas: 1, Solicitudes: 1 };   // dentro del candado estas dos se leen siempre de la hoja (reservas sin riesgo)
var TTL_DATOS = 900, TROZO = 30000, SIN_CACHE = false, VER = {};
function cacheVer(n) {
  if (VER[n]) return VER[n];
  var c = CacheService.getScriptCache(), v = c.get('ver:' + n);
  if (!v) { v = Utilities.getUuid().slice(0, 8); c.put('ver:' + n, v, 21600); }
  VER[n] = v; return v;
}
function cacheCambio(n) { try { CacheService.getScriptCache().put('ver:' + n, Utilities.getUuid().slice(0, 8), 21600); } catch (e) { /* no crítico */ } delete VER[n]; }
function cacheLeer(n) {
  try {
    var c = CacheService.getScriptCache(), base = 'd:' + n + ':' + cacheVer(n), k = c.get(base + ':n');
    if (!k) return null;
    var partes = []; for (var i = 0; i < Number(k); i++) { var p = c.get(base + ':' + i); if (p == null) return null; partes.push(p); }
    return JSON.parse(partes.join(''));
  } catch (e) { return null; }
}
function cacheGuardar(n, filas) {
  try {
    var txt = JSON.stringify(filas); if (txt.length > 900000) return;
    var c = CacheService.getScriptCache(), base = 'd:' + n + ':' + cacheVer(n), k = Math.ceil(txt.length / TROZO) || 1;
    for (var i = 0; i < k; i++) c.put(base + ':' + i, txt.slice(i * TROZO, (i + 1) * TROZO), TTL_DATOS);
    c.put(base + ':n', String(k), TTL_DATOS);
  } catch (e) { /* si no cabe, se lee de la hoja */ }
}
// Modo rápido: cada 5 minutos deja listos los datos en la caché, así la primera persona del día (o tras un rato sin uso) no espera la lectura de las hojas.
function mantenerCaliente() {
  Object.keys(CACHEABLES).forEach(cacheCambio); olvidar();
  ['Perfiles', 'Citas', 'Solicitudes', 'Bloqueos'].forEach(leerTabla); configuracion();
}
function modoRapido(activar) {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'mantenerCaliente') ScriptApp.deleteTrigger(t); });
  if (activar) ScriptApp.newTrigger('mantenerCaliente').timeBased().everyMinutes(5).create();
  return activar;
}
function menuModoRapido() { modoRapido(true); mantenerCaliente(); SpreadsheetApp.getUi().alert('Modo rápido activado: los datos se mantienen listos (se renuevan cada 5 minutos).'); }
function menuQuitarModoRapido() { modoRapido(false); SpreadsheetApp.getUi().alert('Modo rápido desactivado.'); }
function onEdit() { Object.keys(CACHEABLES).forEach(cacheCambio); }   // si alguien edita la hoja a mano, se descarta la caché
function hoja(nombre) { var h = SpreadsheetApp.getActive().getSheetByName(nombre); if (!h) falla('Falta instalar el sistema (menú Citas CEDIS > Instalar).'); return h; }
function leerCrudo(nombre) {
  var h = hoja(nombre), cols = COLS[nombre], n = h.getLastRow();
  if (n < 2) return [];
  var vals = h.getRange(2, 1, n - 1, cols.length).getValues(), out = [];
  for (var i = 0; i < vals.length; i++) {
    if (vals[i][0] === '' || vals[i][0] == null) continue;
    var o = { _fila: i + 2 };
    for (var j = 0; j < cols.length; j++) o[cols[j]] = vals[i][j] === '' ? null : String(vals[i][j]);
    out.push(o);
  }
  return out;
}
function tipar(nombre, o) {
  var r = {}; Object.keys(o).forEach(function (k) { if (k !== '_fila') r[k] = o[k]; });
  var num = function (k) { if (r[k] != null) r[k] = Number(r[k]); };
  if (nombre === 'Perfiles') { r.activo = r.activo === 'si'; r.debe_cambiar_password = r.debe_cambiar_password === 'si'; num('sesion_v'); }
  if (nombre === 'Citas') { num('hora'); num('cajas'); num('tarimas'); }
  return r;
}
function leerTabla(nombre) {
  if (!MEMO[nombre]) {
    var usar = CACHEABLES[nombre] && !(SIN_CACHE && FRESCAS[nombre]), filas = usar ? cacheLeer(nombre) : null;
    if (!filas) { filas = leerCrudo(nombre).map(function (o) { var t = tipar(nombre, o); t._fila = o._fila; return t; }); if (usar) cacheGuardar(nombre, filas); }
    MEMO[nombre] = filas;
  }
  return MEMO[nombre];
}
function olvidar() { MEMO = {}; VER = {}; }
function terminarEscritura(nombre) { if (CACHEABLES[nombre]) { SpreadsheetApp.flush(); cacheCambio(nombre); } }
function aCelda(v) { return v == null ? '' : (v === true ? 'si' : v === false ? 'no' : String(v)); }
function agregarFila(nombre, obj) {
  var cols = COLS[nombre], h = hoja(nombre), fila = h.getLastRow() + 1;
  // Se fuerza formato texto en la fila antes de escribir: Sheets no convierte fechas ni números
  h.getRange(fila, 1, 1, cols.length).setNumberFormat('@').setValues([cols.map(function (c) { return aCelda(obj[c]); })]);
  if (MEMO[nombre]) { var copia = {}; Object.keys(obj).forEach(function (k) { copia[k] = obj[k]; }); copia._fila = fila; MEMO[nombre].push(copia); }
  terminarEscritura(nombre);
}
function guardarFila(nombre, obj) {
  var cols = COLS[nombre];
  hoja(nombre).getRange(obj._fila, 1, 1, cols.length).setNumberFormat('@').setValues([cols.map(function (c) { return aCelda(obj[c]); })]);
  var memo = MEMO[nombre]; if (memo) for (var i = 0; i < memo.length; i++) if (memo[i]._fila === obj._fila) { memo[i] = obj; break; }
  terminarEscritura(nombre);
}
function borrarFila(nombre, obj) { hoja(nombre).deleteRow(obj._fila); delete MEMO[nombre]; terminarEscritura(nombre); }

function conCandado(fn) {
  var l = LockService.getScriptLock();
  if (!l.tryLock(25000)) falla('El sistema está ocupado. Intenta de nuevo en unos segundos.');
  SIN_CACHE = true;
  try { olvidar(); return fn(); } finally { SIN_CACHE = false; olvidar(); l.releaseLock(); }
}

function configuracion() {
  if (MEMO._cfg) return MEMO._cfg;
  var m = {}; leerTabla('Config').forEach(function (f) { m[f.clave] = f.valor; });
  var n = function (k, d) { var v = Number(m[k]); return isNaN(v) || m[k] == null ? d : v; };
  MEMO._cfg = {
    horas_bloques: String(m.horas_bloques || '9,11,13,15,17').split(',').map(Number).filter(function (x) { return !isNaN(x); }),
    max_basicos_lun_mie: n('max_basicos_lun_mie', 5), max_volumen_jue_vie: n('max_volumen_jue_vie', 2),
    dias_min_anticipacion: n('dias_min_anticipacion', 1), dias_max_anticipacion: n('dias_max_anticipacion', 14),
    hora_liberacion_basicos: n('hora_liberacion_basicos', 15), max_citas_activas: n('max_citas_activas', 3)
  };
  return MEMO._cfg;
}
function perfilPorId(id) { var l = leerTabla('Perfiles'); for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i]; return null; }
function citasVigentes() { return leerTabla('Citas').filter(function (c) { return c.estado !== 'cancelada'; }); }
function bloqueoDe(fecha) { var l = leerTabla('Bloqueos'); for (var i = 0; i < l.length; i++) if (l[i].fecha === fecha) return l[i]; return null; }

// ---------------------------------------------------------------------------
// Bitácora (solo se agrega; la web nunca la modifica)
// ---------------------------------------------------------------------------
function auditar(U, accion, tabla, registroId, resumen) {
  var n = hoja('Auditoria').getLastRow();
  agregarFila('Auditoria', { id: String(n), ocurrido_en: ahoraISO(), actor_id: U ? U.id : null, actor_nombre: U ? U.nombre : 'Sistema', actor_rol: U ? U.rol : null,
    accion: accion, tabla: tabla, registro_id: registroId, resumen: resumen });
}
function nombreProv(id) { var p = perfilPorId(id); return p ? p.nombre : '?'; }
function auditarCita(U, vieja, nueva) {
  var prov = nombreProv(nueva.proveedor_id), id = nueva.id;
  if (!vieja) return auditar(U, 'cita_creada', 'citas', id, 'Cita creada: ' + prov + ', ' + nueva.fecha + ' a las ' + nueva.hora + ':00');
  if (vieja.estado !== nueva.estado) {
    var acc = nueva.estado === 'cancelada' ? 'cita_cancelada' : nueva.estado === 'no_entrego' ? 'cita_no_entrego' : 'cita_restaurada';
    var txt = nueva.estado === 'cancelada' ? 'Cita cancelada' : nueva.estado === 'no_entrego' ? 'Marcada como NO ENTREGÓ' : 'Cita restaurada';
    var mot = nueva.estado === 'cancelada' && nueva.motivo_cancelacion ? ' (motivo: ' + nueva.motivo_cancelacion + ')' : '';
    return auditar(U, acc, 'citas', id, txt + ': ' + prov + ', ' + nueva.fecha + ' a las ' + nueva.hora + ':00' + mot);
  }
  if (vieja.fecha !== nueva.fecha || vieja.hora !== nueva.hora)
    return auditar(U, 'cita_movida', 'citas', id, 'Cita movida: ' + prov + ', de ' + vieja.fecha + ' ' + vieja.hora + ':00 a ' + nueva.fecha + ' ' + nueva.hora + ':00');
}

// ---------------------------------------------------------------------------
// Contraseñas y sesiones
// ---------------------------------------------------------------------------
function pimienta() { return PropertiesService.getScriptProperties().getProperty('PIMIENTA') || falla('Falta instalar el sistema (menú Citas CEDIS > Instalar).'); }
function aHex(bytes) { return bytes.map(function (b) { return ('0' + ((b < 0 ? b + 256 : b)).toString(16)).slice(-2); }).join(''); }
function hmacHex(clave, msg) { return aHex(Utilities.computeHmacSha256Signature(msg, clave)); }
function sha256Hex(txt) { return aHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, txt, Utilities.Charset.UTF_8)); }
function cifrar(password, sal) {
  var h = sal + '|' + password, clave = pimienta() + sal;
  for (var i = 0; i < ITER_HASH; i++) h = hmacHex(clave, h);
  return h;
}
function igualesSeguro(a, b) { a = String(a); b = String(b); var r = a.length ^ b.length; for (var i = 0; i < Math.max(a.length, b.length); i++) r |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return r === 0; }
function generarPassword() {
  var may = 'ABCDEFGHJKLMNPQRSTUVWXYZ', min = 'abcdefghijkmnpqrstuvwxyz', dig = '23456789', todo = may + min + dig;
  var u = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''), pick = function (s, k) { return s.charAt(parseInt(u.substr(k * 2, 2), 16) % s.length); };
  var out = [pick(may, 0), pick(min, 1), pick(dig, 2)];
  for (var i = 3; i < 14; i++) out.push(pick(todo, i));
  for (var j = out.length - 1; j > 0; j--) { var r = parseInt(u.substr(40 + j, 2), 16) % (j + 1); var t = out[j]; out[j] = out[r]; out[r] = t; }
  return out.join('');
}
function fijarPassword(id, password, forzarCambio) {
  var p = perfilPorId(id); if (!p) falla('Usuario no encontrado.');
  var sal = Utilities.getUuid().replace(/-/g, '');
  p.pw_sal = sal; p.pw_hash = cifrar(password, sal); p.debe_cambiar_password = !!forzarCambio; p.sesion_v = (p.sesion_v || 0) + 1; p.actualizado_en = ahoraISO();
  guardarFila('Perfiles', p);
}
function validarPassword(p, nombre) {
  p = String(p || '');
  if (p.length < 10) return 'La contraseña debe tener al menos 10 caracteres.';
  if (p.length > 200) return 'La contraseña es demasiado larga.';
  if (!/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/[0-9]/.test(p)) return 'Usa mayúsculas, minúsculas y números.';
  if (/^(.)\1+$/.test(p)) return 'La contraseña es demasiado simple.';
  if (/(password|contraseña|contrasena|12345678|qwerty|abcdefgh)/i.test(p)) return 'La contraseña es demasiado común.';
  var n = String(nombre || '').trim().toLowerCase();
  if (n.length >= 4 && p.toLowerCase().indexOf(n) >= 0) return 'La contraseña no debe contener tu nombre.';
  return null;
}
function nuevaSesion(p) {
  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  CacheService.getScriptCache().put('s:' + sha256Hex(token), JSON.stringify({ uid: p.id, v: p.sesion_v || 0, t: Date.now() }), VIDA_SESION_SEG);
  return token;
}
function sesionDe(token) {
  if (!token || typeof token !== 'string' || token.length < 40 || token.length > 200) return null;
  var cache = CacheService.getScriptCache(), clave = 's:' + sha256Hex(token), crudo = cache.get(clave);
  if (!crudo) return null;
  var s = JSON.parse(crudo);
  if (Date.now() - s.t > MIN_INACTIVIDAD * 60000) { cache.remove(clave); return null; }
  var p = perfilPorId(s.uid);
  if (!p || !p.activo || (p.sesion_v || 0) !== s.v) { cache.remove(clave); return null; }
  if (Date.now() - s.t > 60000) { s.t = Date.now(); cache.put(clave, JSON.stringify(s), VIDA_SESION_SEG); }
  return { perfil: p, clave: clave, datos: s };
}
function cerrarSesionToken(token) { if (token) CacheService.getScriptCache().remove('s:' + sha256Hex(String(token))); }

// ---------------------------------------------------------------------------
// Inicio de sesión
// ---------------------------------------------------------------------------
function norm(t) { return String(t == null ? '' : t).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase(); }
function sinAcentos(t) { return norm(t).normalize('NFD').replace(/[̀-ͯ]/g, ''); }

function accionBuscar(args) {
  var q = sinAcentos(args.q); if (q.length < 3 || q.length > 80) return { coincidencias: [] };
  var out = leerTabla('Perfiles').filter(function (p) { return p.rol === 'proveedor' && p.activo && (sinAcentos(p.nombre).indexOf(q) >= 0 || (p.num_prov && sinAcentos(p.num_prov).indexOf(q) >= 0)); })
    .map(function (p) { return p.nombre; }).sort().slice(0, 8);
  return { coincidencias: out };
}
function contarIntento(clave) {
  var cache = CacheService.getScriptCache(), l = LockService.getScriptLock();
  if (!l.tryLock(10000)) falla('El sistema está ocupado. Intenta de nuevo en unos segundos.');
  try {
    var c = JSON.parse(cache.get(clave) || 'null') || { n: 0, desde: Date.now(), hasta: 0 }, ahora = Date.now();
    if (c.hasta && c.hasta > ahora) return Math.ceil((c.hasta - ahora) / 1000);
    if (ahora - c.desde > VENTANA_SEG * 1000) { c = { n: 0, desde: ahora, hasta: 0 }; }
    c.n++; if (c.n > MAX_INTENTOS) { c.hasta = ahora + BLOQUEO_SEG * 1000; cache.put(clave, JSON.stringify(c), BLOQUEO_SEG + VENTANA_SEG); return BLOQUEO_SEG; }
    cache.put(clave, JSON.stringify(c), VENTANA_SEG + 60); return 0;
  } finally { l.releaseLock(); }
}
function datosInicio(U) {
  var listo = U.activo && !U.debe_cambiar_password;
  var pend = 0;
  if (listo && STAFF.indexOf(U.rol) >= 0) pend = leerTabla('Solicitudes').filter(function (x) { return x.estado === 'pendiente'; }).length;
  return { perfil: publicoPerfil(U), config: listo ? configuracion() : null, pendientes: pend };
}
function accionEntrar(args) {
  var tipo = args.tipo === 'personal' ? 'personal' : 'proveedor';
  var usuario = norm(args.usuario), password = String(args.password || '');
  if (!usuario || usuario.length > 200 || !password || password.length > 200) throw new ErrApp('Usuario o contraseña incorrectos.', '401');
  var espera = contarIntento('a:' + sha256Hex(tipo + ':' + usuario));
  if (espera > 0) throw new ErrApp('Demasiados intentos. Intenta de nuevo en ' + Math.ceil(espera / 60) + ' minuto(s).', '429');
  var p = leerTabla('Perfiles').filter(function (x) {
    return tipo === 'proveedor' ? (x.rol === 'proveedor' && norm(x.nombre) === usuario) : (x.rol !== 'proveedor' && ((x.usuario && norm(x.usuario) === usuario) || (x.correo_contacto && norm(x.correo_contacto) === usuario)));
  })[0];
  var sal = p && p.pw_sal ? p.pw_sal : 'sal-ficticia-para-igualar-tiempos';
  var h = cifrar(password, sal);
  if (!p || !p.activo || !p.pw_hash || !igualesSeguro(h, p.pw_hash)) { Utilities.sleep(400); throw new ErrApp('Usuario o contraseña incorrectos.', '401'); }
  CacheService.getScriptCache().remove('a:' + sha256Hex(tipo + ':' + usuario));
  return { token: nuevaSesion(p), inicio: datosInicio(p) };
}

// ---------------------------------------------------------------------------
// Reglas de citas (equivalentes a las funciones de la base de datos)
// ---------------------------------------------------------------------------
function evaluar(provId, fecha, hora, ahora, ignorar) {
  var cfg = configuracion(), prov = perfilPorId(provId);
  if (!prov || prov.rol !== 'proveedor' || !prov.activo) return 'Tu usuario no está activo como proveedor.';
  var hoy = fechaMX(ahora), dow = isoDow(fecha);
  if (fecha < sumarDias(hoy, cfg.dias_min_anticipacion))
    return cfg.dias_min_anticipacion === 1 ? 'Las citas se agendan con al menos 1 día de anticipación.' : 'Las citas se agendan con al menos ' + cfg.dias_min_anticipacion + ' días de anticipación.';
  if (fecha > sumarDias(hoy, cfg.dias_max_anticipacion)) return 'Solo se puede agendar con un máximo de ' + cfg.dias_max_anticipacion + ' días de anticipación.';
  if (dow > 5) return 'El CEDIS no recibe en fin de semana.';
  var b = bloqueoDe(fecha); if (b) return 'Día no disponible: ' + b.motivo;
  if (cfg.horas_bloques.indexOf(hora) < 0) return 'Horario no válido.';
  var vig = citasVigentes().filter(function (c) { return c.id !== ignorar; });
  if (vig.some(function (c) { return c.fecha === fecha && c.hora === hora; })) return 'Ese horario ya está ocupado.';
  var delDia = vig.filter(function (c) { return c.fecha === fecha; });
  var cuenta = function (tipo) { return delDia.filter(function (c) { var p = perfilPorId(c.proveedor_id); return p && p.tipo === tipo; }).length; };
  if (dow <= 3) {
    if (prov.tipo !== 'basico') return 'Lunes a miércoles se reciben proveedores básicos. Tu día es jueves o viernes.';
    if (cuenta('basico') >= cfg.max_basicos_lun_mie) return 'El cupo de ese día está lleno.';
  } else if (prov.tipo === 'volumen') {
    if (cuenta('volumen') >= cfg.max_volumen_jue_vie) return 'El cupo de volumen de ese día está lleno.';
    if (cuenta('basico') > 0) return 'Ese día ya se abrió a proveedores básicos.';
  } else {
    var p = partesFecha(fecha), libera = Date.UTC(p[0], p[1] - 1, p[2] - 1, cfg.hora_liberacion_basicos + OFFSET_MX_H);
    if ((ahora || new Date()).getTime() < libera)
      return 'Jueves y viernes son prioridad para proveedores de volumen. Si quedan lugares, se abren a básicos el ' + ddmmaaaa(sumarDias(fecha, -1)) + ' a las ' + cfg.hora_liberacion_basicos + ':00.';
  }
  if (delDia.some(function (c) { return c.proveedor_id === provId; })) return 'Ya tienes una cita ese día.';
  var activas = vig.filter(function (c) { return c.proveedor_id === provId && c.estado === 'confirmada' && c.fecha >= hoy; }).length;
  if (activas >= cfg.max_citas_activas) return 'Ya tienes ' + cfg.max_citas_activas + ' citas activas (el máximo). Espera a que se realice alguna.';
  return null;
}
function validarAdmin(fecha, hora, ignorar) {
  var cfg = configuracion(), hoy = fechaMX();
  if (!fecha || hora == null || !fechaValida(fecha)) return 'Falta la fecha o el horario.';
  if (fecha < hoy) return 'No se puede agendar en una fecha pasada.';
  if (isoDow(fecha) > 5) return 'El CEDIS no recibe en fin de semana.';
  var b = bloqueoDe(fecha); if (b) return 'Día bloqueado: ' + b.motivo;
  if (cfg.horas_bloques.indexOf(hora) < 0) return 'Horario no válido.';
  if (citasVigentes().some(function (c) { return c.id !== ignorar && c.fecha === fecha && c.hora === hora; })) return 'Ese horario ya está ocupado.';
  return null;
}

var LIM = { pedido: 120, tipo_unidad: 80, placas: 20, chofer: 120, telefono_chofer: 30, notas: 500 };
function limpiarDatosCita(a) {
  var o = {};
  Object.keys(LIM).forEach(function (k) {
    var v = a['p_' + k]; v = v == null ? '' : String(v).trim();
    if (v.length > LIM[k]) falla('Revisa los datos de la cita: "' + k.replace('_', ' ') + '" es demasiado largo.');
    o[k] = v || null;
  });
  var ent = function (k, max) {
    var v = a['p_' + k]; if (v == null || v === '') return null; var n = Number(v);
    if (!isFinite(n) || Math.floor(n) !== n || n < 0 || n > max) falla('Revisa los datos de la cita: ' + k + ' debe ser un número entero válido.'); return n;
  };
  o.cajas = ent('cajas', 1000000); o.tarimas = ent('tarimas', 100000);
  return o;
}
function horaEntera(h) { var n = Number(h); return (h === null || h === '' || h === undefined || !isFinite(n) || Math.floor(n) !== n) ? null : n; }

function nuevaCita(provId, fecha, hora, datos, creadoPor) {
  var c = { id: Utilities.getUuid(), proveedor_id: provId, fecha: fecha, hora: hora, estado: 'confirmada', motivo_cancelacion: null, creado_por: creadoPor, creado_en: ahoraISO(), actualizado_en: ahoraISO() };
  Object.keys(datos).forEach(function (k) { c[k] = datos[k]; });
  agregarFila('Citas', c); return c;
}
function resolverPendientes(citaId, U, texto) {
  leerTabla('Solicitudes').filter(function (s) { return s.cita_id === citaId && s.estado === 'pendiente'; }).forEach(function (s) {
    s.estado = 'atendida'; s.resuelta_en = ahoraISO(); s.resuelta_por = U.id; s.respuesta = s.respuesta || texto; guardarFila('Solicitudes', s);
    auditar(U, 'citas_solicitudes_update', 'citas_solicitudes', s.id, 'Solicitud de reprogramación: atendida');
  });
}
function citaPorId(id) { var l = leerTabla('Citas'); for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i]; return null; }
function limpia(o) { var r = {}; Object.keys(o).forEach(function (k) { if (k !== '_fila') r[k] = o[k]; }); return r; }

var RPC = {
  disponibilidad: function (U, a) {
    if (!a.p_desde || !a.p_hasta || !fechaValida(a.p_desde) || !fechaValida(a.p_hasta) || a.p_hasta < a.p_desde || diasEntre(a.p_desde, a.p_hasta) > 62) falla('Rango de fechas no válido');
    var cfg = configuracion(), out = [], ahora = new Date(), esProv = U.rol === 'proveedor';
    var vig = citasVigentes();
    for (var f = a.p_desde; f <= a.p_hasta; f = sumarDias(f, 1)) {
      if (isoDow(f) > 5) continue;
      var blq = bloqueoDe(f);
      for (var i = 0; i < cfg.horas_bloques.length; i++) {
        var h = cfg.horas_bloques[i], fila = { fecha: f, hora: h, estado: 'libre', motivo: null, cita_id: null, es_mia: false, proveedor: null, proveedor_tipo: null };
        if (blq) { fila.estado = 'bloqueado'; fila.motivo = blq.motivo; out.push(fila); continue; }
        var c = vig.filter(function (x) { return x.fecha === f && x.hora === h; })[0];
        if (c) {
          fila.estado = 'ocupado';
          if (esProv) { if (c.proveedor_id === U.id) { fila.cita_id = c.id; fila.es_mia = true; } }
          else { var p = perfilPorId(c.proveedor_id); fila.cita_id = c.id; fila.proveedor = p ? p.nombre : null; fila.proveedor_tipo = p ? p.tipo : null; }
        } else if (esProv) {
          var mot = evaluar(U.id, f, h, ahora); fila.estado = mot ? 'no_disponible' : 'libre'; fila.motivo = mot;
        }
        out.push(fila);
      }
    }
    return out;
  },
  agendar_cita: function (U, a, esc) {
    exigir(U, ['proveedor']);
    var hora = horaEntera(a.p_hora);
    if (!a.p_fecha || hora == null || !fechaValida(a.p_fecha)) falla('Elige una fecha y un horario.');
    var datos = limpiarDatosCita(a);
    return esc(function () {
      var mot = evaluar(U.id, a.p_fecha, hora, new Date()); if (mot) falla(mot);
      var c = nuevaCita(U.id, a.p_fecha, hora, datos, U.id); auditarCita(U, null, c); return limpia(c);
    });
  },
  admin_crear_cita: function (U, a, esc) {
    exigir(U, ADMINS);
    var hora = horaEntera(a.p_hora), datos = limpiarDatosCita(a);
    return esc(function () {
      var p = perfilPorId(a.p_proveedor); if (!p || p.rol !== 'proveedor' || !p.activo) falla('Proveedor no válido.');
      var mot = validarAdmin(a.p_fecha, hora, null); if (mot) falla(mot);
      if (citasVigentes().some(function (c) { return c.proveedor_id === p.id && c.fecha === a.p_fecha; })) falla('No se pudo crear: el horario está ocupado o el proveedor ya tiene cita ese día.');
      var c = nuevaCita(p.id, a.p_fecha, hora, datos, U.id); auditarCita(U, null, c); return limpia(c);
    });
  },
  admin_mover_cita: function (U, a, esc) {
    exigir(U, ADMINS);
    return esc(function () {
      var c = citaPorId(a.p_cita); if (!c) falla('La cita no existe.');
      if (c.estado !== 'confirmada') falla('Solo se pueden mover citas confirmadas.');
      var hora = horaEntera(a.p_hora), mot = validarAdmin(a.p_fecha, hora, c.id); if (mot) falla(mot);
      if (citasVigentes().some(function (x) { return x.id !== c.id && x.proveedor_id === c.proveedor_id && x.fecha === a.p_fecha; })) falla('No se pudo mover: el proveedor ya tiene otra cita ese día.');
      var vieja = limpia(c); c.fecha = a.p_fecha; c.hora = hora; c.actualizado_en = ahoraISO(); guardarFila('Citas', c);
      auditarCita(U, vieja, c); resolverPendientes(c.id, U, 'Cita reprogramada'); return limpia(c);
    });
  },
  admin_cancelar_cita: function (U, a, esc) {
    exigir(U, ADMINS);
    return esc(function () {
      var c = citaPorId(a.p_cita); if (!c || c.estado !== 'confirmada') falla('Solo se pueden cancelar citas confirmadas.');
      var vieja = limpia(c), m = a.p_motivo == null ? '' : String(a.p_motivo).trim();
      if (m.length > 300) falla('El motivo es demasiado largo (máximo 300 caracteres).');
      c.estado = 'cancelada'; c.motivo_cancelacion = m || null; c.actualizado_en = ahoraISO(); guardarFila('Citas', c);
      auditarCita(U, vieja, c); resolverPendientes(c.id, U, 'Cita cancelada'); return limpia(c);
    });
  },
  admin_marcar_no_entrego: function (U, a, esc) {
    exigir(U, ADMINS);
    return esc(function () {
      var c = citaPorId(a.p_cita); if (!c) falla('La cita no existe.');
      var valor = a.p_valor === undefined ? true : !!a.p_valor, vieja = limpia(c);
      if (valor) {
        if (c.estado !== 'confirmada') falla('Solo se puede marcar una cita confirmada.');
        if (c.fecha > fechaMX()) falla('No se puede marcar "no entregó" en una cita futura.');
        c.estado = 'no_entrego';
      } else {
        if (c.estado !== 'no_entrego') falla('La cita no estaba marcada como no entregó.');
        c.estado = 'confirmada';
      }
      c.actualizado_en = ahoraISO(); guardarFila('Citas', c); auditarCita(U, vieja, c); return limpia(c);
    });
  },
  solicitar_reprogramacion: function (U, a, esc) {
    exigir(U, ['proveedor']);
    return esc(function () {
      var c = citaPorId(a.p_cita);
      if (!c || c.proveedor_id !== U.id) falla('Cita no encontrada.');
      if (c.estado !== 'confirmada' || c.fecha < fechaMX()) falla('Solo puedes solicitar cambio de una cita confirmada y vigente.');
      var m = String(a.p_motivo == null ? '' : a.p_motivo).trim();
      if (m.length < 3 || m.length > 500) falla('Escribe el motivo (mínimo 3 caracteres).');
      if (a.p_fecha_preferida && !fechaValida(a.p_fecha_preferida)) falla('La fecha preferida no es válida.');
      if (leerTabla('Solicitudes').some(function (s) { return s.cita_id === c.id && s.estado === 'pendiente'; })) falla('Esa cita ya tiene una solicitud pendiente.');
      var s = { id: Utilities.getUuid(), cita_id: c.id, proveedor_id: U.id, motivo: m, fecha_preferida: a.p_fecha_preferida || null, estado: 'pendiente', respuesta: null, creada_en: ahoraISO(), resuelta_en: null, resuelta_por: null };
      agregarFila('Solicitudes', s); auditar(U, 'citas_solicitudes_insert', 'citas_solicitudes', s.id, 'Solicitud de reprogramación creada'); return s;
    });
  },
  resolver_solicitud: function (U, a, esc) {
    exigir(U, ADMINS);
    if (a.p_estado !== 'atendida' && a.p_estado !== 'rechazada') falla('Estado no válido.');
    return esc(function () {
      var s = leerTabla('Solicitudes').filter(function (x) { return x.id === a.p_id && x.estado === 'pendiente'; })[0];
      if (!s) falla('La solicitud ya fue resuelta o no existe.');
      var r = a.p_respuesta == null ? '' : String(a.p_respuesta).trim(); if (r.length > 500) falla('La respuesta es demasiado larga.');
      s.estado = a.p_estado; s.respuesta = r || null; s.resuelta_en = ahoraISO(); s.resuelta_por = U.id; guardarFila('Solicitudes', s);
      auditar(U, 'citas_solicitudes_update', 'citas_solicitudes', s.id, 'Solicitud de reprogramación: ' + s.estado); return s;
    });
  },
  admin_bloquear_dia: function (U, a, esc) {
    exigir(U, ADMINS);
    return esc(function () {
      if (!a.p_fecha || !fechaValida(a.p_fecha) || a.p_fecha < fechaMX()) falla('Elige una fecha de hoy en adelante.');
      var n = leerTabla('Citas').filter(function (c) { return c.fecha === a.p_fecha && c.estado === 'confirmada'; }).length;
      if (n > 0) falla('Ese día tiene ' + n + ' cita(s) confirmada(s). Muévelas o cancélalas antes de bloquearlo.');
      if (bloqueoDe(a.p_fecha)) falla('Ese día ya está bloqueado.');
      var m = String(a.p_motivo == null ? '' : a.p_motivo).trim(); if (m.length < 3 || m.length > 200) falla('Escribe el motivo (mínimo 3 caracteres).');
      var b = { fecha: a.p_fecha, motivo: m, creado_por: U.id, creado_en: ahoraISO() };
      agregarFila('Bloqueos', b); auditar(U, 'bloqueos_insert', 'bloqueos', b.fecha, 'Día bloqueado: ' + b.fecha + ' (' + b.motivo + ')'); return b;
    });
  },
  admin_desbloquear_dia: function (U, a, esc) {
    exigir(U, ADMINS);
    return esc(function () {
      var b = bloqueoDe(a.p_fecha);
      if (b) { borrarFila('Bloqueos', b); auditar(U, 'bloqueos_delete', 'bloqueos', b.fecha, 'Día desbloqueado: ' + b.fecha); }
      return null;
    });
  },
  admin_actualizar_perfil: function (U, a, esc) {
    exigir(U, ADMINS);
    return esc(function () { return actualizarPerfil(U, a); });
  },
  actualizar_config: function (U, a, esc) {
    exigir(U, ['admin_principal']);
    var horas = a.p_horas;
    if (!Array.isArray(horas) || !horas.length || horas.length > 12 || horas.some(function (h) { return !isFinite(h) || Math.floor(h) !== h || h < 0 || h > 23; }) ||
        horas.filter(function (h, i) { return horas.indexOf(h) === i; }).length !== horas.length) falla('Los horarios no son válidos (horas distintas entre 0 y 23).');
    var rango = function (v, lo, hi) { v = Number(v); return isFinite(v) && Math.floor(v) === v && v >= lo && v <= hi; };
    if (!rango(a.p_max_basicos, 1, 24) || !rango(a.p_max_volumen, 1, 24) || !rango(a.p_dias_min, 0, 30) || !rango(a.p_dias_max, 1, 60) ||
        !rango(a.p_hora_liberacion, 0, 23) || !rango(a.p_max_activas, 1, 20) || Number(a.p_dias_min) > Number(a.p_dias_max)) falla('Algún valor de la configuración está fuera de rango.');
    return esc(function () {
      var vals = { horas_bloques: horas.slice().sort(function (x, y) { return x - y; }).join(','), max_basicos_lun_mie: a.p_max_basicos, max_volumen_jue_vie: a.p_max_volumen,
        dias_min_anticipacion: a.p_dias_min, dias_max_anticipacion: a.p_dias_max, hora_liberacion_basicos: a.p_hora_liberacion, max_citas_activas: a.p_max_activas };
      var h = hoja('Config'), filas = leerCrudo('Config');
      Object.keys(vals).forEach(function (k) {
        var f = filas.filter(function (x) { return x.clave === k; })[0];
        if (f) h.getRange(f._fila, 2).setValue(String(vals[k])); else h.appendRow([k, String(vals[k])]);
      });
      SpreadsheetApp.flush(); cacheCambio('Config'); delete MEMO._cfg; auditar(U, 'citas_config_update', 'citas_config', 'config', 'Configuración del módulo de citas modificada'); return configuracion();
    });
  }
};

// Solo nombres definidos por nosotros (evita 'constructor', '__proto__', etc.)
function propio(obj, k) { return Object.prototype.hasOwnProperty.call(obj, k) && typeof obj[k] === 'function'; }
function exigir(U, roles) { if (!U || miRol(U) === null || roles.indexOf(U.rol) < 0) noAutorizado(); }
function miRol(U) { return U && U.activo && !U.debe_cambiar_password ? U.rol : null; }

// ---------------------------------------------------------------------------
// Usuarios
// ---------------------------------------------------------------------------
function textoOpcional(v, max, etq) {
  if (v == null) return null; var t = String(v).trim(); if (!t) return null;
  if (t.length > max) falla(etq + ' es demasiado largo (máximo ' + max + ' caracteres).'); return t;
}
function validarUsuario(u) {
  if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(u)) falla('El nombre de usuario debe tener de 3 a 40 caracteres: letras sin acento, números, punto, guion o guion bajo (sin espacios).');
}
function validarDatosPerfil(d) {
  var rol = String(d.rol || ''), nombre = String(d.nombre || '').trim(), tipo = d.tipo == null || d.tipo === '' ? null : String(d.tipo);
  var correo = d.correo == null || String(d.correo).trim() === '' ? null : String(d.correo).trim().toLowerCase();
  var tel = d.telefono == null || String(d.telefono).trim() === '' ? null : String(d.telefono).trim();
  var usuario = d.usuario == null || String(d.usuario).trim() === '' ? null : String(d.usuario).trim().toLowerCase();
  var esProv = rol === 'proveedor';
  if (ROLES.indexOf(rol) < 0) falla('Rol no válido.');
  if (nombre.length < 2 || nombre.length > 120) falla('El nombre debe tener entre 2 y 120 caracteres.');
  if (esProv && tipo !== 'basico' && tipo !== 'volumen') falla('Indica si el proveedor es básico o de volumen.');
  if (correo && (correo.length > 160 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo))) falla('El correo no es válido.');
  if (tel && tel.length > 30) falla('El teléfono es demasiado largo.');
  if (!esProv) { if (!usuario) falla('Indica el nombre de usuario con el que iniciará sesión.'); validarUsuario(usuario); }
  return { rol: rol, nombre: nombre, tipo: esProv ? tipo : null, correo_contacto: correo, telefono: tel, usuario: esProv ? null : usuario,
    num_prov: esProv ? textoOpcional(d.num_prov, 20, 'El número de proveedor') : null, comprador: esProv ? textoOpcional(d.comprador, 120, 'El comprador') : null,
    tipo_entrega: esProv ? textoOpcional(d.tipo_entrega, 80, 'El tipo de entrega') : null };
}
function revisarDuplicados(d, ignorarId) {
  var otros = leerTabla('Perfiles').filter(function (p) { return p.id !== ignorarId; });
  if (d.nombre && otros.some(function (p) { return norm(p.nombre) === norm(d.nombre); })) falla('Ya existe un usuario con ese nombre.');
  if (d.correo_contacto && otros.some(function (p) { return p.correo_contacto && norm(p.correo_contacto) === norm(d.correo_contacto); })) falla('Ya existe un usuario con ese correo.');
  if (d.usuario && otros.some(function (p) { return (p.usuario && norm(p.usuario) === norm(d.usuario)) || (p.correo_contacto && norm(p.correo_contacto) === norm(d.usuario)); })) falla('Ya existe ese nombre de usuario.');
  if (d.num_prov && otros.some(function (p) { return p.num_prov && norm(p.num_prov) === norm(d.num_prov); })) falla('Ya existe un proveedor con ese número.');
}
function insertarPerfil(d, actor) {
  revisarDuplicados(d, null);
  var p = { id: Utilities.getUuid(), rol: d.rol, nombre: d.nombre, tipo: d.tipo, correo_contacto: d.correo_contacto, telefono: d.telefono, activo: true, debe_cambiar_password: true,
    sesion_v: 0, pw_sal: null, pw_hash: null, creado_en: ahoraISO(), actualizado_en: ahoraISO(), usuario: d.usuario, num_prov: d.num_prov, comprador: d.comprador, tipo_entrega: d.tipo_entrega };
  agregarFila('Perfiles', p); auditar(actor, 'perfiles_insert', 'perfiles', p.id, 'Usuario creado: ' + p.nombre + ' (' + ROL_ETQ[p.rol] + ')');
  return perfilPorId(p.id);
}
function crearUsuario(U, d) {
  exigir(U, ADMINS);
  if (d.rol === 'admin_principal') falla('El administrador principal no se puede crear desde el sistema.');
  var v = validarDatosPerfil(d);
  if (v.rol !== 'proveedor' && U.rol !== 'admin_principal') falla('Solo el administrador principal crea al personal (administradores y personal ISSSTE).');
  var pw = generarPassword(), p = insertarPerfil(v, U);
  fijarPassword(p.id, pw, true);
  return { id: p.id, password_temporal: pw, nombre: p.nombre, tipo: p.tipo };
}
function actualizarPerfil(U, a) {
  var p = perfilPorId(a.p_id); if (!p) falla('Usuario no encontrado.');
  var datosMal = 'Revisa los datos (nombre, correo, usuario o teléfono no válidos).';
  if (p.rol !== 'proveedor' && U.rol !== 'admin_principal') falla('Solo el administrador principal modifica al personal.');
  if (p.id === U.id && a.p_activo === false) falla('No puedes desactivar tu propio usuario.');
  if (p.rol === 'admin_principal' && p.id !== U.id) falla('No se puede modificar al administrador principal.');
  var n = a.p_nombre == null ? '' : String(a.p_nombre).trim();
  if (n && (n.length < 2 || n.length > 120)) falla(datosMal);
  var correo = a.p_correo == null ? undefined : (String(a.p_correo).trim().toLowerCase() || null);
  if (correo && (correo.length > 160 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo))) falla(datosMal);
  var tel = a.p_telefono == null ? undefined : (String(a.p_telefono).trim() || null);
  if (tel && tel.length > 30) falla(datosMal);
  if (a.p_tipo != null && p.rol === 'proveedor' && a.p_tipo !== 'basico' && a.p_tipo !== 'volumen') falla(datosMal);
  var usuario = a.p_usuario == null ? undefined : (String(a.p_usuario).trim().toLowerCase() || null);
  if (p.rol !== 'proveedor' && usuario !== undefined) { if (!usuario) falla('El usuario no puede quedar vacío.'); validarUsuario(usuario); }
  var num = a.p_num_prov === undefined || a.p_num_prov === null ? undefined : textoOpcional(a.p_num_prov, 20, 'El número de proveedor');
  var comp = a.p_comprador == null ? undefined : textoOpcional(a.p_comprador, 120, 'El comprador');
  var ent = a.p_tipo_entrega == null ? undefined : textoOpcional(a.p_tipo_entrega, 80, 'El tipo de entrega');
  revisarDuplicados({ nombre: n || null, correo_contacto: correo || null, usuario: p.rol !== 'proveedor' ? (usuario || null) : null, num_prov: p.rol === 'proveedor' ? (num || null) : null }, p.id);
  if (n) p.nombre = n;
  if (p.rol === 'proveedor') { if (a.p_tipo) p.tipo = a.p_tipo; if (num !== undefined) p.num_prov = num; if (comp !== undefined) p.comprador = comp; if (ent !== undefined) p.tipo_entrega = ent; }
  if (p.rol !== 'proveedor' && usuario) p.usuario = usuario;
  if (correo !== undefined) p.correo_contacto = correo;
  if (tel !== undefined) p.telefono = tel;
  if (a.p_activo != null) { if (!!a.p_activo !== p.activo) p.sesion_v = (p.sesion_v || 0) + 1; p.activo = !!a.p_activo; }
  if (a.p_forzar_cambio_password != null) p.debe_cambiar_password = !!a.p_forzar_cambio_password;
  if (p.rol !== 'proveedor' && !p.usuario && !p.correo_contacto) falla('Debe tener nombre de usuario o correo para poder iniciar sesión.');
  p.actualizado_en = ahoraISO(); guardarFila('Perfiles', p);
  auditar(U, 'perfiles_edicion', 'perfiles', p.id, 'Usuario modificado: ' + p.nombre);
  return p;
}
var ADMIN_USUARIOS = {
  crear: function (U, b, esc) { exigir(U, ADMINS); return esc(function () { return crearUsuario(U, b); }); },
  importar: function (U, b, esc) {
    exigir(U, ADMINS);
    if (!Array.isArray(b.filas) || !b.filas.length || b.filas.length > 30) falla('Envía entre 1 y 30 filas por vez.');
    return esc(function () {
      return { resultados: b.filas.map(function (f) {
        try { var r = crearUsuario(U, { rol: 'proveedor', nombre: f.nombre, tipo: f.tipo, correo: f.correo, telefono: f.telefono, num_prov: f.num_prov, comprador: f.comprador, tipo_entrega: f.tipo_entrega }); return { ok: true, nombre: r.nombre, tipo: r.tipo, password_temporal: r.password_temporal }; }
        catch (e) { if (!e.esApp) { console.error(e); } return { ok: false, nombre: String(f && f.nombre || ''), error: e.esApp ? e.message : 'No se pudo crear.' }; }
      }) };
    });
  },
  reiniciar_password: function (U, b, esc) {
    exigir(U, ADMINS);
    return esc(function () {
      var p = perfilPorId(b.id); if (!p) falla('Usuario no encontrado.');
      if (p.rol !== 'proveedor' && U.rol !== 'admin_principal') falla('Solo el administrador principal modifica al personal.');
      if (p.rol === 'admin_principal' && p.id !== U.id) falla('No se puede modificar al administrador principal.');
      var pw = generarPassword(); fijarPassword(p.id, pw, true); auditar(U, 'password_reiniciada', 'perfiles', p.id, 'Contraseña reiniciada: ' + p.nombre);
      return { password_temporal: pw };
    });
  },
  activar: function (U, b, esc) {
    exigir(U, ADMINS);
    return esc(function () { actualizarPerfil(U, { p_id: b.id, p_activo: !!b.activo }); return { ok: true }; });
  }
};

// ---------------------------------------------------------------------------
// Lecturas (con el mismo alcance que tenían las políticas de seguridad de la base)
// ---------------------------------------------------------------------------
function publicoPerfil(p) { var r = limpia(p); delete r.pw_sal; delete r.pw_hash; delete r.sesion_v; return r; }
var LECTURAS = {
  miPerfil: function (U) { return publicoPerfil(U); },
  configCitas: function (U) { exigir(U, ROLES); return configuracion(); },
  listaPerfiles: function (U) {
    exigir(U, ROLES);
    var l = leerTabla('Perfiles'); if (STAFF.indexOf(U.rol) < 0) l = l.filter(function (p) { return p.id === U.id; });
    return l.map(publicoPerfil).sort(function (a, b) { return a.nombre.localeCompare(b.nombre, 'es'); });
  },
  citas: function (U, a) {
    exigir(U, ROLES);
    var l = leerTabla('Citas'); if (U.rol === 'proveedor') l = l.filter(function (c) { return c.proveedor_id === U.id; });
    if (a.ids) { if (!Array.isArray(a.ids) || a.ids.length > 2000) falla('Solicitud no válida.'); l = l.filter(function (c) { return a.ids.indexOf(c.id) >= 0; }); }
    if (a.desde) l = l.filter(function (c) { return c.fecha >= a.desde; });
    if (a.hasta) l = l.filter(function (c) { return c.fecha <= a.hasta; });
    var ord = a.orden === 'desc' ? -1 : 1;
    l = l.slice().sort(function (x, y) { return ord * ((x.fecha + ('0' + x.hora).slice(-2)).localeCompare(y.fecha + ('0' + y.hora).slice(-2))); });
    return l.slice(0, a.limite ? Math.min(Number(a.limite), 2000) : 2000).map(limpia);
  },
  bloqueos: function (U, a) {
    exigir(U, ROLES);
    return leerTabla('Bloqueos').filter(function (b) { return (!a.desde || b.fecha >= a.desde) && (!a.hasta || b.fecha <= a.hasta); }).sort(function (x, y) { return x.fecha.localeCompare(y.fecha); }).slice(0, 100).map(limpia);
  },
  solicitudes: function (U) {
    exigir(U, ROLES);
    var l = leerTabla('Solicitudes'); if (U.rol === 'proveedor') l = l.filter(function (s) { return s.proveedor_id === U.id; });
    return l.slice().sort(function (x, y) { return y.creada_en.localeCompare(x.creada_en); }).slice(0, 300).map(limpia);
  },
  vistaSolicitudes: function (U) {     // todo lo que necesita la pantalla de solicitudes, en una sola lectura
    var sols = LECTURAS.solicitudes(U), ids = {}; sols.forEach(function (x) { ids[x.cita_id] = 1; });
    var citas = leerTabla('Citas').filter(function (c) { return ids[c.id] && (U.rol !== 'proveedor' || c.proveedor_id === U.id); }).map(limpia);
    return { solicitudes: sols, citas: citas, perfiles: LECTURAS.listaPerfiles(U) };
  },
  reporte_proveedores: function (U, a) {
    exigir(U, STAFF);
    if (!a.p_desde || !a.p_hasta || !fechaValida(a.p_desde) || !fechaValida(a.p_hasta) || a.p_hasta < a.p_desde || diasEntre(a.p_desde, a.p_hasta) > 366) falla('Rango de fechas no válido');
    var m = {};
    leerTabla('Citas').filter(function (c) { return c.fecha >= a.p_desde && c.fecha <= a.p_hasta; }).forEach(function (c) {
      var p = perfilPorId(c.proveedor_id); if (!p) return;
      var r = m[p.id] || (m[p.id] = { proveedor_id: p.id, proveedor: p.nombre, num_prov: p.num_prov, comprador: p.comprador, tipo_entrega: p.tipo_entrega, tipo: p.tipo, confirmadas: 0, no_entrego: 0, canceladas: 0, cajas: 0, tarimas: 0 });
      if (c.estado === 'confirmada') r.confirmadas++; else if (c.estado === 'no_entrego') r.no_entrego++; else r.canceladas++;
      if (c.estado !== 'cancelada') { r.cajas += c.cajas || 0; r.tarimas += c.tarimas || 0; }
    });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (x, y) { return x.proveedor.localeCompare(y.proveedor, 'es'); });
  },
  auditoria: function (U, a) {
    exigir(U, STAFF);
    // La bitácora crece sin parar: se busca por fecha en la columna de fechas y solo se leen las filas del rango.
    var h = hoja('Auditoria'), cols = COLS.Auditoria, n = h.getLastRow();
    if (n < 2) return [];
    var cota = function (d, fin) { if (!d || !fechaValida(d)) return null; var p = partesFecha(d); return Date.UTC(p[0], p[1] - 1, p[2] + (fin ? 1 : 0), OFFSET_MX_H); };
    var d0 = cota(a.desde, false), d1 = cota(a.hasta, true), ini = 2, fin = n;
    if (d0 != null || d1 != null) {
      var fechas = h.getRange(2, 2, n - 1, 1).getValues().map(function (r) { return new Date(r[0]).getTime(); });
      if (d0 != null) { ini = n + 1; for (var i = 0; i < fechas.length; i++) if (fechas[i] >= d0) { ini = i + 2; break; } }
      if (d1 != null) { fin = 1; for (var j = fechas.length - 1; j >= 0; j--) if (fechas[j] < d1) { fin = j + 2; break; } }
    }
    if (fin < ini) return [];
    var vals = h.getRange(ini, 1, fin - ini + 1, cols.length).getValues(), l = [], txt = a.texto ? sinAcentos(String(a.texto).slice(0, 80)) : '';
    for (var k = vals.length - 1; k >= 0; k--) {
      var o = {}; for (var c = 0; c < cols.length; c++) o[cols[c]] = vals[k][c] === '' ? null : String(vals[k][c]);
      if (!o.id) continue;
      if (a.registro_id) { if (o.registro_id !== String(a.registro_id)) continue; }
      else if (OCULTAS_BITACORA[o.accion]) continue;       // altas, ediciones y cambios propios de contraseña se guardan pero no se muestran
      if (a.accion && o.accion !== a.accion) continue;
      if (txt && (sinAcentos(o.resumen || '') + ' ' + sinAcentos(o.actor_nombre || '')).indexOf(txt) < 0) continue;
      if (d0 != null && new Date(o.ocurrido_en).getTime() < d0) continue;
      if (d1 != null && new Date(o.ocurrido_en).getTime() >= d1) continue;
      l.push(o);
    }
    var off = Math.max(0, Number(a.desplazamiento) || 0), t = Math.min(Math.max(1, Number(a.tam) || 100), 200);
    return l.slice(off, off + t);
  }
};

// ---------------------------------------------------------------------------
// Punto de entrada único desde la pantalla
// ---------------------------------------------------------------------------
function api(token, nombre, args) {
  var t0 = Date.now(), r = apiInterna(token, nombre, args);
  r.t = Date.now() - t0;      // milisegundos que tardó el servidor (se muestra en el pie de la app para saber dónde se va el tiempo)
  return r;
}
function apiInterna(token, nombre, args) {
  olvidar();
  try {
    args = args && typeof args === 'object' ? args : {};
    nombre = String(nombre || '');
    if (nombre === 'buscar') return { ok: true, data: accionBuscar(args) };
    if (nombre === 'entrar') return { ok: true, data: accionEntrar(args) };
    var s = sesionDe(token);
    if (!s) return { ok: false, codigo: 'SESION', error: 'Tu sesión venció. Inicia sesión de nuevo.' };
    var U = s.perfil;
    if (nombre === 'salir') { cerrarSesionToken(token); return { ok: true, data: null }; }
    if (nombre === 'miPerfil') return { ok: true, data: LECTURAS.miPerfil(U) };
    if (nombre === 'inicio') return { ok: true, data: datosInicio(U) };
    if (nombre === 'lote') {          // varias lecturas en una sola llamada (ahorra viajes al servidor)
      if (miRol(U) === null) noAutorizado();
      var ll = Array.isArray(args.llamadas) ? args.llamadas.slice(0, 8) : falla('Solicitud no válida.');
      return { ok: true, data: ll.map(function (c) {
        var n = String(c && c.nombre || ''), a = c && c.args && typeof c.args === 'object' ? c.args : {};
        try {
          if (n.indexOf('leer:') === 0 && propio(LECTURAS, n.slice(5))) return { ok: true, data: LECTURAS[n.slice(5)](U, a) };
          if (n === 'disponibilidad' && propio(RPC, n)) return { ok: true, data: RPC[n](U, a, null) };
          return { ok: false, error: 'Operación no válida.' };
        } catch (e) { return { ok: false, error: e && e.esApp ? e.message : 'Ocurrió un error. Intenta de nuevo.' }; }
      }) };
    }
    if (nombre === 'cambiar_password') {
      var nueva = String(args.nueva || ''), prob = validarPassword(nueva, U.nombre);
      if (prob) falla(prob);
      return { ok: true, data: conCandado(function () {
        var p = perfilPorId(U.id);
        if (p.pw_hash && igualesSeguro(cifrar(nueva, p.pw_sal), p.pw_hash)) falla('La nueva contraseña debe ser distinta a la temporal.');
        fijarPassword(p.id, nueva, false);
        auditar(p, 'password_propia', 'perfiles', p.id, 'Cambió su propia contraseña: ' + p.nombre);
        var q = perfilPorId(p.id); s.datos.v = q.sesion_v; s.datos.t = Date.now();
        CacheService.getScriptCache().put(s.clave, JSON.stringify(s.datos), VIDA_SESION_SEG);
        return null;
      }) };
    }
    if (miRol(U) === null) noAutorizado();      // con contraseña temporal no se puede hacer nada más
    var esc = function (fn) { return conCandado(fn); };
    if (propio(RPC, nombre)) return { ok: true, data: RPC[nombre](U, args, esc) };
    if (nombre.indexOf('admin:') === 0 && propio(ADMIN_USUARIOS, nombre.slice(6))) return { ok: true, data: ADMIN_USUARIOS[nombre.slice(6)](U, args, esc) };
    if (nombre.indexOf('leer:') === 0 && propio(LECTURAS, nombre.slice(5))) return { ok: true, data: LECTURAS[nombre.slice(5)](U, args) };
    return { ok: false, error: 'Operación no válida.' };
  } catch (e) {
    if (e && e.esApp) return { ok: false, codigo: e.codigo, error: e.message };
    console.error('Error interno: ' + (e && e.stack || e));
    return { ok: false, codigo: 'INTERNO', error: 'Ocurrió un error. Intenta de nuevo; si continúa, avisa al administrador.' };
  } finally { olvidar(); }
}
