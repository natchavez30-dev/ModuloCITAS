// Pruebas de integración de las Edge Functions "login" y "admin-usuarios".
// Se ejecutan las funciones REALES (con Deno) contra el Postgres local con la migración
// aplicada; solo Supabase Auth y supabase-js están simulados (tests/edge/fake_supabase.ts).
// Requiere: deno en el PATH, y PGHOST/PGPORT/PGUSER/PGDATABASE apuntando a la base de pruebas.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const RAIZ = resolve(new URL('..', import.meta.url).pathname);
const PEPPER = 'p'.repeat(48);
const ORIGEN = 'https://citas.ejemplo.test';
const P_AUTH = 54400, P_LOGIN = 54401, P_ADMIN = 54402;
const pool = new pg.Pool({ max: 6 });
const procs = []; let authSrv;

// --- bloque compartido (para calcular el correo interno igual que las funciones) ---
const dir = mkdtempSync(join(tmpdir(), 'edge-'));
const src = readFileSync(join(RAIZ, 'supabase/functions/login/index.ts'), 'utf8');
writeFileSync(join(dir, 'lib.ts'), src.split('// <<COMPARTIDO>>')[1].split('// <</COMPARTIDO>>')[0] + '\nexport { emailSintetico };\n');
const { emailSintetico } = await import(pathToFileURL(join(dir, 'lib.ts')).href);
writeFileSync(join(dir, 'import_map.json'), JSON.stringify({ imports: { 'npm:@supabase/supabase-js@2': join(RAIZ, 'tests/edge/fake_supabase.ts') } }));

const ids = {};
async function usuario(clave, rol, { tipo = null, nombre, correo = null, password, activo = true, debe = false, usuario: usu, num_prov = null } = {}) {
  const id = randomUUID(); ids[clave] = id;
  await pool.query('insert into auth.users (id, email, password) values ($1,$2,$3)', [id, await emailSintetico(PEPPER, id), password]);
  await pool.query(`insert into public.perfiles (id, rol, nombre, tipo, correo_contacto, activo, debe_cambiar_password, usuario, num_prov) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, rol, nombre ?? 'Usuario ' + clave, tipo, correo, activo, debe, rol === 'proveedor' ? null : (usu ?? clave), num_prov]);
}
function lanzar(archivo, puerto) {
  const p = spawn('deno', ['run', '-A', '--no-check', `--import-map=${join(dir, 'import_map.json')}`, join(RAIZ, archivo)], {
    env: { ...process.env, DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${puerto}`, SUPABASE_URL: `http://127.0.0.1:${P_AUTH}`,
      SUPABASE_ANON_KEY: 'ANON_KEY', SUPABASE_SERVICE_ROLE_KEY: 'SERVICE_KEY', LOGIN_PEPPER: PEPPER, ALLOWED_ORIGIN: ORIGEN },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.logs = ''; p.stdout.on('data', (d) => (p.logs += d)); p.stderr.on('data', (d) => (p.logs += d));
  procs.push(p); return p;
}
async function esperar(puerto) {
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`http://127.0.0.1:${puerto}`, { method: 'OPTIONS' }); if (r.status) return; } catch { /* aún no */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('la función no arrancó en el puerto ' + puerto);
}
const post = (puerto, cuerpo, cab = {}, crudo = false) =>
  fetch(`http://127.0.0.1:${puerto}`, { method: 'POST', headers: { 'content-type': 'application/json', ...cab }, body: crudo ? cuerpo : JSON.stringify(cuerpo) })
    .then(async (r) => ({ estado: r.status, cab: r.headers, cuerpo: await r.json().catch(() => null) }));
const login = (c, cab) => post(P_LOGIN, c, cab);
const entrar = (tipo, usuario, password) => login({ accion: 'entrar', tipo, usuario, password });
const adm = (quien, c) => post(P_ADMIN, c, { authorization: `Bearer ${quien}` });
const limpiarIntentos = () => pool.query('delete from public.login_intentos');
const cuentas = async () => Number((await pool.query('select count(*) n from auth.users')).rows[0].n);

