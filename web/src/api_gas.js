// Conexión con el servidor de Apps Script (hoja de cálculo). Mismas funciones que api.js (versión Supabase),
// para que las pantallas no cambien. Todo lo que llega del navegador se vuelve a validar en el servidor.
export const configurado = typeof window !== 'undefined' && !!(window.google && window.google.script && window.google.script.run);

export class ErrorApp extends Error {}

let tokenMemoria = null;
const guardarToken = (t) => { tokenMemoria = t; try { t ? sessionStorage.setItem('citas_token', t) : sessionStorage.removeItem('citas_token'); } catch { /* sin almacenamiento: queda en memoria */ } };
const leerToken = () => { try { return sessionStorage.getItem('citas_token') || tokenMemoria; } catch { return tokenMemoria; } };

const esLectura = (n) => n.startsWith('leer:') || n === 'disponibilidad' || n === 'buscar' || n === 'miPerfil' || n === 'inicio' || n === 'lote';
// Las lecturas se reintentan una vez si Google está saturado; las escrituras NUNCA se reintentan solas (para no duplicar nada).
function llamar(nombre, args = {}, conToken = true, intento = 0) {
  const inicio = Date.now();
  return new Promise((resolver, rechazar) => {
    window.google.script.run
      .withSuccessHandler((r) => {
        if (r && typeof r.t === 'number') window.dispatchEvent(new CustomEvent('tiempo-servidor', { detail: { nombre, total: Date.now() - inicio, servidor: r.t } }));
        if (r && r.ok) return resolver(r.data);
        if (r && r.codigo === 'SESION') {
          guardarToken(null);
          window.dispatchEvent(new CustomEvent('sesion-vencida'));
        }
        rechazar(new ErrorApp((r && r.error) || 'No se pudo completar la operación.'));
      })
      .withFailureHandler(() => {
        if (intento < 1 && esLectura(nombre)) setTimeout(() => llamar(nombre, args, conToken, intento + 1).then(resolver, rechazar), 1500 + Math.random() * 1000);
        else rechazar(new ErrorApp('No hay conexión con el servidor o está muy ocupado. Intenta de nuevo en unos segundos.'));
      })
      .api(conToken ? leerToken() : null, nombre, args);
  });
}

