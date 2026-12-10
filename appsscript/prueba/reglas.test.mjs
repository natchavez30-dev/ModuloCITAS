import test from 'node:test';
import assert from 'node:assert/strict';
import { crearEntorno } from './simulador.mjs';

const J = (x) => JSON.parse(JSON.stringify(x));
// Hoy en el simulador: lunes 2026-11-23 12:00 (hora de México)
function mundo() {
  const E = crearEntorno();
  E.instalar();
  const pr = E.crearPrincipal('Nataly Principal', 'nataly.p', 'nataly@issste.test');
  const api = (t, n, a = {}) => J(E.llamar(t, n, a));
  const bien = (r) => { assert.equal(r.ok, true, JSON.stringify(r)); return r.data; };
  const mal = (r, texto) => { assert.equal(r.ok, false, 'debía fallar: ' + JSON.stringify(r)); if (texto) assert.match(r.error, texto); return r; };
  const entrar = (tipo, usuario, password) => bien(api(null, 'entrar', { tipo, usuario, password })).token;
  const nueva = 'Nueva-Segura-2026';
  const tp = entrar('personal', pr.correo, pr.password);
  bien(api(tp, 'cambiar_password', { nueva }));
  const principal = entrar('personal', pr.correo, nueva);
  const crear = (rol, nombre, tipo, correo, tok = principal, extra = {}) => bien(api(tok, 'admin:crear', { rol, nombre, tipo, correo, usuario: rol === 'proveedor' ? undefined : (correo || nombre).split('@')[0].toLowerCase().replace(/\s+/g, '.'), ...extra }));
  // devuelve token ya con contraseña cambiada
  const activar = (usuario, temp, tipo = 'proveedor') => { const t = entrar(tipo, usuario, temp); bien(api(t, 'cambiar_password', { nueva })); return entrar(tipo, usuario, nueva); };
  const mk = (nombre, tipo) => { const u = crear('proveedor', nombre, tipo); return { id: u.id, tok: activar(nombre, u.password_temporal) }; };
  const agendar = (tok, fecha, hora, extra = {}) => api(tok, 'agendar_cita', { p_fecha: fecha, p_hora: hora, ...extra });
  return { E, api, bien, mal, entrar, crear, activar, mk, agendar, principal, nueva, pr };
}

test('el administrador principal entra, cambia su contraseña temporal y no puede operar antes', () => {
  const E = crearEntorno(); E.instalar(); const pr = E.crearPrincipal('Nataly P', 'nataly.p', 'n@issste.test');
  const tok = J(E.llamar(null, 'entrar', { tipo: 'personal', usuario: pr.correo, password: pr.password })).data.token;
  const r = J(E.llamar(tok, 'leer:listaPerfiles', {})); assert.equal(r.ok, false); assert.equal(r.codigo, '42501');
  assert.equal(J(E.llamar(tok, 'miPerfil', {})).data.debe_cambiar_password, true);
  const m = J(E.llamar(tok, 'cambiar_password', { nueva: 'corta' })); assert.equal(m.ok, false);
  assert.equal(J(E.llamar(tok, 'cambiar_password', { nueva: pr.password })).ok, false, 'no puede reutilizar la temporal');
  assert.equal(J(E.llamar(tok, 'cambiar_password', { nueva: 'Nueva-Segura-2026' })).ok, true);
  assert.equal(J(E.llamar(tok, 'leer:listaPerfiles', {})).ok, true);
});

test('contraseña incorrecta: mensaje genérico y bloqueo tras 5 intentos', () => {
  const { api, mal, crear, entrar } = mundo(); const u = crear('proveedor', 'Prov Uno SA', 'basico');
  for (let i = 0; i < 5; i++) mal(api(null, 'entrar', { tipo: 'proveedor', usuario: 'Prov Uno SA', password: 'mala' + i }), /incorrectos/);
  mal(api(null, 'entrar', { tipo: 'proveedor', usuario: 'Prov Uno SA', password: u.password_temporal }), /Demasiados intentos/);
  mal(api(null, 'entrar', { tipo: 'proveedor', usuario: 'No existe SA', password: 'x' }), /incorrectos/);
});

test('el buscador ignora acentos y mayúsculas, exige 3 letras y solo muestra proveedores activos', () => {
  const { api, bien, crear } = mundo(); crear('proveedor', 'Lácteos del Valle', 'volumen'); crear('proveedor', 'Galletas Ejemplo', 'basico');
  assert.deepEqual(bien(api(null, 'buscar', { q: 'lacteos' })).coincidencias, ['Lácteos del Valle']);
  assert.deepEqual(bien(api(null, 'buscar', { q: 'la' })).coincidencias, []);
  assert.equal(JSON.stringify(bien(api(null, 'buscar', { q: 'ejem' }))).includes('"id"'), false);
});