before(async () => {
  await pool.query('alter table auth.users add column if not exists password text, add column if not exists baneado boolean not null default false');
  // GoTrue simulado: valida correo + contraseña
  authSrv = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    let ok = null;
    if (req.url.startsWith('/auth/v1/token')) {
      const { email, password } = JSON.parse(b || '{}');
      const r = await pool.query('select id from auth.users where email=$1 and password=$2 and not baneado', [email, password]);
      ok = r.rows[0];
    }
    res.writeHead(ok ? 200 : 400, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? { access_token: ok.id, refresh_token: 'r-' + ok.id, expires_in: 3600 } : { error: 'invalid_grant' }));
  }).listen(P_AUTH);

  await usuario('principal', 'admin_principal', { correo: 'jefa@issste.test', password: 'Principal-1234' });
  await usuario('admin', 'admin', { correo: 'admin@issste.test', password: 'Admin-1234-xx' });
  await usuario('directivo', 'directivo', { correo: 'dir@issste.test', password: 'Directivo-123' });
  await usuario('cuetara', 'proveedor', { tipo: 'volumen', nombre: 'Galletas Cuétara SA de CV', password: 'Cuetara-Pass-1' });
  await usuario('cuetara2', 'proveedor', { tipo: 'basico', nombre: 'Cuetaro Abarrotes', password: 'Cuetaro-Pass-1' });
  await usuario('bimbo', 'proveedor', { tipo: 'volumen', nombre: 'Bimbo SA', password: 'Bimbo-Pass-123' });
  await usuario('inactivo', 'proveedor', { tipo: 'basico', nombre: 'Proveedor Inactivo SA', password: 'Inactivo-Pass-1', activo: false });
  await usuario('prov', 'proveedor', { tipo: 'basico', nombre: 'Proveedor Común', password: 'Comun-Pass-1234' });
  await usuario('tempo', 'proveedor', { tipo: 'basico', nombre: 'Proveedor Temporal', password: 'Temporal-Pass-1', debe: true });
  for (let i = 1; i <= 8; i++) await usuario('x' + i, 'proveedor', { tipo: 'basico', nombre: 'Relleno ' + i + ' SA', password: 'Relleno-Pass-' + i });

  lanzar('supabase/functions/login/index.ts', P_LOGIN);
  lanzar('supabase/functions/admin-usuarios/index.ts', P_ADMIN);
  await Promise.all([esperar(P_LOGIN), esperar(P_ADMIN)]);
});
after(async () => {
  for (const p of procs) p.kill('SIGKILL');
  authSrv?.close(); await pool.end();
  setTimeout(() => process.exit(0), 200);
});

// =====================================================================
test('LOGIN · buscador: desde 1 letra (primero los que empiezan con lo escrito), sin acentos, sin inactivos, sin ids, máximo 8', async () => {
  assert.deepEqual((await login({ accion: 'buscar', q: '' })).cuerpo.coincidencias, []);
  assert.ok((await login({ accion: 'buscar', q: 'cu' })).cuerpo.coincidencias.length >= 1, 'con 2 letras ya busca');
  const r = await login({ accion: 'buscar', q: 'CUETARA' });
  assert.equal(r.estado, 200);
  assert.deepEqual(r.cuerpo.coincidencias, ['Galletas Cuétara SA de CV']);
  const r2 = await login({ accion: 'buscar', q: 'cueta' });
  assert.deepEqual(r2.cuerpo.coincidencias.sort(), ['Cuetaro Abarrotes', 'Galletas Cuétara SA de CV']);
  assert.ok(!JSON.stringify((await login({ accion: 'buscar', q: 'inactivo' })).cuerpo).includes('Inactivo'), 'no debe mostrar inactivos');
  const rel = (await login({ accion: 'buscar', q: 'relleno' })).cuerpo.coincidencias;
  assert.equal(rel.length, 8);
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}/.test(JSON.stringify(r.cuerpo)), 'no debe devolver ids');
  assert.ok(!(await login({ accion: 'buscar', q: 'zzzzz' })).cuerpo.coincidencias.length);
});

test('LOGIN · entra con usuario y contraseña correctos (proveedor y personal)', async () => {
  await limpiarIntentos();
  const a = await entrar('proveedor', 'galletas cuétara sa de cv', 'Cuetara-Pass-1'); // mayúsculas/minúsculas no importan
  assert.equal(a.estado, 200); assert.ok(a.cuerpo.access_token && a.cuerpo.refresh_token);
  assert.equal((await entrar('proveedor', 'GALLETAS CUETARA SA DE CV', 'Cuetara-Pass-1')).estado, 200, 'acentos tampoco importan');
  const b = await entrar('personal', '  ADMIN@issste.test ', 'Admin-1234-xx');
  assert.equal(b.estado, 200);
});

test('LOGIN · contraseña mala y usuario inexistente dan EXACTAMENTE la misma respuesta', async () => {
  await limpiarIntentos();
  const mala = await entrar('proveedor', 'Bimbo SA', 'incorrecta');
  const noExiste = await entrar('proveedor', 'Proveedor Fantasma', 'incorrecta');
  assert.equal(mala.estado, 401); assert.equal(noExiste.estado, 401);
  assert.deepEqual(mala.cuerpo, noExiste.cuerpo);
  assert.equal(mala.cuerpo.error, 'Usuario o contraseña incorrectos.');
});

