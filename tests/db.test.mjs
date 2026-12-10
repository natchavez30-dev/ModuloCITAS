// Pruebas de la base de datos contra un Postgres local (con stubs mínimos de Supabase).
// Uso: PGHOST=/tmp/pgtest PGPORT=54329 PGUSER=postgres PGDATABASE=citas node db.test.mjs
import pg from 'pg';
import { randomUUID } from 'node:crypto';

const pool = new pg.Pool({ max: 12 });
let pasadas = 0, falladas = 0;
const fallos = [];

async function test(nombre, fn) {
  try { await fn(); pasadas++; console.log('  ✓', nombre); }
  catch (e) { falladas++; fallos.push(nombre); console.log('  ✗', nombre, '\n     ', e.message); }
}
function igual(a, b, msg = '') { if (a !== b) throw new Error(`${msg} esperado=${JSON.stringify(b)} real=${JSON.stringify(a)}`); }
function ok(c, msg = 'condición falsa') { if (!c) throw new Error(msg); }

// Ejecuta como un usuario de Supabase (rol "authenticated" + uid), en su propia transacción.
async function como(uid, fn, { commit = true } = {}) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role authenticated');
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [uid ?? '']);
    const r = await fn((sql, p) => c.query(sql, p));
    await c.query(commit ? 'commit' : 'rollback');
    return r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; }
  finally { c.release(); }
}
async function falla(promesa, patron) {
  try { await promesa; } catch (e) {
    if (patron && !new RegExp(patron, 'i').test(e.message)) throw new Error(`falló con otro mensaje: "${e.message}" (esperaba /${patron}/)`);
    return e;
  }
  throw new Error('debía fallar y no falló' + (patron ? ` (/${patron}/)` : ''));
}
const sup = (sql, p) => pool.query(sql, p); // superusuario (equivale a service_role/dueño)