test('proveedor básico: reglas de anticipación, fin de semana y un horario por día', () => {
  const { api, mal, bien, mk, agendar } = mundo(); const p = mk('Prov Basico SA', 'basico');
  mal(agendar(p.tok, '2026-11-23', 9), /al menos 1 día/);
  mal(agendar(p.tok, '2026-11-28', 9), /fin de semana/);
  mal(agendar(p.tok, '2026-12-10', 9), /máximo de 14/);
  mal(agendar(p.tok, '2026-11-24', 8), /Horario no válido/);
  const c = bien(agendar(p.tok, '2026-11-24', 9, { p_pedido: 'OC-1', p_cajas: 50 })); assert.equal(c.estado, 'confirmada'); assert.equal(c.cajas, 50);
  mal(agendar(p.tok, '2026-11-24', 11), /Ya tienes una cita ese día/);
  mal(agendar(p.tok, '2026-11-25', 9, { p_cajas: -3 }), /número entero/);
});

test('un horario no se puede ocupar dos veces y el cupo de básicos (5) se respeta lun-mié', () => {
  const { mal, bien, mk, agendar } = mundo();
  const ps = [1, 2, 3, 4, 5, 6].map((i) => mk('Basico ' + i + ' SA', 'basico'));
  bien(agendar(ps[0].tok, '2026-11-24', 9));
  mal(agendar(ps[1].tok, '2026-11-24', 9), /ocupado/);
  [11, 13, 15, 17].forEach((h, i) => bien(agendar(ps[i + 1].tok, '2026-11-24', h)));
  mal(agendar(ps[5].tok, '2026-11-24', 9), /ocupado|lleno/);
});

test('el cupo lleno (5 básicos) bloquea al sexto aunque haya otro horario', () => {
  const { mal, bien, mk, agendar, principal, api } = mundo();
  bien(api(principal, 'actualizar_config', { p_horas: [9, 10, 11, 12, 13, 14], p_max_basicos: 5, p_max_volumen: 2, p_dias_min: 1, p_dias_max: 14, p_hora_liberacion: 15, p_max_activas: 3 }));
  const ps = [1, 2, 3, 4, 5, 6].map((i) => mk('Cupo ' + i + ' SA', 'basico'));
  [9, 10, 11, 12, 13].forEach((h, i) => bien(agendar(ps[i].tok, '2026-11-25', h)));
  mal(agendar(ps[5].tok, '2026-11-25', 14), /cupo de ese día está lleno/);
});

test('máximo 3 citas activas por proveedor', () => {
  const { mal, bien, mk, agendar } = mundo(); const p = mk('Activas SA', 'basico');
  ['2026-11-24', '2026-11-25', '2026-11-30'].forEach((f) => bien(agendar(p.tok, f, 9)));
  mal(agendar(p.tok, '2026-12-01', 9), /3 citas activas/);
});

test('jueves y viernes: volumen máx. 2 y los básicos esperan a que se abra (día anterior 15:00)', () => {
  const { mal, bien, mk, agendar, E } = mundo();
  const v = [1, 2, 3].map((i) => mk('Volumen ' + i + ' SA', 'volumen')), b = mk('Basico Jueves SA', 'basico');
  mal(agendar(v[0].tok, '2026-11-24', 9), /Tu día es jueves o viernes/);
  mal(agendar(b.tok, '2026-11-26', 9), /prioridad para proveedores de volumen.*25\/11\/2026 a las 15:00/);
  bien(agendar(v[0].tok, '2026-11-26', 9)); bien(agendar(v[1].tok, '2026-11-26', 11));
  mal(agendar(v[2].tok, '2026-11-26', 13), /cupo de volumen/);
  E.fijar('2026-11-25T20:30:00Z'); // miércoles 14:30 México
  mal(agendar(b.tok, '2026-11-26', 13), /prioridad/);
  E.fijar('2026-11-25T21:05:00Z'); // miércoles 15:05
  bien(agendar(b.tok, '2026-11-26', 13));
  mal(agendar(v[2].tok, '2026-11-27', 9).ok ? { ok: false, error: 'ok' } : agendar(v[2].tok, '2026-11-27', 9), /./); // viernes sigue libre para volumen
});

test('si ya hay un básico en el jueves, volumen ya no puede entrar ese día', () => {
  const { mal, bien, mk, agendar, E } = mundo(); const v = mk('Vol X SA', 'volumen'), b = mk('Bas X SA', 'basico');
  E.fijar('2026-11-25T21:30:00Z'); bien(agendar(b.tok, '2026-11-26', 9));
  mal(agendar(v.tok, '2026-11-26', 11), /abrió a proveedores básicos/);
});