test('LOGIN · tras 5 fallos se bloquea, incluso con la contraseña correcta; lo mismo para usuarios inexistentes', async () => {
  await limpiarIntentos();
  for (let i = 0; i < 5; i++) assert.equal((await entrar('proveedor', 'Bimbo SA', 'mala' + i)).estado, 401);
  const bloqueado = await entrar('proveedor', 'Bimbo SA', 'Bimbo-Pass-123');
  assert.equal(bloqueado.estado, 429); assert.match(bloqueado.cuerpo.error, /Demasiados intentos/);
  for (let i = 0; i < 5; i++) await entrar('proveedor', 'Nombre Inventado', 'x' + i);
  assert.equal((await entrar('proveedor', 'Nombre Inventado', 'x')).estado, 429, 'no debe revelar qué usuarios existen');
  assert.equal((await entrar('proveedor', 'Proveedor Común', 'Comun-Pass-1234')).estado, 200, 'otros usuarios no se afectan');
});

test('LOGIN · ráfaga de 30 intentos simultáneos al mismo usuario: solo 5 llegan a verificarse', async () => {
  await limpiarIntentos();
  const res = await Promise.all(Array.from({ length: 30 }, (_, i) => entrar('proveedor', 'Proveedor Común', 'mala' + i)));
  assert.equal(res.filter((r) => r.estado === 401).length, 5);
  assert.equal(res.filter((r) => r.estado === 429).length, 25);
});

test('LOGIN · el éxito reinicia el contador', async () => {
  await limpiarIntentos();
  for (let i = 0; i < 4; i++) await entrar('proveedor', 'Proveedor Común', 'mala');
  assert.equal((await entrar('proveedor', 'Proveedor Común', 'Comun-Pass-1234')).estado, 200);
  for (let i = 0; i < 4; i++) assert.equal((await entrar('proveedor', 'Proveedor Común', 'mala')).estado, 401);
});

test('LOGIN · usuario inactivo no entra (misma respuesta genérica); personal no entra como proveedor ni al revés', async () => {
  await limpiarIntentos();
  const i = await entrar('proveedor', 'Proveedor Inactivo SA', 'Inactivo-Pass-1');
  assert.equal(i.estado, 401); assert.equal(i.cuerpo.error, 'Usuario o contraseña incorrectos.');
  assert.equal((await entrar('proveedor', 'Usuario admin', 'Admin-1234-xx')).estado, 401);
  assert.equal((await entrar('personal', 'Proveedor Común', 'Comun-Pass-1234')).estado, 401);
});

test('LOGIN · no se puede entrar directo a Supabase Auth adivinando el correo (el correo interno es opaco)', async () => {
  const r = await fetch(`http://127.0.0.1:${P_AUTH}/auth/v1/token?grant_type=password`, {
    method: 'POST', body: JSON.stringify({ email: 'admin@issste.test', password: 'Admin-1234-xx' }) });
  assert.equal(r.status, 400, 'el correo real no existe en Auth');
});

test('LOGIN · entradas inválidas: método, JSON roto, cuerpo enorme, tipos raros', async () => {
  assert.equal((await fetch(`http://127.0.0.1:${P_LOGIN}`, { method: 'GET' })).status, 405);
  assert.equal((await post(P_LOGIN, '{no es json', {}, true)).estado, 400);
  assert.equal((await post(P_LOGIN, JSON.stringify({ accion: 'entrar', usuario: 'a'.repeat(5000) }), {}, true)).estado, 413);
  assert.equal((await login({ accion: 'entrar', tipo: 'otro', usuario: 'x', password: 'y' })).estado, 401);
  assert.equal((await login({ accion: 'entrar', tipo: 'proveedor', usuario: { a: 1 }, password: ['x'] })).estado, 401);
  assert.equal((await login({ accion: 'hackear' })).estado, 400);
  assert.equal((await login({ accion: 'buscar', q: { $ne: 1 } })).estado, 200);
});

test('LOGIN · CORS: solo el sitio autorizado recibe permiso; respuestas sin caché', async () => {
  const ok = await login({ accion: 'buscar', q: 'zzz' }, { origin: ORIGEN });
  assert.equal(ok.cab.get('access-control-allow-origin'), ORIGEN);
  assert.equal(ok.cab.get('cache-control'), 'no-store');
  const mal = await login({ accion: 'buscar', q: 'zzz' }, { origin: 'https://sitio-malo.test' });
  assert.equal(mal.cab.get('access-control-allow-origin'), null);
});