// ---------- Datos de prueba ----------
const ids = {};
async function nuevoUsuario(clave, rol, tipo = null, extra = {}) {
  const id = randomUUID();
  ids[clave] = id;
  await sup('insert into auth.users (id, email) values ($1, $2)', [id, clave + '@x.test']);
  await sup(`insert into public.perfiles (id, rol, nombre, tipo, debe_cambiar_password, activo, correo_contacto, usuario)
             values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, rol, 'Usuario ' + clave, tipo, extra.debe ?? false, extra.activo ?? true, tipo ? null : clave + '@issste.test', tipo ? null : clave]);
}
async function limpiar() {
  await sup('truncate public.citas_solicitudes, public.citas, public.bloqueos, public.bloqueos_horas, public.cupos_dia, public.auditoria restart identity cascade');
  await sup("delete from public.feriados where nombre = 'Prueba'; update public.feriados set abierto = false, abierto_por = null, abierto_en = null");
}
async function fechas() {
  const { rows: [r] } = await sup(`select (now() at time zone 'America/Mexico_City')::date as hoy`);
  const hoy = new Date(r.hoy.getFullYear(), r.hoy.getMonth(), r.hoy.getDate());
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const sig = (dow, minDias) => { // primer día de la semana (1=lun..7=dom) a >= minDias de hoy
    const d = new Date(hoy); d.setDate(d.getDate() + minDias);
    while (((d.getDay() + 6) % 7) + 1 !== dow) d.setDate(d.getDate() + 1);
    return d;
  };
  return { hoy, fmt, sig };
}

const SQL_AGENDAR = 'select * from public.agendar_cita($1::date, $2::smallint)';

console.log('\nPreparando datos...');
await sup(`do $$ begin
  perform 1; end $$`);
await nuevoUsuario('principal', 'admin_principal');
await nuevoUsuario('admin2', 'admin');
await nuevoUsuario('directivo', 'directivo');
for (let i = 1; i <= 8; i++) await nuevoUsuario('b' + i, 'proveedor', 'basico');
for (let i = 1; i <= 6; i++) await nuevoUsuario('v' + i, 'proveedor', 'volumen');
await nuevoUsuario('nuevo', 'proveedor', 'basico', { debe: true });
await nuevoUsuario('inactivo', 'proveedor', 'basico', { activo: false });
const F = await fechas();
const lun = F.sig(1, 2), mar = F.sig(2, 2), mie = F.sig(3, 2), jue = F.sig(4, 2), vie = F.sig(5, 2);
const L = (d) => F.fmt(d);
console.log('  fechas de prueba: lun', L(lun), 'mar', L(mar), 'jue', L(jue), 'vie', L(vie));

// =====================================================================
console.log('\n[1] Reglas de agenda (lunes a miércoles, básicos)');
await limpiar();
await test('un básico agenda lunes 9:00 y queda confirmada', async () => {
  const r = await como(ids.b1, (q) => q(SQL_AGENDAR, [L(lun), 9]));
  igual(r.rows[0].estado, 'confirmada'); igual(r.rows[0].proveedor_id, ids.b1);
});
await test('otro proveedor no puede tomar el mismo horario', () =>
  falla(como(ids.b2, (q) => q(SQL_AGENDAR, [L(lun), 9])), 'ocupado'));
await test('el mismo proveedor no puede tener 2 citas el mismo día', () =>
  falla(como(ids.b1, (q) => q(SQL_AGENDAR, [L(lun), 11])), 'Ya tienes una cita'));
await test('un volumen no puede agendar de lunes a miércoles', () =>
  falla(como(ids.v1, (q) => q(SQL_AGENDAR, [L(lun), 11])), 'básicos'));
await test('horario inexistente (10:00) es rechazado', () =>
  falla(como(ids.b2, (q) => q(SQL_AGENDAR, [L(lun), 10])), 'Horario no válido'));
await test('máximo 3 citas activas por proveedor', async () => {
  await como(ids.b3, (q) => q(SQL_AGENDAR, [L(lun), 11]));
  await como(ids.b3, (q) => q(SQL_AGENDAR, [L(mar), 11]));
  await como(ids.b3, (q) => q(SQL_AGENDAR, [L(mie), 11]));
  await falla(como(ids.b3, (q) => q(SQL_AGENDAR, [L(F.sig(1, 9)), 11])), '3 citas activas');
});
await test('día lleno: 5 básicos ocupan los 5 horarios y el siguiente no cabe', async () => {
  await limpiar();
  const horas = [9, 11, 13, 15, 17];
  for (let i = 0; i < 5; i++) await como(ids['b' + (i + 1)], (q) => q(SQL_AGENDAR, [L(mar), horas[i]]));
  await falla(como(ids.b6, (q) => q(SQL_AGENDAR, [L(mar), 9])), 'ocupado');
  const { rows } = await como(ids.b6, (q) => q(`select estado from public.disponibilidad($1::date,$1::date) where estado='libre'`, [L(mar)]));
  igual(rows.length, 0, 'horarios libres');
});

console.log('\n[2] Ventana de anticipación, fines de semana y bloqueos');
await limpiar();
await test('no se puede agendar en el pasado (ayer), y hoy solo en horarios que no han empezado', async () => {
  const hoy = new Date(F.hoy);
  const ayer = new Date(hoy); ayer.setDate(ayer.getDate() - 1);
  await falla(como(ids.b1, (q) => q(SQL_AGENDAR, [L(ayer), 9])), 'fecha pasada');
  // hoy: con la hora de las 9:00 ya pasada (se evalúa a las 14:00 de México) el horario no se acepta
  const r = await sup(`select public.citas_evaluar($1, $2::date, 9::smallint, $3::timestamptz) as m`, [ids.b1, L(hoy), L(hoy) + ' 14:00-06']);
  if (hoy.getDay() !== 0 && hoy.getDay() !== 6) igual(r.rows[0].m, 'Ese horario ya pasó.');
});
await test('más de 14 días de anticipación es rechazado', async () => {
  const lejos = new Date(F.hoy); lejos.setDate(lejos.getDate() + 15);
  while (lejos.getDay() === 0 || lejos.getDay() === 6) lejos.setDate(lejos.getDate() + 1);
  await falla(como(ids.b1, (q) => q(SQL_AGENDAR, [L(lejos), 9])), 'máximo');
});
await test('fin de semana es rechazado', async () => {
  const sab = F.sig(6, 2);
  await falla(como(ids.b1, (q) => q(SQL_AGENDAR, [L(sab), 9])), 'fin de semana');
});
await test('el administrador bloquea un día y el proveedor ya no puede agendar', async () => {
  await como(ids.admin2, (q) => q('select * from public.admin_bloquear_dia($1::date, $2)', [L(mie), 'Inventario general']));
  await falla(como(ids.b1, (q) => q(SQL_AGENDAR, [L(mie), 9])), 'no está disponible');
  const r = await como(ids.b1, (q) => q(`select estado, motivo from public.disponibilidad($1::date,$1::date) where hora=9`, [L(mie)]));
  igual(r.rows[0].estado, 'bloqueado'); igual(r.rows[0].motivo, null, 'el proveedor no debe ver el motivo');
  const a = await como(ids.admin2, (q) => q(`select motivo from public.disponibilidad($1::date,$1::date) where hora=9`, [L(mie)]));
  ok(a.rows[0].motivo.includes('Inventario general'), 'el administrador sí ve el motivo');
});
await test('bloquear un día con citas avisa primero; el administrador decide (forzar respeta las citas)', async () => {
  await como(ids.b2, (q) => q(SQL_AGENDAR, [L(mar), 9]));
  await falla(como(ids.admin2, (q) => q('select * from public.admin_bloquear_dia($1::date, $2)', [L(mar), 'Prueba'])), 'HAY_CITAS\\|1\\|');
  await como(ids.admin2, (q) => q('select * from public.admin_bloquear_dia($1::date, $2, true)', [L(mar), 'Prueba']));
  const { rows } = await sup(`select estado from public.citas where fecha=$1`, [L(mar)]);
  igual(rows[0].estado, 'confirmada', 'la cita existente se respeta');
  await falla(como(ids.b3, (q) => q(SQL_AGENDAR, [L(mar), 11])), 'no está disponible');
  await como(ids.admin2, (q) => q('select public.admin_desbloquear_dia($1::date)', [L(mar)]));
});
await test('desbloquear el día lo vuelve a habilitar', async () => {
  await como(ids.admin2, (q) => q('select public.admin_desbloquear_dia($1::date)', [L(mie)]));
  await como(ids.b1, (q) => q(SQL_AGENDAR, [L(mie), 9]));
});

console.log('\n[3] Jueves y viernes: volumen con 2 bloques seguidos, sin encimarse');
await limpiar();
const horasDe = async (d) => (await sup(`select hora, bloques, estado, ocupa_dia from public.citas where fecha=$1 and estado<>'cancelada' order by hora`, [d])).rows;
await test('un volumen ocupa 2 bloques (4 h): el siguiente bloque queda tomado', async () => {
  await como(ids.v1, (q) => q(SQL_AGENDAR, [L(jue), 9]));
  const r = await como(ids.admin2, (q) => q(`select hora, estado, continuacion, proveedor from public.disponibilidad($1::date,$1::date) order by hora`, [L(jue)]));
  igual(r.rows[0].estado, 'ocupado'); igual(r.rows[0].continuacion, false);
  igual(r.rows[1].estado, 'ocupado'); igual(r.rows[1].continuacion, true, 'las 11:00 son continuación de la cita de las 9:00');
  igual(r.rows[2].estado, 'libre');
});
await test('el segundo volumen no puede encimarse, pero sí entrar después', async () => {
  await falla(como(ids.v2, (q) => q(SQL_AGENDAR, [L(jue), 11])), 'por turno');
  await falla(como(ids.v2, (q) => q(SQL_AGENDAR, [L(jue), 9])), 'ocupado');
  await como(ids.v2, (q) => q(SQL_AGENDAR, [L(jue), 13]));
});
await test('el tercer volumen es rechazado por cupo (máximo 2 proveedores)', () =>
  falla(como(ids.v3, (q) => q(SQL_AGENDAR, [L(jue), 13])), 'ocupado|cupo'));
await test('un volumen solo agenda por turno: ni a las 11:00, ni a las 15:00, ni a las 17:00', async () => {
  await limpiar();
  for (const hh of [11, 15, 17]) await falla(como(ids.v1, (q) => q(SQL_AGENDAR, [L(jue), hh])), 'por turno');
});
await test('siempre cabe un segundo volumen sin importar dónde empiece el primero', async () => {
  for (const h1 of [9, 13]) {
    await limpiar();
    await como(ids.v1, (q) => q(SQL_AGENDAR, [L(vie), h1]));
    const libres = (await como(ids.v2, (q) => q(`select hora from public.disponibilidad($1::date,$1::date) where estado='libre'`, [L(vie)]))).rows;
    ok(libres.length >= 1, `con el primero a las ${h1}:00 debía quedar un lugar para el segundo`);
  }
});
await test('jueves y viernes ya no existe el horario de 17:00: no aparece y no se puede agendar', async () => {
  await limpiar();
  const r = await como(ids.v3, (q) => q(`select count(*)::int n from public.disponibilidad($1::date,$1::date) where hora=17`, [L(jue)]));
  igual(r.rows[0].n, 0);
  const r2 = await como(ids.v3, (q) => q(`select count(*)::int n from public.disponibilidad($1::date,$1::date) where hora=17`, [L(mar)]));
  igual(r2.rows[0].n, 1); // lunes a miércoles sí
  await falla(como(ids.b1, (q) => q(SQL_AGENDAR, [L(jue), 17])), 'No hay horario de 17:00');
  await falla(como(ids.admin2, (q) => q(`select * from public.admin_crear_cita($1::uuid, $2::date, 17::smallint)`, [ids.b1, L(vie)])), 'No hay horario de 17:00');
});

console.log('\n[3b] Básicos en días de volumen: solicitud con confirmación del administrador');
await limpiar();
let citaPend;
await test('un básico que pide jueves queda PENDIENTE y aparta el horario', async () => {
  const r = await como(ids.b1, (q) => q(SQL_AGENDAR, [L(jue), 9]));
  citaPend = r.rows[0];
  igual(citaPend.estado, 'pendiente');
  await falla(como(ids.v1, (q) => q(SQL_AGENDAR, [L(jue), 9])), 'ocupado');
});
await test('un básico solo puede tener UNA solicitud pendiente a la vez', () =>
  falla(como(ids.b1, (q) => q(SQL_AGENDAR, [L(vie), 9])), 'solicitud pendiente'));
await test('un básico en lunes-miércoles sigue confirmándose al instante', async () => {
  const r = await como(ids.b1, (q) => q(SQL_AGENDAR, [L(lun), 13]));
  igual(r.rows[0].estado, 'confirmada');
});
await test('el proveedor no puede confirmar ni rechazar; el directivo tampoco', async () => {
  await falla(como(ids.b1, (q) => q('select * from public.admin_resolver_cita($1::uuid, true)', [citaPend.id])), 'No autorizado');
  await falla(como(ids.directivo, (q) => q('select * from public.admin_resolver_cita($1::uuid, true)', [citaPend.id])), 'No autorizado');
});
await test('confirmar un turno de la mañana (9:00) pide confirmación: le quita un lugar a los de volumen', async () => {
  await limpiar();
  const p9 = await como(ids.b2, (q) => q(SQL_AGENDAR, [L(jue), 9]));
  await falla(como(ids.admin2, (q) => q('select * from public.admin_resolver_cita($1::uuid, true)', [p9.rows[0].id])), '^AVISO\\|');
});
await test('confirmar un bloque que impide que quepan 2 volumen (11:00) pide confirmación; se puede forzar', async () => {
  await limpiar();
  const r = await como(ids.b2, (q) => q(SQL_AGENDAR, [L(jue), 11]));
  const id = r.rows[0].id;
  await falla(como(ids.admin2, (q) => q('select * from public.admin_resolver_cita($1::uuid, true)', [id])), '^AVISO\\|');
  const r2 = await como(ids.admin2, (q) => q('select * from public.admin_resolver_cita($1::uuid, true, null, true)', [id]));
  igual(r2.rows[0].estado, 'confirmada');
});
await test('rechazar libera el horario, guarda el motivo y el proveedor puede pedir otro día', async () => {
  await limpiar();
  const r = await como(ids.b3, (q) => q(SQL_AGENDAR, [L(jue), 13]));
  const rr = await como(ids.admin2, (q) => q('select * from public.admin_resolver_cita($1::uuid, false, $2)', [r.rows[0].id, 'Llega un proveedor grande']));
  igual(rr.rows[0].estado, 'cancelada'); igual(rr.rows[0].rechazada, true); igual(rr.rows[0].motivo_cancelacion, 'Llega un proveedor grande');
  await como(ids.v1, (q) => q(SQL_AGENDAR, [L(jue), 13]));
  await como(ids.b3, (q) => q(SQL_AGENDAR, [L(vie), 9]));
});
await test('no se puede resolver dos veces la misma solicitud', async () => {
  await limpiar();
  const r = await como(ids.b4, (q) => q(SQL_AGENDAR, [L(jue), 9]));
  await como(ids.admin2, (q) => q('select * from public.admin_resolver_cita($1::uuid, true, null, true)', [r.rows[0].id]));
  await falla(como(ids.admin2, (q) => q('select * from public.admin_resolver_cita($1::uuid, false)', [r.rows[0].id])), 'ya fue resuelta');
});
await test('el proveedor puede retirar su solicitud; no la de otro ni una confirmada', async () => {
  await limpiar();
  const r = await como(ids.b5, (q) => q(SQL_AGENDAR, [L(jue), 9]));
  await falla(como(ids.b6, (q) => q('select * from public.cancelar_solicitud_propia($1::uuid)', [r.rows[0].id])), 'No hay una solicitud');
  const x = await como(ids.b5, (q) => q('select * from public.cancelar_solicitud_propia($1::uuid)', [r.rows[0].id]));
  igual(x.rows[0].estado, 'cancelada'); igual(x.rows[0].rechazada, false);
  await como(ids.b5, (q) => q(SQL_AGENDAR, [L(jue), 9])); // ya puede pedir otra
});
await test('una solicitud pendiente no cuenta como cita confirmada en el reporte de cajas', async () => {
  await limpiar();
  await como(ids.b6, (q) => q('select * from public.agendar_cita($1::date, 9::smallint, null, 100)', [L(jue)]));
  const r = await como(ids.admin2, (q) => q('select * from public.reporte_proveedores($1::date, $2::date)', [L(jue), L(jue)]));
  igual(Number(r.rows[0].cajas), 0); igual(Number(r.rows[0].confirmadas), 0);
});

console.log('\n[3c] Citas que ocupan todo el día, cupos especiales, feriados y bloqueo de horarios');
await limpiar();
await test('"ocupa todo el día": el segundo proveedor ya no puede entrar', async () => {
  const r = await como(ids.v1, (q) => q(SQL_AGENDAR, [L(jue), 9]));
  await como(ids.admin2, (q) => q('select * from public.admin_marcar_ocupa_dia($1::uuid, true)', [r.rows[0].id]));
  await falla(como(ids.v2, (q) => q(SQL_AGENDAR, [L(jue), 13])), 'ocupado');
  const d = await como(ids.admin2, (q) => q(`select count(*)::int n from public.disponibilidad($1::date,$1::date) where estado='ocupado'`, [L(jue)]));
  igual(d.rows[0].n, 5, 'los 5 bloques aparecen ocupados');
  await como(ids.admin2, (q) => q('select * from public.admin_marcar_ocupa_dia($1::uuid, false)', [r.rows[0].id]));
  await como(ids.v2, (q) => q(SQL_AGENDAR, [L(jue), 13]));
});
await test('no se puede marcar "ocupa todo el día" si ya hay otra cita ese día', async () => {
  const { rows } = await sup(`select id from public.citas where fecha=$1 and hora=9`, [L(jue)]);
  await falla(como(ids.admin2, (q) => q('select * from public.admin_marcar_ocupa_dia($1::uuid, true)', [rows[0].id])), 'otras citas');
});
await test('cupo especial del día (solo 1 proveedor de volumen) y aviso si ya hay más', async () => {
  await limpiar();
  await como(ids.admin2, (q) => q('select * from public.admin_fijar_cupo_dia($1::date, 1::smallint, $2)', [L(vie), 'Solo cabe uno']));
  await como(ids.v1, (q) => q(SQL_AGENDAR, [L(vie), 9]));
  await falla(como(ids.v2, (q) => q(SQL_AGENDAR, [L(vie), 13])), 'cupo de volumen');
  await como(ids.admin2, (q) => q('select public.admin_quitar_cupo_dia($1::date)', [L(vie)]));
  await como(ids.v2, (q) => q(SQL_AGENDAR, [L(vie), 13]));
  await falla(como(ids.admin2, (q) => q('select * from public.admin_fijar_cupo_dia($1::date, 1::smallint, $2)', [L(vie), 'Ya hay dos'])), 'HAY_CITAS');
});
await test('feriados: cerrados por defecto, se pueden abrir y volver a cerrar; el proveedor solo ve "no disponible"', async () => {
  await limpiar();
  await sup(`insert into public.feriados (fecha, nombre) values ($1, 'Prueba')`, [L(lun)]);
  await falla(como(ids.b1, (q) => q(SQL_AGENDAR, [L(lun), 9])), 'no está disponible');
  const v = await como(ids.b1, (q) => q(`select estado, motivo from public.disponibilidad($1::date,$1::date) where hora=9`, [L(lun)]));
  igual(v.rows[0].estado, 'bloqueado'); igual(v.rows[0].motivo, null);
  const a = await como(ids.admin2, (q) => q(`select motivo from public.disponibilidad($1::date,$1::date) where hora=9`, [L(lun)]));
  ok(a.rows[0].motivo.includes('Feriado'), 'el administrador ve que es feriado');
  await como(ids.admin2, (q) => q('select * from public.admin_abrir_feriado($1::date)', [L(lun)]));
  await como(ids.b1, (q) => q(SQL_AGENDAR, [L(lun), 9]));
  await falla(como(ids.admin2, (q) => q('select * from public.admin_cerrar_feriado($1::date)', [L(lun)])), 'HAY_CITAS');
  await como(ids.admin2, (q) => q('select * from public.admin_cerrar_feriado($1::date, true)', [L(lun)]));
  await falla(como(ids.b2, (q) => q(SQL_AGENDAR, [L(lun), 11])), 'no está disponible');
});
await test('los feriados de 2026-2027 vienen cargados y cerrados', async () => {
  const { rows } = await sup(`select count(*)::int n, count(*) filter (where abierto)::int ab from public.feriados where nombre <> 'Prueba'`);
  ok(rows[0].n >= 18, 'faltan feriados'); igual(rows[0].ab, 0);
});
await test('bloquear horarios sueltos: el básico no puede ahí; el volumen tampoco si le estorban; con citas avisa', async () => {
  await limpiar();
  await como(ids.admin2, (q) => q('select * from public.admin_bloquear_horas($1::date, $2::smallint[], $3)', [L(jue), [11], 'Mantenimiento']));
  await falla(como(ids.b1, (q) => q(SQL_AGENDAR, [L(jue), 11])), 'no está disponible');
  await falla(como(ids.v1, (q) => q(SQL_AGENDAR, [L(jue), 9])), 'no está disponible'); // 9-13 pasa por el bloque de las 11
  await como(ids.v1, (q) => q(SQL_AGENDAR, [L(jue), 13]));
  await falla(como(ids.admin2, (q) => q('select * from public.admin_bloquear_horas($1::date, $2::smallint[], $3)', [L(jue), [13], 'Otro'])), 'HAY_CITAS');
  await como(ids.admin2, (q) => q('select public.admin_desbloquear_horas($1::date, $2::smallint[])', [L(jue), [11]]));
  await como(ids.v2, (q) => q(SQL_AGENDAR, [L(jue), 9]));
});
await test('privacidad: el proveedor no puede leer bloqueos, feriados ni cupos; el personal sí', async () => {
  await sup(`insert into public.bloqueos (fecha, motivo) values ($1, 'Secreto')`, [L(mie)]);
  for (const t of ['bloqueos', 'feriados', 'bloqueos_horas', 'cupos_dia']) {
    const r = await como(ids.b1, (q) => q(`select count(*)::int n from public.${t}`));
    igual(r.rows[0].n, 0, `el proveedor no debe ver ${t}`);
  }
  const d = await como(ids.directivo, (q) => q(`select count(*)::int n from public.bloqueos`));
  igual(d.rows[0].n, 1);
  await sup('delete from public.bloqueos');
});
await test('el proveedor y el directivo no pueden bloquear, abrir feriados ni fijar cupos', async () => {
  for (const uid of [ids.b1, ids.directivo]) {
    await falla(como(uid, (q) => q('select * from public.admin_bloquear_horas($1::date, $2::smallint[], $3)', [L(jue), [9], 'x y z'])), 'No autorizado');
    await falla(como(uid, (q) => q('select * from public.admin_fijar_cupo_dia($1::date, 1::smallint, $2)', [L(jue), 'x y z'])), 'No autorizado');
    await falla(como(uid, (q) => q('select * from public.admin_abrir_feriado($1::date)', [L(jue)])), 'No autorizado');
    await falla(como(uid, (q) => q('select * from public.admin_marcar_ocupa_dia(gen_random_uuid(), true)')), 'No autorizado');
  }
});
await test('la bitácora registra solicitudes, aprobaciones, rechazos y bloqueos', async () => {
  await limpiar();
  const r = await como(ids.b1, (q) => q(SQL_AGENDAR, [L(jue), 9]));
  await como(ids.admin2, (q) => q('select * from public.admin_resolver_cita($1::uuid, false, $2)', [r.rows[0].id, 'No hay lugar']));
  await como(ids.admin2, (q) => q('select * from public.admin_bloquear_horas($1::date, $2::smallint[], $3)', [L(vie), [9], 'Mantenimiento']));
  const { rows } = await sup(`select accion from public.auditoria order by id`);
  const acc = rows.map((x) => x.accion);
  for (const esperada of ['cita_solicitada', 'cita_rechazada', 'horas_bloqueadas']) ok(acc.includes(esperada), `falta ${esperada}: ${acc.join()}`);
});

console.log('\n[4] Permisos por rol');
await limpiar();
await sup(`insert into public.citas (proveedor_id, fecha, hora) values ($1, $2, 9)`, [ids.b1, L(lun)]);
const { rows: [cita1] } = await sup(`select id from public.citas limit 1`);
await test('un proveedor NO puede mover, cancelar ni marcar no entregó', async () => {
  await falla(como(ids.b1, (q) => q('select * from public.admin_mover_cita($1,$2::date,11::smallint)', [cita1.id, L(lun)])), 'No autorizado');
  await falla(como(ids.b1, (q) => q('select * from public.admin_cancelar_cita($1, $2)', [cita1.id, 'x'])), 'No autorizado');
  await falla(como(ids.b1, (q) => q('select * from public.admin_marcar_no_entrego($1)', [cita1.id])), 'No autorizado');
  await falla(como(ids.b1, (q) => q('select * from public.admin_bloquear_dia($1::date, $2)', [L(mar), 'hack'])), 'No autorizado');
});
await test('un directivo NO puede agendar ni modificar, pero sí leer todo', async () => {
  await falla(como(ids.directivo, (q) => q(SQL_AGENDAR, [L(mar), 9])), 'No autorizado');
  await falla(como(ids.directivo, (q) => q('select * from public.admin_cancelar_cita($1, $2)', [cita1.id, 'x'])), 'No autorizado');
  const r = await como(ids.directivo, (q) => q('select count(*)::int n from public.citas'));
  igual(r.rows[0].n, 1);
});
await test('el proveedor solo ve sus propias citas (RLS)', async () => {
  await sup(`insert into public.citas (proveedor_id, fecha, hora) values ($1, $2, 11)`, [ids.b2, L(lun)]);
  const r1 = await como(ids.b1, (q) => q('select proveedor_id from public.citas'));
  igual(r1.rows.length, 1); igual(r1.rows[0].proveedor_id, ids.b1);
  const r2 = await como(ids.b1, (q) => q('select count(*)::int n from public.perfiles'));
  igual(r2.rows[0].n, 1, 'un proveedor solo debe ver su propio perfil');
});
await test('nadie puede escribir directo en las tablas (solo vía funciones)', async () => {
  await falla(como(ids.b1, (q) => q(`update public.citas set estado='cancelada'`)), 'permission denied');
  await falla(como(ids.admin2, (q) => q(`update public.citas set estado='cancelada'`)), 'permission denied');
  await falla(como(ids.principal, (q) => q(`delete from public.citas`)), 'permission denied');
  await falla(como(ids.b1, (q) => q(`insert into public.citas (proveedor_id, fecha, hora) values ($1, $2, 17)`, [ids.b1, L(mar)])), 'permission denied');
  await falla(como(ids.b1, (q) => q(`update public.perfiles set rol='admin_principal' where id=$1`, [ids.b1])), 'permission denied');
  await falla(como(ids.principal, (q) => q(`update public.auditoria set resumen='x'`)), 'permission denied');
});
await test('la bitácora no se puede modificar ni borrar ni con el dueño de la base', async () => {
  await falla(sup(`update public.auditoria set resumen='x'`), 'no se puede modificar');
  await falla(sup(`delete from public.auditoria`), 'no se puede modificar');
});
await test('el proveedor no ve la bitácora; el directivo sí', async () => {
  const p = await como(ids.b1, (q) => q('select count(*)::int n from public.auditoria'));
  igual(p.rows[0].n, 0);
  const d = await como(ids.directivo, (q) => q('select count(*)::int n from public.auditoria'));
  ok(d.rows[0].n > 0, 'el directivo debe ver la bitácora');
});
await test('funciones internas y login_intentos no son accesibles desde la pantalla', async () => {
  await falla(como(ids.b1, (q) => q('select public.citas_evaluar($1,$2::date,9::smallint)', [ids.b1, L(lun)])), 'permission denied');
  await falla(como(ids.b1, (q) => q('select * from public.login_intentos')), 'permission denied');
  const sinSesion = await como(null, (q) => q('select count(*)::int n from public.citas'));
  igual(sinSesion.rows[0].n, 0, 'sin sesión no debe ver filas');
});
await test('anónimo (sin sesión) no puede ejecutar ninguna función ni leer', async () => {
  for (const sql of ['select * from public.disponibilidad(current_date, current_date)', 'select * from public.citas', 'select public.mi_rol()']) {
    const c = await pool.connect();
    try {
      await c.query('begin'); await c.query('set local role anon');
      await falla(c.query(sql), 'permission denied');
    } finally { await c.query('rollback'); c.release(); }
  }
});

console.log('\n[5] Contraseña temporal y usuarios inactivos');
await test('con contraseña temporal no se puede leer ni agendar hasta cambiarla', async () => {
  await falla(como(ids.nuevo, (q) => q(SQL_AGENDAR, [L(mar), 13])), 'No autorizado');
  await falla(como(ids.nuevo, (q) => q('select * from public.disponibilidad($1::date,$1::date)', [L(mar)])), 'No autorizado');
  const own = await como(ids.nuevo, (q) => q('select debe_cambiar_password from public.perfiles'));
  igual(own.rows[0].debe_cambiar_password, true, 'debe poder ver su propio perfil para forzar el cambio');
  await como(ids.nuevo, (q) => q('select public.marcar_password_cambiado()'));
  await como(ids.nuevo, (q) => q(SQL_AGENDAR, [L(mar), 13]));
});
await test('un usuario inactivo no puede hacer nada', async () => {
  await falla(como(ids.inactivo, (q) => q(SQL_AGENDAR, [L(mar), 15])), 'No autorizado');
});

console.log('\n[6] Acciones del administrador y bitácora');
await limpiar();
const cita = (await como(ids.b1, (q) => q(SQL_AGENDAR, [L(lun), 9]))).rows[0];
await como(ids.b2, (q) => q(SQL_AGENDAR, [L(lun), 11]));
await test('el proveedor solicita reprogramación; no puede duplicarla ni pedirla de citas ajenas', async () => {
  await como(ids.b1, (q) => q('select * from public.solicitar_reprogramacion($1, $2, $3::date)', [cita.id, 'Se descompuso el camión', L(mar)]));
  await falla(como(ids.b1, (q) => q('select * from public.solicitar_reprogramacion($1, $2)', [cita.id, 'otra vez'])), 'pendiente');
  await falla(como(ids.b3, (q) => q('select * from public.solicitar_reprogramacion($1, $2)', [cita.id, 'cita de otro'])), 'no encontrada');
});
await test('el administrador no puede mover a un horario ocupado', () =>
  falla(como(ids.admin2, (q) => q('select * from public.admin_mover_cita($1,$2::date,11::smallint)', [cita.id, L(lun)])), 'ocupado'));
await test('mover una cita libera el horario, cierra la solicitud y queda en bitácora con el autor', async () => {
  await como(ids.admin2, (q) => q('select * from public.admin_mover_cita($1,$2::date,13::smallint)', [cita.id, L(mar)]));
  const s = await sup(`select estado from public.citas_solicitudes where cita_id=$1`, [cita.id]);
  igual(s.rows[0].estado, 'atendida');
  await como(ids.b5, (q) => q(SQL_AGENDAR, [L(lun), 9])); // el horario viejo quedó libre
  const a = await sup(`select actor_nombre, resumen from public.auditoria where accion='cita_movida'`);
  igual(a.rows.length, 1); igual(a.rows[0].actor_nombre, 'Usuario admin2');
});
await test('cancelar libera el horario y guarda el motivo en la bitácora', async () => {
  const c2 = (await sup(`select id from public.citas where proveedor_id=$1 and estado='confirmada'`, [ids.b2])).rows[0];
  await como(ids.principal, (q) => q('select * from public.admin_cancelar_cita($1,$2)', [c2.id, 'Proveedor no confirmó']));
  await como(ids.b6, (q) => q(SQL_AGENDAR, [L(lun), 11]));
  const a = await sup(`select resumen from public.auditoria where accion='cita_cancelada'`);
  ok(a.rows[0].resumen.includes('Proveedor no confirmó'), a.rows[0]?.resumen);
  await falla(como(ids.admin2, (q) => q('select * from public.admin_cancelar_cita($1,$2)', [c2.id, 'otra vez'])), 'confirmadas');
});
await test('"no entregó": no en citas futuras; sí en pasadas; se puede revertir', async () => {
  await falla(como(ids.admin2, (q) => q('select * from public.admin_marcar_no_entrego($1)', [cita.id])), 'futura');
  const ayer = new Date(F.hoy); ayer.setDate(ayer.getDate() - 3);
  const { rows: [p] } = await sup(`insert into public.citas (proveedor_id, fecha, hora) values ($1, $2, 9) returning id`, [ids.b7, L(ayer)]);
  const r = await como(ids.admin2, (q) => q('select * from public.admin_marcar_no_entrego($1)', [p.id]));
  igual(r.rows[0].estado, 'no_entrego');
  const rv = await como(ids.admin2, (q) => q('select * from public.admin_marcar_no_entrego($1, false)', [p.id]));
  igual(rv.rows[0].estado, 'confirmada');
  await como(ids.admin2, (q) => q('select * from public.admin_marcar_no_entrego($1)', [p.id]));
  const a = await sup(`select count(*)::int n from public.auditoria where accion='cita_no_entrego'`);
  igual(a.rows[0].n, 2);
});
await test('el administrador crea una cita a nombre de un proveedor (pedida por teléfono)', async () => {
  const r = await como(ids.admin2, (q) => q('select * from public.admin_crear_cita($1,$2::date,15::smallint)', [ids.b8, L(mie)]));
  igual(r.rows[0].proveedor_id, ids.b8); igual(r.rows[0].creado_por, ids.admin2);
});

console.log('\n[7] Disponibilidad (privacidad entre proveedores)');
await test('el proveedor no ve nombres de otros; el administrador sí; la propia cita se marca', async () => {
  const p = await como(ids.b5, (q) => q('select * from public.disponibilidad($1::date,$1::date) where estado=$2', [L(lun), 'ocupado']));
  ok(p.rows.length > 0);
  ok(p.rows.every((r) => r.proveedor === null && r.proveedor_tipo === null), 'no debe revelar nombres');
  ok(p.rows.some((r) => r.es_mia === true), 'debe marcar su propia cita');
  const a = await como(ids.admin2, (q) => q('select * from public.disponibilidad($1::date,$1::date) where estado=$2', [L(lun), 'ocupado']));
  ok(a.rows.every((r) => typeof r.proveedor === 'string'), 'el administrador debe ver nombres');
});
await test('un volumen ve lunes-miércoles como no disponible con su motivo', async () => {
  const r = await como(ids.v5, (q) => q(`select estado, motivo from public.disponibilidad($1::date,$1::date) where hora < 17 and estado <> 'ocupado' order by hora limit 1`, [L(lun)]));
  igual(r.rows[0].estado, 'no_disponible'); ok(r.rows[0].motivo.includes('básicos'));
});

console.log('\n[8] Concurrencia (lo más importante para evitar choques)');
await test('20 intentos simultáneos al MISMO horario: exactamente 1 gana', async () => {
  for (let ronda = 0; ronda < 3; ronda++) {
    await limpiar();
    const d = L(F.sig(2, 2));
    const intentos = Array.from({ length: 20 }, (_, i) => {
      const uid = ids['b' + ((i % 8) + 1)];
      return como(uid, (q) => q(SQL_AGENDAR, [d, 13])).then(() => 'ok', (e) => 'err:' + e.message);
    });
    const res = await Promise.all(intentos);
    igual(res.filter((x) => x === 'ok').length, 1, `ronda ${ronda}: ganadores`);
    const { rows } = await sup(`select count(*)::int n from public.citas where fecha=$1 and hora=13 and estado<>'cancelada'`, [d]);
    igual(rows[0].n, 1, 'filas en la base');
  }
});
await test('6 proveedores de volumen simultáneos el mismo jueves: máximo 2 entran (cupo)', async () => {
  for (let ronda = 0; ronda < 3; ronda++) {
    await limpiar();
    const d = L(F.sig(4, 2));
    const horas = [9, 13, 9, 13, 9, 13];
    const res = await Promise.all(Array.from({ length: 6 }, (_, i) =>
      como(ids['v' + (i + 1)], (q) => q(SQL_AGENDAR, [d, horas[i]])).then(() => 'ok', () => 'err')));
    igual(res.filter((x) => x === 'ok').length, 2, `ronda ${ronda}: cupo de volumen`);
  }
});
await test('6 volumen simultáneos con horas que se encima: nunca hay dos citas encimadas en la base', async () => {
  for (let ronda = 0; ronda < 3; ronda++) {
    await limpiar();
    const d = L(F.sig(5, 2));
    const horas = [9, 11, 13, 15, 11, 13];
    await Promise.all(Array.from({ length: 6 }, (_, i) =>
      como(ids['v' + (i + 1)], (q) => q(SQL_AGENDAR, [d, horas[i]])).then(() => 'ok', () => 'err')));
    const { rows } = await sup(`select hora from public.citas where fecha=$1 and estado<>'cancelada' order by hora`, [d]);
    ok(rows.length >= 1 && rows.length <= 2, 'citas: ' + rows.length);
    if (rows.length === 2) ok(rows[1].hora - rows[0].hora >= 4, 'se encimaron: ' + rows.map((r) => r.hora));
  }
});
await test('un mismo proveedor lanzando 6 solicitudes a la vez: máximo 3 citas activas', async () => {
  await limpiar();
  const dias = [];
  for (let k = 1; k <= 14 && dias.length < 6; k++) {   // 6 días lun-mié distintos dentro de la ventana
    const d = new Date(F.hoy); d.setDate(d.getDate() + k);
    if (((d.getDay() + 6) % 7) + 1 <= 3) dias.push(L(d));
  }
  igual(dias.length, 6, 'fechas de prueba');
  const res = await Promise.all(dias.map((d) => como(ids.b1, (q) => q(SQL_AGENDAR, [d, 9])).then(() => 'ok', () => 'err')));
  igual(res.filter((x) => x === 'ok').length, 3, 'citas creadas: ' + res.join());
});

console.log('\n[9] Gestión de usuarios y configuración');
await limpiar();
await test('un administrador crea proveedores pero no administradores; el principal sí', async () => {
  const idP = randomUUID(), idA = randomUUID(), idD = randomUUID();
  for (const id of [idP, idA, idD]) await sup('insert into auth.users (id, email) values ($1,$2)', [id, id + '@x.test']);
  await como(ids.admin2, (q) => q(`select * from public.admin_registrar_perfil($1,'proveedor','Proveedor Nuevo SA','basico')`, [idP]));
  await falla(como(ids.admin2, (q) => q(`select * from public.admin_registrar_perfil($1,'admin','Otro Admin')`, [idA])), 'principal');
  await falla(como(ids.principal, (q) => q(`select * from public.admin_registrar_perfil($1,'admin','Otro Admin')`, [idA])), 'nombre de usuario');
  await falla(como(ids.principal, (q) => q(`select * from public.admin_registrar_perfil($1,'admin','Otro Admin',null,null,null,'con espacio')`, [idA])), 'nombre de usuario debe');
  await como(ids.principal, (q) => q(`select * from public.admin_registrar_perfil($1,'admin','Otro Admin',null,'  Otro.Admin@ISSSTE.test ',null,'  Otro.Admin ')`, [idA]));
  await como(ids.principal, (q) => q(`select * from public.admin_registrar_perfil($1,'directivo','Director Uno',null,null,null,'director1')`, [idD]));
  const mail = (await sup('select correo_contacto, usuario from public.perfiles where id=$1', [idA])).rows[0];
  igual(mail.correo_contacto, 'otro.admin@issste.test', 'el correo se guarda en minúsculas y sin espacios');
  igual(mail.usuario, 'otro.admin', 'el usuario se guarda en minúsculas y sin espacios');
  const d = (await sup('select correo_contacto, rol from public.perfiles where id=$1', [idD])).rows[0];
  igual(d.correo_contacto, null, 'el correo del personal es opcional'); igual(d.rol, 'directivo');
  const p = (await sup('select debe_cambiar_password from public.perfiles where id=$1', [idP])).rows[0];
  igual(p.debe_cambiar_password, true, 'debe nacer con contraseña temporal');
});
await test('no se puede crear otro administrador principal ni repetir nombres', async () => {
  const idX = randomUUID(); await sup('insert into auth.users (id, email) values ($1,$2)', [idX, idX + '@x.test']);
  await falla(como(ids.principal, (q) => q(`select * from public.admin_registrar_perfil($1,'admin_principal','Jefe 2')`, [idX])), 'principal');
  await falla(como(ids.principal, (q) => q(`select * from public.admin_registrar_perfil($1,'proveedor','proveedor nuevo sa','basico')`, [idX])), 'ya existe');
  const idY = randomUUID(); await sup('insert into auth.users (id, email) values ($1,$2)', [idY, idY + '@x.test']);
  await falla(como(ids.principal, (q) => q(`select * from public.admin_registrar_perfil($1,'directivo','Otro Director',null,null,null,'DIRECTOR1')`, [idY])), 'nombre de usuario');
});
await test('proveedores con No. Prov, comprador y tipo de entrega; el número no se repite', async () => {
  const a = randomUUID(), b = randomUUID();
  for (const id of [a, b]) await sup('insert into auth.users (id, email) values ($1,$2)', [id, id + '@x.test']);
  await como(ids.admin2, (q) => q(`select * from public.admin_registrar_perfil($1,'proveedor','Prov Con Numero SA','volumen',null,null,null,' 1234 ','María López','Directo')`, [a]));
  const r = (await sup('select num_prov, comprador, tipo_entrega, usuario from public.perfiles where id=$1', [a])).rows[0];
  igual(r.num_prov, '1234'); igual(r.comprador, 'María López'); igual(r.tipo_entrega, 'Directo'); igual(r.usuario, null);
  await falla(como(ids.admin2, (q) => q(`select * from public.admin_registrar_perfil($1,'proveedor','Otro Prov SA','basico',null,null,null,'1234')`, [b])), 'número');
  const rep = await como(ids.directivo, (q) => q(`select * from public.reporte_proveedores(current_date, current_date + 1)`));
  ok(Array.isArray(rep.rows), 'el reporte incluye los campos nuevos');
  ok(['num_prov', 'comprador', 'tipo_entrega'].every((c) => rep.fields.some((f) => f.name === c)), 'columnas nuevas en el reporte');
});
await test('bitácora: reinicio de contraseña se registra; altas y ediciones quedan como acciones ocultables', async () => {
  const idR = ids.b8;
  await como(ids.admin2, (q) => q(`select public.admin_reiniciar_password($1)`, [idR]));
  const a = (await sup(`select resumen from public.auditoria where accion='password_reiniciada'`)).rows;
  ok(a.length === 1 && /Contraseña reiniciada/.test(a[0].resumen), 'registro de reinicio');
  await falla(como(ids.b1, (q) => q(`select public.admin_reiniciar_password($1)`, [idR])), 'No autorizado');
  await falla(como(ids.admin2, (q) => q(`select public.admin_reiniciar_password($1)`, [ids.principal])), 'principal');
  const ins = (await sup(`select count(*)::int n from public.auditoria where accion='perfiles_insert'`)).rows[0].n;
  ok(ins >= 1, 'altas guardadas con acción perfiles_insert');
});
await test('un administrador no puede modificar a otro administrador ni al principal', async () => {
  await falla(como(ids.admin2, (q) => q(`select * from public.admin_actualizar_perfil($1, p_activo => false)`, [ids.principal])), 'No autorizado|principal');
  await falla(como(ids.principal, (q) => q(`select * from public.admin_actualizar_perfil($1, p_activo => false)`, [ids.principal])), 'propio usuario');
});
await test('cambiar el tipo de un proveedor (básico → volumen) funciona y queda en bitácora', async () => {
  await como(ids.admin2, (q) => q(`select * from public.admin_actualizar_perfil($1, p_tipo => 'volumen')`, [ids.b8]));
  const { rows } = await sup(`select tipo from public.perfiles where id=$1`, [ids.b8]);
  igual(rows[0].tipo, 'volumen');
  const a = await sup(`select count(*)::int n from public.auditoria where tabla='perfiles' and accion='perfiles_edicion'`);
  ok(a.rows[0].n >= 1);
});
await test('solo el principal cambia la configuración, y se valida', async () => {
  const args = [[9, 11, 13], 3, 2, 1, 14, 15, 3];
  const sql = 'select * from public.actualizar_config($1::smallint[],$2::smallint,$3::smallint,$4::smallint,$5::smallint,$6::smallint,$7::smallint)';
  await falla(como(ids.admin2, (q) => q(sql, args)), 'No autorizado');
  await falla(como(ids.principal, (q) => q(sql, [[9, 9], 3, 2, 1, 14, 15, 3])), 'horarios');
  await falla(como(ids.principal, (q) => q(sql, [[9, 25], 3, 2, 1, 14, 15, 3])), 'horarios');
  await como(ids.principal, (q) => q(sql, args));
  await falla(como(ids.b1, (q) => q(SQL_AGENDAR, [L(F.sig(1, 2)), 17])), 'Horario no válido');
  await como(ids.principal, (q) => q(sql, [[9, 11, 13, 15, 17], 5, 2, 1, 14, 15, 3])); // restaurar
});

console.log('\n[10] Reporte');
await limpiar();
await sup(`insert into public.citas (proveedor_id, fecha, hora, estado, cajas) values ($1, $2, 9, 'no_entrego', 100), ($1, $3, 9, 'confirmada', 50)`,
  [ids.b1, L(F.sig(1, 2)), L(F.sig(2, 2))]);
await test('el reporte cuenta por proveedor y solo lo ven directivos/administradores', async () => {
  const r = await como(ids.directivo, (q) => q('select * from public.reporte_proveedores($1::date,$2::date)', [L(F.hoy), L(F.sig(1, 30))]));
  const fila = r.rows.find((x) => x.proveedor_id === ids.b1);
  igual(Number(fila.no_entrego), 1); igual(Number(fila.confirmadas), 1); igual(Number(fila.cajas), 150);
  await falla(como(ids.b1, (q) => q('select * from public.reporte_proveedores($1::date,$2::date)', [L(F.hoy), L(F.sig(1, 30))])), 'No autorizado');
});

console.log('\n[11] Control de intentos de login');
const intentar = (clave, max = 5) => sup('select * from public.login_intentar($1, $2, 900, 900)', [clave, max]).then((r) => r.rows[0]);
await test('tras 5 intentos la cuenta se bloquea; el 6º ya no pasa', async () => {
  await sup('delete from public.login_intentos');
  for (let i = 1; i <= 5; i++) igual((await intentar('u:prueba1')).permitido, true, 'intento ' + i);
  const r = await intentar('u:prueba1');
  igual(r.permitido, false); ok(r.espera_seg > 800 && r.espera_seg <= 900, 'espera ' + r.espera_seg);
});
await test('100 intentos simultáneos: solo 5 pasan (no se puede saltar el límite con ráfagas)', async () => {
  await sup('delete from public.login_intentos');
  const res = await Promise.all(Array.from({ length: 100 }, () => intentar('u:rafaga')));
  igual(res.filter((r) => r.permitido).length, 5);
});
await test('el éxito reinicia el contador; cuentas distintas no se afectan entre sí', async () => {
  await sup('delete from public.login_intentos');
  for (let i = 0; i < 4; i++) await intentar('u:ana');
  await sup(`select public.login_exito('u:ana')`);
  for (let i = 1; i <= 5; i++) igual((await intentar('u:ana')).permitido, true);
  igual((await intentar('u:otra')).permitido, true);
});
await test('un bloqueo vencido se libera solo', async () => {
  await sup('delete from public.login_intentos');
  for (let i = 0; i < 6; i++) await intentar('u:vence');
  await sup(`update public.login_intentos set bloqueado_hasta = now() - interval '1 second' where clave='u:vence'`);
  igual((await intentar('u:vence')).permitido, true);
});
await test('solo service_role puede usar el control de intentos', async () => {
  await falla(como(ids.b1, (q) => q(`select * from public.login_intentar('x', 5, 900, 900)`)), 'permission denied');
  await falla(como(ids.principal, (q) => q(`select public.login_exito('x')`)), 'permission denied');
});

console.log('\n[9] Cambiar citas (volumen) y opciones de cambio');
await limpiar();
const diaSem = (iso) => new Date(iso + 'T12:00:00').getDay();
await test('un volumen solo recibe opciones de jueves/viernes por turno, sin repetir su cita actual', async () => {
  await como(ids.v1, (q) => q(SQL_AGENDAR, [L(jue), 9]));
  const { rows: [c] } = await sup(`select id from public.citas where proveedor_id=$1`, [ids.v1]);
  const r = await como(ids.v1, (q) => q('select * from public.opciones_cambio($1)', [c.id]));
  ok(r.rows.length > 0, 'debe haber opciones');
  for (const o of r.rows) {
    ok([4, 5].includes(diaSem(L(o.fecha))), 'solo jueves y viernes: ' + L(o.fecha));
    ok([9, 13].includes(o.hora), 'solo turnos 9 y 13');
    ok(!(L(o.fecha) === L(jue) && o.hora === 9), 'no repite su cita actual');
    igual(o.bloques, 2);
  }
  ok(r.rows.some((o) => L(o.fecha) === L(vie)), 'el viernes aparece');
});
await test('la propia cita no cuenta contra el máximo de citas activas al cambiarla', async () => {
  const { rows: [c] } = await sup(`select id from public.citas where proveedor_id=$1`, [ids.v1]);
  const extra = new Date(F.sig(4, 2)); extra.setDate(extra.getDate() + 7);
  const extra2 = new Date(extra); extra2.setDate(extra2.getDate() + 1);
  for (const d of [extra, extra2]) await sup(`insert into public.citas (proveedor_id, fecha, hora, bloques, estado, creado_por) values ($1,$2,13,2,'confirmada',$1)`, [ids.v1, L(d)]);
  const r = await como(ids.v1, (q) => q('select * from public.opciones_cambio($1)', [c.id]));
  ok(r.rows.length > 0, 'con 3 citas activas todavía puede cambiar una de ellas');
  await sup(`delete from public.citas where proveedor_id=$1 and id <> $2`, [ids.v1, c.id]);
});
await test('el administrador ve marcado el espacio que dejó una cancelación reciente', async () => {
  const { rows: [c] } = await sup(`select id from public.citas where proveedor_id=$1`, [ids.v1]);
  await como(ids.v2, (q) => q(SQL_AGENDAR, [L(vie), 13]));
  const { rows: [c2] } = await sup(`select id from public.citas where proveedor_id=$1`, [ids.v2]);
  await como(ids.admin2, (q) => q(`select * from public.admin_cancelar_cita($1, 'prueba')`, [c2.id]));
  const r = await como(ids.admin2, (q) => q('select * from public.opciones_cambio($1)', [c.id]));
  const marcada = r.rows.find((o) => L(o.fecha) === L(vie) && o.hora === 13);
  ok(marcada && marcada.origen === 'cancelada', 'el viernes 13:00 aparece como espacio liberado');
  ok(marcada.detalle, 'trae el nombre del proveedor que canceló');
  const rp = await como(ids.v1, (q) => q('select * from public.opciones_cambio($1)', [c.id]));
  ok(rp.rows.every((o) => o.origen === 'libre' && o.detalle === null), 'el proveedor no ve quién canceló');
});
await test('el administrador no puede mover ni crear una cita de volumen de lunes a miércoles', async () => {
  const { rows: [c] } = await sup(`select id from public.citas where proveedor_id=$1`, [ids.v1]);
  await falla(como(ids.admin2, (q) => q(`select * from public.admin_mover_cita($1,$2::date,9::smallint)`, [c.id, L(lun)])), 'jueves y viernes');
  await falla(como(ids.admin2, (q) => q(`select * from public.admin_crear_cita($1,$2::date,9::smallint)`, [ids.v3, L(mar)])), 'jueves y viernes');
  await como(ids.admin2, (q) => q(`select * from public.admin_mover_cita($1,$2::date,13::smallint)`, [c.id, L(vie)]));
});
await test('opciones_cambio: otro proveedor no puede ver las de una cita ajena; el directivo no puede', async () => {
  const { rows: [c] } = await sup(`select id from public.citas where proveedor_id=$1`, [ids.v1]);
  await falla(como(ids.b1, (q) => q('select * from public.opciones_cambio($1)', [c.id])), 'no encontrada');
  await falla(como(ids.directivo, (q) => q('select * from public.opciones_cambio($1)', [c.id])), 'No autorizado');
});
await test('un básico: el administrador solo ve opciones de lunes a miércoles', async () => {
  await como(ids.b1, (q) => q(SQL_AGENDAR, [L(mar), 9]));
  const { rows: [c] } = await sup(`select id from public.citas where proveedor_id=$1 and estado<>'cancelada'`, [ids.b1]);
  const r = await como(ids.admin2, (q) => q('select * from public.opciones_cambio($1)', [c.id]));
  ok(r.rows.length > 0 && r.rows.every((o) => [1, 2, 3].includes(diaSem(L(o.fecha)))), 'solo lunes a miércoles');
});

console.log('\n[10] Limpiar datos de prueba');
await test('solo el administrador principal puede contar o limpiar', async () => {
  for (const uid of [ids.admin2, ids.b1]) {
    await falla(como(uid, (q) => q('select public.contar_datos_prueba()')), 'No autorizado');
    await falla(como(uid, (q) => q(`select public.limpiar_datos_prueba('LIMPIAR')`)), 'No autorizado');
  }
});
await test('sin escribir LIMPIAR no borra nada', async () => {
  const antes = (await sup('select count(*)::int n from public.auditoria')).rows[0].n;
  await falla(como(ids.principal, (q) => q(`select public.limpiar_datos_prueba('hola')`)), 'LIMPIAR');
  igual((await sup('select count(*)::int n from public.auditoria')).rows[0].n, antes);
});
await test('limpia citas, solicitudes, bloqueos y bitácora, conserva usuarios, config y feriados, y deja una línea de la limpieza', async () => {
  const usuarios = (await sup('select count(*)::int n from public.perfiles')).rows[0].n;
  const fer = (await sup('select count(*)::int n from public.feriados')).rows[0].n;
  const cuenta = await como(ids.principal, (q) => q('select public.contar_datos_prueba() c'));
  ok(cuenta.rows[0].c.citas > 0, 'había citas');
  const r = await como(ids.principal, (q) => q(`select public.limpiar_datos_prueba(' limpiar ') r`));
  ok(r.rows[0].r.citas > 0);
  for (const t of ['citas', 'citas_solicitudes', 'bloqueos', 'bloqueos_horas', 'cupos_dia']) igual((await sup(`select count(*)::int n from public.${t}`)).rows[0].n, 0, t);
  const { rows } = await sup('select accion from public.auditoria');
  igual(rows.length, 1); igual(rows[0].accion, 'LIMPIEZA');
  igual((await sup('select count(*)::int n from public.perfiles')).rows[0].n, usuarios);
  igual((await sup('select count(*)::int n from public.feriados')).rows[0].n, fer);
  ok((await sup('select count(*)::int n from public.citas_config')).rows[0].n === 1);
  await falla(sup('delete from public.auditoria'), 'no se puede modificar');
});

console.log(`\nResultado: ${pasadas} pasaron, ${falladas} fallaron`);
if (falladas) { console.log('Fallaron:\n - ' + fallos.join('\n - ')); }
await pool.end();
process.exit(falladas ? 1 : 0);