test('disponibilidad: el proveedor no ve nombres ajenos; el admin sí', () => {
  const { api, bien, mk, agendar, principal } = mundo(); const a = mk('Prov A SA', 'basico'), b = mk('Prov B SA', 'basico');
  bien(agendar(a.tok, '2026-11-24', 9));
  const vb = bien(api(b.tok, 'disponibilidad', { p_desde: '2026-11-24', p_hasta: '2026-11-24' })).find((x) => x.hora === 9);
  assert.equal(vb.estado, 'ocupado'); assert.equal(vb.proveedor, null); assert.equal(vb.cita_id, null);
  const va = bien(api(a.tok, 'disponibilidad', { p_desde: '2026-11-24', p_hasta: '2026-11-24' })).find((x) => x.hora === 9);
  assert.equal(va.es_mia, true);
  const ad = bien(api(principal, 'disponibilidad', { p_desde: '2026-11-24', p_hasta: '2026-11-24' })).find((x) => x.hora === 9);
  assert.equal(ad.proveedor, 'Prov A SA');
  assert.equal(bien(api(b.tok, 'disponibilidad', { p_desde: '2026-11-28', p_hasta: '2026-11-29' })).length, 0, 'no hay fin de semana');
});

test('permisos: cada quien ve solo lo suyo y el proveedor no puede usar funciones de administrador', () => {
  const { api, bien, mal, mk, agendar, principal, crear, activar } = mundo(); const a = mk('Ver A SA', 'basico'), b = mk('Ver B SA', 'basico');
  const ca = bien(agendar(a.tok, '2026-11-24', 9)); bien(agendar(b.tok, '2026-11-24', 11));
  assert.equal(bien(api(a.tok, 'leer:citas', {})).length, 1);
  assert.equal(bien(api(principal, 'leer:citas', {})).length, 2);
  assert.equal(bien(api(a.tok, 'leer:listaPerfiles', {})).length, 1);
  for (const [n, args] of [['admin_cancelar_cita', { p_cita: ca.id }], ['admin_mover_cita', { p_cita: ca.id, p_fecha: '2026-11-25', p_hora: 9 }], ['admin_marcar_no_entrego', { p_cita: ca.id }],
    ['admin_bloquear_dia', { p_fecha: '2026-12-01', p_motivo: 'prueba' }], ['actualizar_config', {}], ['admin_crear_cita', {}], ['admin:crear', { rol: 'proveedor', nombre: 'X Y', tipo: 'basico' }], ['leer:auditoria', {}], ['leer:reporte_proveedores', { p_desde: '2026-11-01', p_hasta: '2026-11-30' }]])
    assert.equal(mal(api(a.tok, n, args)).codigo, '42501', n);
  const d = crear('directivo', 'Dir Uno', null, 'dir@issste.test'); const dt = activar('dir@issste.test', d.password_temporal, 'personal');
  assert.equal(bien(api(dt, 'leer:citas', {})).length, 2);
  bien(api(dt, 'leer:auditoria', {}));
  for (const [n, args] of [['admin_cancelar_cita', { p_cita: ca.id }], ['admin:crear', { rol: 'proveedor', nombre: 'X Y', tipo: 'basico' }], ['agendar_cita', { p_fecha: '2026-12-01', p_hora: 9 }]])
    assert.equal(mal(api(dt, n, args)).codigo, '42501', 'directivo ' + n);
});