// =====================================================================
test('ADMIN · sin sesión o con sesión falsa: rechazado', async () => {
  assert.equal((await post(P_ADMIN, { accion: 'crear' })).estado, 401);
  assert.equal((await adm('token-falso', { accion: 'crear' })).estado, 401);
});

test('ADMIN · proveedores, directivos y gente con contraseña temporal no pueden usar la función (y no se crean cuentas)', async () => {
  const antes = await cuentas();
  const datos = { accion: 'crear', rol: 'proveedor', nombre: 'Intruso SA', tipo: 'basico' };
  assert.equal((await adm(ids.prov, datos)).estado, 403);
  assert.equal((await adm(ids.directivo, datos)).estado, 403);
  assert.equal((await adm(ids.tempo, datos)).estado, 403);
  assert.equal((await adm(ids.inactivo, datos)).estado, 403);
  assert.equal(await cuentas(), antes, 'no debe quedar ninguna cuenta nueva');
});

test('ADMIN · crea un proveedor: contraseña temporal una sola vez, correo interno opaco, debe cambiarla, y ya puede entrar', async () => {
  const r = await adm(ids.admin, { accion: 'crear', rol: 'proveedor', nombre: 'Lácteos del Norte SA', tipo: 'volumen', telefono: '555 123 4567' });
  assert.equal(r.estado, 200);
  assert.match(r.cuerpo.password_temporal, /^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
  const { rows: [u] } = await pool.query('select email from auth.users where id=$1', [r.cuerpo.id]);
  assert.equal(u.email, await emailSintetico(PEPPER, r.cuerpo.id));
  const { rows: [p] } = await pool.query('select * from public.perfiles where id=$1', [r.cuerpo.id]);
  assert.equal(p.debe_cambiar_password, true); assert.equal(p.tipo, 'volumen'); assert.equal(p.rol, 'proveedor');
  await limpiarIntentos();
  const e = await entrar('proveedor', 'lacteos del norte sa', r.cuerpo.password_temporal);
  assert.equal(e.estado, 200, 'debe poder entrar con la contraseña temporal');
  const { rows: [a] } = await pool.query(`select actor_nombre from public.auditoria where accion='perfiles_insert' and despues->>'nombre'=$1`, ['Lácteos del Norte SA']);
  assert.equal(a.actor_nombre, 'Usuario admin', 'la bitácora debe registrar quién lo creó');
});

test('ADMIN · un administrador NO puede crear administradores; el principal sí (con usuario obligatorio)', async () => {
  const antes = await cuentas();
  const r = await adm(ids.admin, { accion: 'crear', rol: 'admin', nombre: 'Otro Admin', usuario: 'otro.admin' });
  assert.equal(r.estado, 400); assert.match(r.cuerpo.error, /principal/i);
  assert.equal(await cuentas(), antes, 'la cuenta de acceso no debe quedar huérfana');
  assert.equal((await adm(ids.principal, { accion: 'crear', rol: 'admin', nombre: 'Otro Admin' })).estado, 400, 'falta usuario');
  assert.equal((await adm(ids.principal, { accion: 'crear', rol: 'admin', nombre: 'Otro Admin', usuario: 'con espacio' })).estado, 400, 'usuario no válido');
  const ok = await adm(ids.principal, { accion: 'crear', rol: 'admin', nombre: 'Otro Admin', usuario: 'Otro.Admin', correo: 'OTRO@issste.test' });
  assert.equal(ok.estado, 200);
  await limpiarIntentos();
  assert.equal((await entrar('personal', 'OTRO.admin', ok.cuerpo.password_temporal)).estado, 200, 'entra con su usuario');
  await limpiarIntentos();
  assert.equal((await entrar('personal', 'otro@issste.test', ok.cuerpo.password_temporal)).estado, 200, 'o con su correo');
  assert.equal((await adm(ids.principal, { accion: 'crear', rol: 'admin', nombre: 'Dup', usuario: 'otro.admin' })).estado, 400, 'usuario repetido');
  assert.equal((await adm(ids.principal, { accion: 'crear', rol: 'directivo', nombre: 'Personal Sin Correo', usuario: 'personal1' })).estado, 200, 'correo opcional');
  assert.equal((await adm(ids.principal, { accion: 'crear', rol: 'admin_principal', nombre: 'Jefe 2', usuario: 'jefe2' })).estado, 400);
});

test('ADMIN · datos inválidos o nombre repetido: error claro y sin cuentas huérfanas', async () => {
  const antes = await cuentas();
  assert.equal((await adm(ids.admin, { accion: 'crear', rol: 'proveedor', nombre: 'X', tipo: 'basico' })).estado, 400);
  assert.equal((await adm(ids.admin, { accion: 'crear', rol: 'proveedor', nombre: 'Sin Tipo SA' })).estado, 400);
  assert.equal((await adm(ids.admin, { accion: 'crear', rol: 'superhéroe', nombre: 'Capa SA', tipo: 'basico' })).estado, 400);
  const dup = await adm(ids.admin, { accion: 'crear', rol: 'proveedor', nombre: 'bimbo sa', tipo: 'basico' });
  assert.equal(dup.estado, 400); assert.match(dup.cuerpo.error, /Ya existe/);
  assert.equal(await cuentas(), antes);
});

test('ADMIN · importar: resultados por fila, tope de 30, y solo crea proveedores', async () => {
  const antes = await cuentas();
  const r = await adm(ids.admin, { accion: 'importar', filas: [
    { nombre: 'Importado Uno SA', tipo: 'basico' },
    { nombre: 'Importado Dos SA', tipo: 'volumen', correo: 'contacto@dos.test' },
    { nombre: 'Bimbo SA', tipo: 'basico' },
    { nombre: 'Importado Tres SA', tipo: 'raro' },
    { nombre: 'Importado Cuatro SA', tipo: 'basico', rol: 'admin' },
  ] });
  assert.equal(r.estado, 200);
  const res = r.cuerpo.resultados;
  assert.deepEqual(res.map((x) => x.ok), [true, true, false, false, true]);
  assert.match(res[2].error, /Ya existe/);
  assert.equal((await pool.query(`select rol from public.perfiles where nombre='Importado Cuatro SA'`)).rows[0].rol, 'proveedor', 'no se puede colar otro rol');
  assert.equal(await cuentas(), antes + 3);
  const mucho = await adm(ids.admin, { accion: 'importar', filas: Array.from({ length: 31 }, (_, i) => ({ nombre: 'Lote ' + i, tipo: 'basico' })) });
  assert.equal(mucho.estado, 400);
});

test('ADMIN · reiniciar contraseña: la nueva funciona, la vieja no, y debe cambiarla; un admin no toca a otro admin', async () => {
  const r = await adm(ids.admin, { accion: 'reiniciar_password', id: ids.prov });
  assert.equal(r.estado, 200);
  await limpiarIntentos();
  assert.equal((await entrar('proveedor', 'Proveedor Común', 'Comun-Pass-1234')).estado, 401, 'la contraseña vieja ya no sirve');
  assert.equal((await entrar('proveedor', 'Proveedor Común', r.cuerpo.password_temporal)).estado, 200);
  assert.equal((await pool.query('select debe_cambiar_password d from public.perfiles where id=$1', [ids.prov])).rows[0].d, true);
  const otro = await adm(ids.admin, { accion: 'reiniciar_password', id: ids.principal });
  assert.equal(otro.estado, 400);
  assert.equal((await entrar('personal', 'jefa@issste.test', 'Principal-1234')).estado, 200, 'la contraseña del principal no cambió');
  assert.equal((await adm(ids.admin, { accion: 'reiniciar_password', id: 'no-es-uuid' })).estado, 400);
});

test('ADMIN · desactivar bloquea el acceso (y en la base de datos); reactivar lo devuelve', async () => {
  await limpiarIntentos();
  assert.equal((await adm(ids.admin, { accion: 'activar', id: ids.bimbo, activo: false })).estado, 200);
  assert.equal((await entrar('proveedor', 'Bimbo SA', 'Bimbo-Pass-123')).estado, 401);
  assert.equal((await pool.query('select activo from public.perfiles where id=$1', [ids.bimbo])).rows[0].activo, false);
  assert.equal((await adm(ids.admin, { accion: 'activar', id: ids.bimbo, activo: true })).estado, 200);
  await limpiarIntentos();
  assert.equal((await entrar('proveedor', 'Bimbo SA', 'Bimbo-Pass-123')).estado, 200);
  assert.equal((await adm(ids.principal, { accion: 'activar', id: ids.principal, activo: false })).estado, 400, 'no puede desactivarse a sí mismo');
  assert.equal((await adm(ids.admin, { accion: 'activar', id: ids.admin, activo: 'no' })).estado, 400);
});

test('ADMIN · errores internos no filtran detalles técnicos', async () => {
  const r = await adm(ids.admin, { accion: 'reiniciar_password', id: randomUUID() });
  assert.equal(r.estado, 400);
  assert.ok(!/relation|column|syntax|auth\.users|stack/i.test(JSON.stringify(r.cuerpo)), JSON.stringify(r.cuerpo));
});