// ---- Caché de lecturas en el navegador (se muestra al instante y se renueva por detrás) ----
// Cada lectura tiene dos tiempos [fresco, rancio] en segundos: antes de "fresco" se usa tal cual; entre "fresco" y "rancio" se
// muestra lo guardado al instante y se pide la versión nueva por detrás (si cambió algo, la pantalla avisa y se actualiza con un clic);
// pasado "rancio" se espera al servidor. Cualquier escritura propia vacía la caché.
const VIDA = { 'leer:listaPerfiles': [120, 1800], 'leer:configCitas': [120, 1800], 'leer:solicitudes': [30, 600], 'leer:vistaSolicitudes': [30, 600], 'leer:citas': [15, 90], 'leer:bloqueos': [15, 90], 'disponibilidad': [20, 120], 'leer:reporte_proveedores': [60, 600] };
const cache = new Map(), enVuelo = new Map();
let cacheGen = 0, rastro = new Map();
const clave = (n, a) => `${n}|${JSON.stringify(a)}`;
const edad = (e) => (Date.now() - e.t) / 1000;
export function invalidar() { cacheGen++; cache.clear(); enVuelo.clear(); }
const vaciarTodo = invalidar;
// Lo que usa la pantalla actual (para avisar solo de cambios que le importan y para renovarlo cada cierto tiempo)
// "ignorar": lecturas cuyos cambios no importan en esta pantalla (se actualizan en silencio, sin aviso)
let ignorados = [];
export function nuevaPantalla(ignorar = []) { rastro = new Map(); ignorados = ignorar; textosPendientes = []; }
let avisoPendiente = null, textosPendientes = [];
function notificar(texto) {
  textosPendientes.push(texto);
  clearTimeout(avisoPendiente);
  avisoPendiente = setTimeout(() => { const t = [...new Set(textosPendientes)]; textosPendientes = []; window.dispatchEvent(new CustomEvent('datos-nuevos', { detail: { texto: t.join(', ') } })); }, 300);
}
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
// Solo se avisa de dos cosas: citas NUEVAS y solicitudes de cambio NUEVAS. Cualquier otro cambio se aplica en silencio.
function idsNuevos(antes, ahora) { const v = new Set(antes.map((x) => x.id)); return ahora.filter((x) => !v.has(x.id)).length; }
function describirCambio(n, antes, ahora) {
  if (antes === ahora) return null;
  try {
    if (n === 'leer:citas') { const k = idsNuevos(JSON.parse(antes), JSON.parse(ahora)); return k ? plural(k, 'cita nueva', 'citas nuevas') : null; }
    if (n === 'leer:solicitudes' || n === 'leer:vistaSolicitudes') {
      const a = JSON.parse(antes), b = JSON.parse(ahora), k = n === 'leer:solicitudes' ? idsNuevos(a, b) : idsNuevos(a.solicitudes, b.solicitudes);
      return k ? plural(k, 'solicitud de cambio nueva', 'solicitudes de cambio nuevas') : null;
    }
  } catch { return null; }
  return null;
}
function guardar(n, a, datos) {
  if (!VIDA[n]) return false;
  const json = JSON.stringify(datos), k = clave(n, a), previa = cache.get(k);
  cache.set(k, { datos, t: Date.now(), json });
  const cambio = previa ? describirCambio(n, previa.json, json) : null;
  if (n === 'leer:vistaSolicitudes' && datos) {          // esta lectura ya trae solicitudes y perfiles: se aprovechan para otras pantallas
    cache.set(clave('leer:solicitudes', {}), { datos: datos.solicitudes, t: Date.now(), json: JSON.stringify(datos.solicitudes) });
    cache.set(clave('leer:listaPerfiles', {}), { datos: datos.perfiles, t: Date.now(), json: JSON.stringify(datos.perfiles) });
  }
  return cambio;
}
function refrescar(n, a, segundoPlano) {
  const k = clave(n, a); if (enVuelo.has(k)) return enVuelo.get(k);
  const gen = cacheGen;
  const p = llamar(n, a).then((d) => { if (gen === cacheGen) { const cambio = guardar(n, a, d); if (segundoPlano && cambio && rastro.has(k) && !ignorados.includes(n)) notificar(cambio); } return d; }).finally(() => enVuelo.delete(k));
  enVuelo.set(k, p); return p;
}
function leer(nombre, args = {}) {
  const k = clave(nombre, args); rastro.set(k, [nombre, args]);
  const e = cache.get(k), v = VIDA[nombre];
  if (e && v) {
    const ed = edad(e);
    if (ed < v[0]) return Promise.resolve(e.datos);
    if (ed < v[1]) { refrescar(nombre, args, true).catch(() => {}); return Promise.resolve(e.datos); }
  }
  return refrescar(nombre, args, false);
}
// Pide varias lecturas en UNA sola llamada al servidor
async function pedir(lista, segundoPlano) {
  const gen = cacheGen; let datos;
  if (lista.length === 1) datos = [await llamar(lista[0][0], lista[0][1] || {})];
  else {
    const r = await llamar('lote', { llamadas: lista.map(([n, a]) => ({ nombre: n, args: a || {} })) });
    datos = r.map((x) => { if (!x || !x.ok) throw new ErrorApp((x && x.error) || 'No se pudo completar la operación.'); return x.data; });
  }
  if (gen === cacheGen) lista.forEach(([n, a = {}], i) => { const cambio = guardar(n, a, datos[i]); if (segundoPlano && cambio && rastro.has(clave(n, a)) && !ignorados.includes(n)) notificar(cambio); });
  return datos;
}
async function leerVarios(llamadas) {
  const res = [], faltan = [], rancias = [];
  llamadas.forEach(([n, a = {}], i) => {
    rastro.set(clave(n, a), [n, a]);
    const e = cache.get(clave(n, a)), v = VIDA[n];
    if (e && v && edad(e) < v[0]) res[i] = e.datos;
    else if (e && v && edad(e) < v[1]) { res[i] = e.datos; rancias.push(i); }
    else faltan.push(i);
  });
  if (faltan.length) { const ds = await pedir(faltan.map((i) => llamadas[i]), false); faltan.forEach((i, j) => { res[i] = ds[j]; }); }
  if (rancias.length) pedir(rancias.map((i) => llamadas[i]), true).catch(() => {});
  return res;
}
// Renueva por detrás lo que está viendo la persona (para el personal, cada par de minutos): si hay algo nuevo, aparece el aviso
export function renovarPantalla() {
  const lista = [...rastro.values()].filter(([n]) => VIDA[n]);
  if (lista.length) pedir(lista.slice(0, 8), true).catch(() => {});
}