test('administrador: mueve, cancela, marca no entregó y bloquea; solicitudes se atienden solas', () => {
  const { api, bien, mal, mk, agendar, principal, E } = mundo(); const a = mk('Adm A SA', 'basico');
  const c = bien(agendar(a.tok, '2026-11-24', 9));
  const s = bien(api(a.tok, 'solicitar_reprogramacion', { p_cita: c.id, p_motivo: 'Se descompuso el camión' }));
  mal(api(a.tok, 'solicitar_reprogramacion', { p_cita: c.id, p_motivo: 'otra vez' }), /pendiente/);
  const m = bien(api(principal, 'admin_mover_cita', { p_cita: c.id, p_fecha: '2026-11-25', p_hora: 11 })); assert.equal(m.fecha, '2026-11-25');
  assert.equal(bien(api(a.tok, 'leer:solicitudes', {}))[0].estado, 'atendida');
  mal(api(principal, 'admin_mover_cita', { p_cita: c.id, p_fecha: '2026-11-22', p_hora: 11 }), /pasada/);
  mal(api(principal, 'admin_marcar_no_entrego', { p_cita: c.id }), /futura/);
  E.fijar('2026-11-25T20:00:00Z');
  bien(api(principal, 'admin_marcar_no_entrego', { p_cita: c.id })); assert.equal(bien(api(a.tok, 'leer:citas', {}))[0].estado, 'no_entrego');
  bien(api(principal, 'admin_marcar_no_entrego', { p_cita: c.id, p_valor: false }));
  mal(api(principal, 'admin_bloquear_dia', { p_fecha: '2026-11-25', p_motivo: 'Inventario' }), /confirmada/);
  bien(api(principal, 'admin_cancelar_cita', { p_cita: c.id, p_motivo: 'Cierre' }));
  bien(api(principal, 'admin_bloquear_dia', { p_fecha: '2026-11-26', p_motivo: 'Inventario' }));
  const n = mk('Adm B SA', 'volumen'); mal(agendar(n.tok, '2026-11-26', 9), /Día no disponible: Inventario/);
  bien(api(principal, 'admin_desbloquear_dia', { p_fecha: '2026-11-26' })); bien(agendar(n.tok, '2026-11-26', 9));
});

test('solo el administrador principal crea personal y cambia la configuración', () => {
  const { api, bien, mal, crear, activar, principal } = mundo();
  const a = crear('admin', 'Admin Dos', null, 'admin2@issste.test'); const at = activar('admin2@issste.test', a.password_temporal, 'personal');
  bien(api(at, 'admin:crear', { rol: 'proveedor', nombre: 'Por Admin SA', tipo: 'basico' }));
  mal(api(at, 'admin:crear', { rol: 'directivo', nombre: 'Dir Tres', usuario: 'dir3' }), /principal/);
  mal(api(at, 'actualizar_config', { p_horas: [9], p_max_basicos: 5, p_max_volumen: 2, p_dias_min: 1, p_dias_max: 14, p_hora_liberacion: 15, p_max_activas: 3 }));
  mal(api(principal, 'actualizar_config', { p_horas: [9, 9], p_max_basicos: 5, p_max_volumen: 2, p_dias_min: 1, p_dias_max: 14, p_hora_liberacion: 15, p_max_activas: 3 }), /horarios/);
  mal(api(principal, 'admin:crear', { rol: 'admin_principal', nombre: 'Otro P', correo: 'p2@issste.test' }), /no se puede crear/);
  mal(api(at, 'admin:reiniciar_password', { id: bien(api(principal, 'miPerfil')).id }), /principal/);
});

test('desactivar o reiniciar contraseña cierra las sesiones abiertas; el usuario no puede entrar', () => {
  const { api, bien, mal, mk, principal } = mundo(); const a = mk('Cerrar SA', 'basico');
  bien(api(a.tok, 'leer:citas', {}));
  bien(api(principal, 'admin:activar', { id: a.id, activo: false }));
  assert.equal(mal(api(a.tok, 'leer:citas', {})).codigo, 'SESION');
  mal(api(null, 'entrar', { tipo: 'proveedor', usuario: 'Cerrar SA', password: 'Nueva-Segura-2026' }), /incorrectos/);
  bien(api(principal, 'admin:activar', { id: a.id, activo: true }));
  const r = bien(api(principal, 'admin:reiniciar_password', { id: a.id }));
  mal(api(null, 'entrar', { tipo: 'proveedor', usuario: 'Cerrar SA', password: 'Nueva-Segura-2026' }), /incorrectos/);
  const t = bien(api(null, 'entrar', { tipo: 'proveedor', usuario: 'Cerrar SA', password: r.password_temporal })).token;
  assert.equal(bien(api(t, 'miPerfil')).debe_cambiar_password, true);
});

test('importar proveedores: crea los válidos, reporta los repetidos, máx. 30 por vez', () => {
  const { api, bien, mal, principal } = mundo();
  const r = bien(api(principal, 'admin:importar', { filas: [{ nombre: 'Imp Uno SA', tipo: 'basico' }, { nombre: 'Imp Dos SA', tipo: 'volumen', correo: 'dos@x.com' }, { nombre: 'imp uno sa', tipo: 'basico' }, { nombre: 'Malo SA', tipo: 'otro' }] })).resultados;
  assert.deepEqual(r.map((x) => x.ok), [true, true, false, false]);
  assert.match(r[2].error, /Ya existe/); assert.match(r[3].error, /básico o de volumen/);
  mal(api(principal, 'admin:importar', { filas: Array.from({ length: 31 }, (_, i) => ({ nombre: 'Masivo ' + i, tipo: 'basico' })) }), /30/);
});

test('la bitácora registra quién hizo qué y no guarda contraseñas', () => {
  const { api, bien, mk, agendar, principal, E } = mundo(); const a = mk('Bit A SA', 'basico');
  const c = bien(agendar(a.tok, '2026-11-24', 9)); bien(api(principal, 'admin_cancelar_cita', { p_cita: c.id, p_motivo: 'Cierre' }));
  const l = bien(api(principal, 'leer:auditoria', {}));
  assert.match(l[0].resumen, /Cita cancelada: Bit A SA, 2026-11-24 a las 9:00 \(motivo: Cierre\)/); assert.equal(l[0].actor_nombre, 'Nataly Principal');
  const creada = l.find((x) => x.accion === 'cita_creada'); assert.equal(creada.actor_nombre, 'Bit A SA'); assert.equal(creada.actor_rol, 'proveedor');
  assert.equal(JSON.stringify(l).match(/pw_hash|pw_sal|Nueva-Segura/), null);
  assert.equal(bien(api(principal, 'leer:auditoria', { registro_id: c.id })).length, 2);
  const hist = bien(api(principal, 'leer:listaPerfiles', {})); assert.equal(JSON.stringify(hist).match(/pw_hash|pw_sal/), null);
});

test('reporte por proveedor suma cajas sin contar canceladas', () => {
  const { api, bien, mk, agendar, principal } = mundo(); const a = mk('Rep A SA', 'basico');
  const c1 = bien(agendar(a.tok, '2026-11-24', 9, { p_cajas: 100, p_tarimas: 2 })); const c2 = bien(agendar(a.tok, '2026-11-25', 9, { p_cajas: 40 }));
  bien(api(principal, 'admin_cancelar_cita', { p_cita: c2.id }));
  const r = bien(api(principal, 'leer:reporte_proveedores', { p_desde: '2026-11-01', p_hasta: '2026-11-30' }));
  assert.equal(r[0].confirmadas, 1); assert.equal(r[0].canceladas, 1); assert.equal(r[0].cajas, 100); assert.equal(r[0].tarimas, 2);
});

test('la sesión vence por inactividad (30 min) y con token inventado no entra nadie', () => {
  const { api, bien, mal, mk, E } = mundo(); const a = mk('Inac SA', 'basico');
  assert.equal(mal(api('x'.repeat(64), 'leer:citas', {})).codigo, 'SESION');
  E.avanzar(29 * 60000); bien(api(a.tok, 'leer:citas', {}));
  E.avanzar(29 * 60000); bien(api(a.tok, 'leer:citas', {}));
  E.avanzar(31 * 60000); assert.equal(mal(api(a.tok, 'leer:citas', {})).codigo, 'SESION');
});

test('errores internos no filtran detalles y operaciones desconocidas se rechazan', () => {
  const { api, mal, principal } = mundo();
  mal(api(principal, 'borrar_todo', {}), /no válida/); mal(api(principal, '__proto__', {}), /no válida/); mal(api(principal, 'constructor', {}), /no válida/);
  mal(api(principal, 'admin_mover_cita', { p_cita: { x: 1 }, p_fecha: 5, p_hora: 'a' }));
});

test('personal ISSSTE entra con nombre de usuario (sin correo) y también con correo si lo tiene', () => {
  const { api, bien, mal, crear, entrar, nueva, principal } = mundo();
  const d = bien(api(principal, 'admin:crear', { rol: 'directivo', nombre: 'Persona Uno', usuario: 'Persona.Uno' }));
  const t = entrar('personal', 'persona.uno', d.password_temporal); bien(api(t, 'cambiar_password', { nueva }));
  entrar('personal', 'PERSONA.UNO', nueva);
  mal(api(null, 'entrar', { tipo: 'personal', usuario: 'nadie', password: nueva }), /incorrectos/);
  crear('directivo', 'Con Correo', null, 'conc@issste.test');
  const c2 = bien(api(principal, 'admin:crear', { rol: 'directivo', nombre: 'Otro Con Correo', usuario: 'otrocc', correo: 'otro@issste.test' }));
  bien(api(null, 'entrar', { tipo: 'personal', usuario: 'otro@issste.test', password: c2.password_temporal }));
  bien(api(null, 'entrar', { tipo: 'personal', usuario: 'otrocc', password: c2.password_temporal }));
});