export const rpc = async (nombre, args = {}) => { vaciarTodo(); try { return await llamar(nombre, args); } finally { vaciarTodo(); } };
export const admin = async (accion, datos = {}) => { vaciarTodo(); try { return await llamar(`admin:${accion}`, datos); } finally { vaciarTodo(); } };

export async function buscarProveedores(q) { return (await llamar('buscar', { q }, false)).coincidencias || []; }
export async function entrar(tipo, usuario, password) {
  vaciarTodo();
  const r = await llamar('entrar', { tipo, usuario, password }, false);
  guardarToken(r.token); inicioPendiente = r.inicio || null;
}
export async function cerrarSesion() {
  try { if (leerToken()) await llamar('salir'); } finally { guardarToken(null); vaciarTodo(); inicioPendiente = null; }
}
export const cambiarPassword = (nueva) => llamar('cambiar_password', { nueva });

// Al iniciar sesión el servidor ya manda perfil, configuración y pendientes: no hace falta pedirlos otra vez.
let inicioPendiente = null;
export async function inicio() {
  if (!leerToken()) return null;
  if (inicioPendiente) { const r = inicioPendiente; inicioPendiente = null; return r; }
  try { return await llamar('inicio'); } catch (e) { return null; }
}
export async function miPerfil() { const r = await inicio(); return r ? r.perfil : null; }
export const configCitas = () => leer('leer:configCitas');
export const listaPerfiles = () => leer('leer:listaPerfiles');
export const citasRango = (desde, hasta) => leer('leer:citas', { desde, hasta });
export const citasPorIds = (ids) => (ids.length ? leer('leer:citas', { ids }) : Promise.resolve([]));
export const misCitas = () => leer('leer:citas', { orden: 'desc', limite: 300 });
export const bloqueosRango = (desde, hasta) => leer('leer:bloqueos', { desde, hasta });
export const solicitudes = () => leer('leer:solicitudes');
export const disponibilidad = (desde, hasta) => leer('disponibilidad', { p_desde: desde, p_hasta: hasta });
export const reporte = (desde, hasta) => leer('leer:reporte_proveedores', { p_desde: desde, p_hasta: hasta });
// Pantallas completas con un solo viaje al servidor
export const vistaAgenda = async (desde, hasta) => { const [c, b, p, s] = await leerVarios([['leer:citas', { desde, hasta }], ['leer:bloqueos', { desde, hasta }], ['leer:listaPerfiles'], ['leer:solicitudes']]); return { citas: c, bloqueos: b, perfiles: p, solicitudes: s }; };
export const vistaSolicitudes = async () => (await leerVarios([['leer:vistaSolicitudes']]))[0];
export const vistaAgendar = async (desde, hasta) => { const [d, m] = await leerVarios([['disponibilidad', { p_desde: desde, p_hasta: hasta }], ['leer:citas', { orden: 'desc', limite: 300 }]]); return { filas: d, mias: m }; };
export const vistaMisCitas = async () => { const [c, s] = await leerVarios([['leer:citas', { orden: 'desc', limite: 300 }], ['leer:solicitudes']]); return { citas: c, solicitudes: s }; };
// Adelanta (sin estorbar) lo que se va a necesitar al cambiar de pestaña
export function precargar(esProveedor) {
  setTimeout(() => { (esProveedor ? vistaMisCitas() : vistaSolicitudes()).catch(() => {}); }, 300);
}
export const historialDe = (registroId) => llamar('leer:auditoria', { registro_id: registroId, tam: 100 });
export const calentar = () => llamar('buscar', { q: '###' }, false).catch(() => {});
export const auditoria = ({ desde, hasta, accion, texto, desplazamiento = 0, tam = 100 }) => llamar('leer:auditoria', { desde, hasta, accion, texto, desplazamiento, tam });