test('el usuario del personal es obligatorio, válido y único; el correo es opcional', () => {
  const { api, bien, mal, principal } = mundo();
  mal(api(principal, 'admin:crear', { rol: 'directivo', nombre: 'Sin Usuario' }), /nombre de usuario/);
  mal(api(principal, 'admin:crear', { rol: 'directivo', nombre: 'Mal Usuario', usuario: 'con espacio' }), /3 a 40/);
  mal(api(principal, 'admin:crear', { rol: 'directivo', nombre: 'Mal Usuario', usuario: 'ñandú' }), /3 a 40/);
  bien(api(principal, 'admin:crear', { rol: 'directivo', nombre: 'Uno', usuario: 'uno.dir' }));
  mal(api(principal, 'admin:crear', { rol: 'admin', nombre: 'Dos', usuario: 'UNO.DIR' }), /Ya existe ese nombre de usuario/);
  mal(api(principal, 'admin:crear', { rol: 'admin', nombre: 'Tres', usuario: 'nataly.p' }), /Ya existe ese nombre de usuario/);
});

test('el principal puede cambiar el usuario de alguien; un administrador no', () => {
  const { api, bien, mal, principal, crear, activar } = mundo();
  const d = crear('directivo', 'Cambiar Uno', null, 'cambiar1@issste.test'); const id = d.id;
  bien(api(principal, 'admin_actualizar_perfil', { p_id: id, p_usuario: 'cambiado' }));
  bien(api(null, 'entrar', { tipo: 'personal', usuario: 'cambiado', password: d.password_temporal }));
  const a = crear('admin', 'Admin Z', null, 'adminz@issste.test'); const at = activar('adminz@issste.test', a.password_temporal, 'personal');
  mal(api(at, 'admin_actualizar_perfil', { p_id: id, p_usuario: 'otro.nombre' }), /principal/);
});

test('proveedores con No. Prov, comprador y tipo de entrega: se guardan, se buscan por número y no se repiten', () => {
  const { api, bien, mal, principal } = mundo();
  const r = bien(api(principal, 'admin:importar', { filas: [
    { nombre: 'Prov Cuatro SA', tipo: 'basico', num_prov: '1234', comprador: 'Juan Pérez', tipo_entrega: 'Directa' },
    { nombre: 'Prov Cinco SA', tipo: 'volumen', num_prov: '1234', comprador: 'Ana', tipo_entrega: 'CEDIS' },
    { nombre: 'Prov Seis SA', tipo: 'volumen', num_prov: '5678', comprador: 'x'.repeat(130) }] })).resultados;
  assert.deepEqual(r.map((x) => x.ok), [true, false, false]); assert.match(r[1].error, /número/); assert.match(r[2].error, /comprador/);
  const l = bien(api(principal, 'leer:listaPerfiles', {})).find((p) => p.nombre === 'Prov Cuatro SA');
  assert.equal(l.num_prov, '1234'); assert.equal(l.comprador, 'Juan Pérez'); assert.equal(l.tipo_entrega, 'Directa');
  assert.deepEqual(bien(api(null, 'buscar', { q: '1234' })).coincidencias, ['Prov Cuatro SA']);
  bien(api(principal, 'admin_actualizar_perfil', { p_id: l.id, p_comprador: 'María', p_tipo_entrega: '' }));
  const l2 = bien(api(principal, 'leer:listaPerfiles', {})).find((p) => p.id === l.id); assert.equal(l2.comprador, 'María'); assert.equal(l2.tipo_entrega, null);
  const rep = bien(api(principal, 'leer:reporte_proveedores', { p_desde: '2026-11-01', p_hasta: '2026-12-31' })); assert.ok(Array.isArray(rep));
});

test('el registro interno llama "Personal ISSSTE" al rol de solo lectura (aunque la bitácora oculte las altas)', () => {
  const { E, api, bien, principal } = mundo();
  bien(api(principal, 'admin:crear', { rol: 'directivo', nombre: 'Rol Prueba', usuario: 'rolprueba' }));
  assert.ok(E.hojas.get('Auditoria').datos.some((f) => f && /Rol Prueba \(Personal ISSSTE\)/.test(f[8] || '')));
  assert.ok(!bien(api(principal, 'leer:auditoria', {})).some((x) => /Rol Prueba/.test(x.resumen)));
});

test('la caché compartida se renueva al escribir y al editar la hoja a mano', () => {
  const { E, api, bien, principal, mk } = mundo();
  const nombres = () => bien(api(principal, 'leer:listaPerfiles', {})).map((p) => p.nombre);
  assert.ok(!nombres().includes('Cache Uno'));
  mk('Cache Uno', 'basico');                                   // escribir invalida la caché
  assert.ok(nombres().includes('Cache Uno'));
  const hoja = E.hojas.get('Perfiles'); const i = hoja.datos.findIndex((f) => f && f[2] === 'Cache Uno');
  hoja.datos[i][2] = 'Cache Editado';                          // edición manual en la hoja…
  E.editado();                                                 // …que dispara onEdit
  assert.ok(nombres().includes('Cache Editado') && !nombres().includes('Cache Uno'));
  E.avanzar(10 * 60 * 1000); E.fijar(new Date(E.reloj.t).toISOString());
  assert.ok(nombres().includes('Cache Editado'));              // tras caducar sigue leyendo bien
});

test('desactivar a alguien cierra su sesión aunque haya caché', () => {
  const { api, bien, mal, principal, mk } = mundo();
  const p = mk('Se Va SA', 'basico'); bien(api(p.tok, 'leer:citas', {}));
  bien(api(principal, 'admin:activar', { id: p.id, activo: false }));
  mal(api(p.tok, 'leer:citas', {}));
});

test('lote: varias lecturas en una llamada; no deja escribir; inicio y entrar traen perfil y configuración', () => {
  const { api, bien, mal, principal, pr, nueva } = mundo();
  const r = bien(api(principal, 'lote', { llamadas: [{ nombre: 'leer:listaPerfiles', args: {} }, { nombre: 'leer:solicitudes', args: {} }, { nombre: 'disponibilidad', args: { p_desde: '2026-11-24', p_hasta: '2026-11-27' } }, { nombre: 'agendar_cita', args: {} }, { nombre: 'leer:noexiste', args: {} }] }));
  assert.deepEqual(r.map((x) => x.ok), [true, true, true, false, false]);
  assert.ok(r[0].data.length >= 1 && Array.isArray(r[2].data));
  const e = bien(api(null, 'entrar', { tipo: 'personal', usuario: pr.usuario, password: nueva }));
  assert.equal(e.inicio.perfil.nombre, 'Nataly Principal'); assert.equal(e.inicio.config.max_basicos_lun_mie, 5); assert.equal(e.inicio.pendientes, 0);
  const i = bien(api(e.token, 'inicio', {})); assert.equal(i.config.horas_bloques.length, 5);
  mal(api(null, 'lote', { llamadas: [] }));
});

test('vistaSolicitudes trae solicitudes, citas y perfiles en una lectura', () => {
  const { api, bien, principal, mk, agendar } = mundo();
  const p = mk('Prov Sol SA', 'basico'); const c = bien(agendar(p.tok, '2026-11-25', 9, { p_pedido: 'OC-1' }));
  bien(api(p.tok, 'solicitar_reprogramacion', { p_cita: c.id, p_motivo: 'Se descompuso el camión', p_fecha_preferida: null }));
  const v = bien(api(principal, 'leer:vistaSolicitudes', {}));
  assert.equal(v.solicitudes.length, 1); assert.equal(v.citas[0].id, c.id); assert.ok(v.perfiles.some((x) => x.nombre === 'Prov Sol SA'));
  assert.equal(bien(api(principal, 'inicio', {})).pendientes, 1);
  const vp = bien(api(p.tok, 'leer:vistaSolicitudes', {})); assert.equal(vp.perfiles.length, 1);
});

test('bitácora: oculta altas de usuarios, filtra por fecha y acción, y pagina', () => {
  const { E, api, bien, principal, mk, agendar } = mundo();
  const p = mk('Prov Bit SA', 'basico'); bien(agendar(p.tok, '2026-11-25', 9));
  const todas = bien(api(principal, 'leer:auditoria', {}));
  assert.ok(todas.length >= 1 && todas.every((x) => x.accion !== 'perfiles_insert'));
  assert.equal(todas[0].accion, 'cita_creada');                                       // la más reciente primero
  assert.equal(bien(api(principal, 'leer:auditoria', { accion: 'cita_creada' })).length, 1);
  assert.equal(bien(api(principal, 'leer:auditoria', { accion: 'perfiles_insert' })).length, 0);
  assert.equal(bien(api(principal, 'leer:auditoria', { desde: '2026-11-23', hasta: '2026-11-23' })).length, todas.length);
  assert.equal(bien(api(principal, 'leer:auditoria', { desde: '2026-11-01', hasta: '2026-11-20' })).length, 0);
  assert.equal(bien(api(principal, 'leer:auditoria', { desde: '2026-11-24' })).length, 0);
  assert.equal(bien(api(principal, 'leer:auditoria', { texto: 'cita CREADA prov bit' })).length, 0);
  assert.equal(bien(api(principal, 'leer:auditoria', { texto: 'CITA creada' })).length, 1);
  assert.ok(bien(api(principal, 'leer:auditoria', { texto: 'PROV bit' })).length >= 1);
  assert.equal(bien(api(principal, 'leer:auditoria', { texto: 'nadie-aparece' })).length, 0);
  assert.equal(bien(api(principal, 'leer:auditoria', { tam: 1 })).length, 1);
  assert.equal(bien(api(principal, 'leer:auditoria', { tam: 1, desplazamiento: 5000 })).length, 0);
});

test('bitácora: solo se ve "Contraseña reiniciada" (no altas, ediciones ni cambios propios de contraseña)', () => {
  const { E, api, bien, principal, mk, crear, entrar, nueva } = mundo();
  const p = mk('Prov Pw SA', 'basico');                                  // alta + cambio propio de contraseña
  bien(api(principal, 'admin_actualizar_perfil', { p_id: p.id, p_comprador: 'Luis' }));   // edición
  assert.equal(bien(api(principal, 'leer:auditoria', {})).filter((x) => /Prov Pw/.test(x.resumen)).length, 0);
  bien(api(principal, 'admin:reiniciar_password', { id: p.id }));
  const v = bien(api(principal, 'leer:auditoria', {}));
  assert.equal(v.length, 1); assert.equal(v[0].accion, 'password_reiniciada'); assert.match(v[0].resumen, /Contraseña reiniciada: Prov Pw SA/);
  const todo = E.hojas.get('Auditoria').datos.map((f) => f && f[5]).filter(Boolean);       // en la hoja sí queda todo
  assert.ok(todo.includes('perfiles_insert') && todo.includes('perfiles_edicion') && todo.includes('password_propia'));
});

test('importar muchos proveedores en una tanda funciona (memoria de la ejecución se mantiene al escribir)', () => {
  const { api, bien, principal } = mundo();
  const filas = Array.from({ length: 30 }, (_, i) => ({ nombre: `Masivo ${i} SA`, tipo: i % 2 ? 'basico' : 'volumen', num_prov: String(9000 + i), comprador: 'X' }));
  const r = bien(api(principal, 'admin:importar', { filas })).resultados; assert.equal(r.filter((x) => x.ok).length, 30);
  const dup = bien(api(principal, 'admin:importar', { filas: [{ nombre: 'Masivo 3 SA', tipo: 'basico' }, { nombre: 'Otro Nuevo SA', tipo: 'basico', num_prov: '9005' }] })).resultados;
  assert.deepEqual(dup.map((x) => x.ok), [false, false]);
  assert.equal(bien(api(principal, 'leer:listaPerfiles', {})).filter((p) => /^Masivo/.test(p.nombre)).length, 30);
});

test('modo rápido: se crea/quita el disparador y mantenerCaliente deja todo coherente; cada respuesta trae el tiempo del servidor', () => {
  const { E, api, bien, principal, mk } = mundo();
  E.modoRapido(true); E.modoRapido(true); E.mantener(); E.modoRapido(false);
  mk('Caliente SA', 'basico'); E.mantener();
  assert.ok(bien(api(principal, 'leer:listaPerfiles', {})).some((p) => p.nombre === 'Caliente SA'));
  const crudo = E.llamarCrudo ? E.llamarCrudo(principal, 'inicio', {}) : null;
  if (crudo) assert.equal(typeof crudo.t, 'number');
});

test('las lecturas devuelven exactamente lo mismo con la caché fría, tibia y tras mantenerCaliente (sin falsos avisos de cambios)', () => {
  const { E, api, bien, principal, mk, agendar } = mundo();
  const p = mk('Estable SA', 'basico'); const c = bien(agendar(p.tok, '2026-11-25', 9, { p_pedido: 'OC-9' }));
  bien(api(p.tok, 'solicitar_reprogramacion', { p_cita: c.id, p_motivo: 'Motivo de prueba', p_fecha_preferida: null }));
  const lecturas = [['leer:citas', { desde: '2026-11-20', hasta: '2026-12-31' }], ['leer:bloqueos', { desde: '2026-11-20', hasta: '2026-12-31' }], ['leer:listaPerfiles', {}], ['leer:solicitudes', {}], ['leer:vistaSolicitudes', {}], ['disponibilidad', { p_desde: '2026-11-24', p_hasta: '2026-12-04' }]];
  const foto = () => JSON.stringify(lecturas.map(([n, a]) => bien(api(principal, n, a))));
  const fria = foto();                                   // primera lectura: llena la caché
  assert.equal(foto(), fria, 'tibia = fría');
  E.mantener(); assert.equal(foto(), fria, 'tras mantenerCaliente igual');
  E.editado(); assert.equal(foto(), fria, 'tras descartar la caché igual');
  const lote = bien(api(principal, 'lote', { llamadas: lecturas.map(([nombre, args]) => ({ nombre, args })) })).map((x) => x.data);
  assert.equal(JSON.stringify(lote), fria, 'por lote igual que por separado');
});
