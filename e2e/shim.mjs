// Simulador LOCAL de Supabase (solo para pruebas): habla el protocolo de PostgREST/GoTrue sobre el Postgres de prueba.
// NO se sube a ningún lado. Reemplaza las funciones de servidor con una versión mínima de prueba.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { extname, join } from 'node:path';
import pg from '../tests/node_modules/pg/lib/index.js';

pg.types.setTypeParser(1082, (v) => v); // fechas como texto, igual que PostgREST
const pool = new pg.Pool({ max: 10 });
const DIST = new URL('../web/dist/', import.meta.url).pathname;
const passwords = new Map();   // uid -> contraseña
const refresh = new Map();     // refresh_token -> uid
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (uid) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: uid, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600, email: `${uid}@x.invalid` })}.ZmlybWE`;
const uidDe = (req) => { try { return JSON.parse(Buffer.from((req.headers.authorization || '').replace('Bearer ', '').split('.')[1], 'base64url')).sub || null; } catch { return null; } };
const sesion = (uid) => { const rt = randomUUID(); refresh.set(rt, uid); return { access_token: jwt(uid), refresh_token: rt, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: uid, aud: 'authenticated', role: 'authenticated', email: `${uid}@x.invalid` } }; };

async function como(uid, fn) {
  const c = await pool.connect();
  try {
    await c.query('begin'); await c.query(`set local role ${uid ? 'authenticated' : 'anon'}`);
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [uid ?? '']);
    const r = await fn(c); await c.query('commit'); return r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
const ident = (s) => { if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw new Error('identificador inválido'); return `"${s}"`; };
const leerCuerpo = (req) => new Promise((ok) => { let d = ''; req.on('data', (x) => d += x); req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { ok({}); } }); });
const responder = (res, st, obj, extra = {}) => { res.writeHead(st, { 'content-type': 'application/json', ...extra }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
const errPg = (e) => ({ code: e.code || 'XX000', message: e.message, details: null, hint: null });

async function tabla(req, res, url, uid) {
  const nombre = url.pathname.split('/').pop();
  const params = [], where = [];
  let orden = '', limite = '', desp = '';
  for (const [k, v] of url.searchParams) {
    if (k === 'select') continue;
    if (k === 'order') { orden = ' order by ' + v.split(',').map((t) => { const [c, d] = t.split('.'); return `${ident(c)} ${d === 'desc' ? 'desc' : 'asc'}`; }).join(', '); continue; }
    if (k === 'limit') { limite = ` limit ${Number(v) | 0}`; continue; }
    if (k === 'offset') { desp = ` offset ${Number(v) | 0}`; continue; }
    const neg = /^not\.in\.(.*)$/s.exec(v);
    if (neg) { params.push(neg[1].replace(/^\(|\)$/g, '').split(',')); where.push(`not (${ident(k)}::text = any($${params.length}::text[]))`); continue; }
    const il = /^ilike\.(.*)$/s.exec(v);
    if (il) { params.push(il[1]); where.push(`${ident(k)} ilike $${params.length}`); continue; }
    const m = /^(eq|gte|lte|gt|lt|neq|in|is)\.(.*)$/s.exec(v); if (!m) throw new Error('filtro no soportado: ' + k + '=' + v);
    const op = { eq: '=', gte: '>=', lte: '<=', gt: '>', lt: '<', neq: '<>' }[m[1]];
    if (m[1] === 'in') { const vals = m[2].replace(/^\(|\)$/g, '').split(','); params.push(vals); where.push(`${ident(k)}::text = any($${params.length}::text[])`); }
    else if (m[1] === 'is') where.push(`${ident(k)} is ${m[2] === 'null' ? 'null' : m[2]}`);
    else { params.push(m[2]); where.push(`${ident(k)}::text ${op === '=' || op === '<>' ? op : op} $${params.length}`.replace(/::text( [<>]=?) /, '$1 ')); }
  }
  const sql = `select * from public.${ident(nombre)}${where.length ? ' where ' + where.join(' and ') : ''}${orden}${limite}${desp}`;
  const r = await como(uid, (c) => c.query(sql, params));
  responder(res, 200, r.rows);
}
async function rpc(req, res, url, uid) {
  const fn = url.pathname.split('/').pop(), args = await leerCuerpo(req), claves = Object.keys(args);
  const meta = (await pool.query("select proretset, prorettype::regtype::text t from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname=$1", [fn])).rows[0];
  if (!meta) return responder(res, 404, { code: 'PGRST202', message: 'función no encontrada' });
  const llamada = `public.${ident(fn)}(${claves.map((k, i) => `${ident(k)} => $${i + 1}`).join(', ')})`;
  const vals = claves.map((k) => args[k]);
  const r = await como(uid, (c) => c.query(meta.proretset ? `select to_jsonb(t) j from ${llamada} t` : meta.t === 'void' ? `select ${llamada}` : `select to_jsonb(${llamada}) j`, vals));
  if (meta.proretset) return responder(res, 200, r.rows.map((x) => x.j));
  if (meta.t === 'void') return responder(res, 204);
  responder(res, 200, r.rows[0]?.j ?? null);
}

// ---- Funciones de servidor de PRUEBA ----
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
async function funcLogin(b, res) {
  if (b.accion === 'buscar') {
    const q = norm(String(b.q || '')); if (q.length < 1) return responder(res, 200, { coincidencias: [] });
    const r = await pool.query("select nombre from perfiles where rol='proveedor' and activo order by nombre");
    return responder(res, 200, { coincidencias: r.rows.map((x) => x.nombre).filter((n) => norm(n).includes(q)).slice(0, 8) });
  }
  const r = b.tipo === 'personal'
    ? await pool.query("select id, activo from perfiles where rol<>'proveedor' and lower(correo_contacto)=lower($1)", [String(b.usuario || '').trim()])
    : await pool.query("select id, activo from perfiles where rol='proveedor' and lower(btrim(nombre))=lower(btrim($1))", [String(b.usuario || '')]);
  const p = r.rows[0];
  if (!p || !p.activo || passwords.get(p.id) !== b.password) return responder(res, 401, { error: 'Usuario o contraseña incorrectos.' });
  responder(res, 200, sesion(p.id));
}
const pwd = () => 'Tmp' + randomUUID().slice(0, 8) + '9a';
async function funcAdmin(b, res, uid) {
  if (!uid) return responder(res, 401, { error: 'Sin sesión.' });
  const rpcComo = (fn, args) => como(uid, (c) => c.query(`select to_jsonb(x) j from public.${fn}(${Object.keys(args).map((k, i) => `${ident(k)} => $${i + 1}`).join(',')}) x`, Object.values(args)));
  const crear = async (d) => {
    const id = randomUUID(); const password = pwd();
    await pool.query('insert into auth.users(id,email) values ($1,$2)', [id, `${id}@x.invalid`]);
    try { await rpcComo('admin_registrar_perfil', { p_id: id, p_rol: d.rol, p_nombre: d.nombre, p_tipo: d.rol === 'proveedor' ? d.tipo : null, p_correo: d.correo || null, p_telefono: d.telefono || null }); }
    catch (e) { await pool.query('delete from auth.users where id=$1', [id]); throw e; }
    passwords.set(id, password); return { id, password_temporal: password, nombre: d.nombre, tipo: d.tipo };
  };
  try {
    if (b.accion === 'crear') return responder(res, 200, await crear(b));
    if (b.accion === 'importar') {
      const resultados = [];
      for (const f of b.filas) { try { const r = await crear({ ...f, rol: 'proveedor' }); resultados.push({ ok: true, nombre: f.nombre, tipo: f.tipo, password_temporal: r.password_temporal }); } catch (e) { resultados.push({ ok: false, nombre: f.nombre, error: e.code === 'P0001' ? e.message : 'No se pudo crear.' }); } }
      return responder(res, 200, { resultados });
    }
    if (b.accion === 'reiniciar_password') { const password = pwd(); passwords.set(b.id, password); await como(uid, (c) => c.query('select public.admin_actualizar_perfil(p_id => $1, p_forzar_cambio_password => true)', [b.id])); return responder(res, 200, { password_temporal: password }); }
    if (b.accion === 'activar') { await como(uid, (c) => c.query('select public.admin_actualizar_perfil(p_id => $1, p_activo => $2)', [b.id, b.activo])); return responder(res, 200, { ok: true }); }
  } catch (e) { return responder(res, 400, { error: e.code === 'P0001' ? e.message : 'No se pudo completar.' }); }
  responder(res, 400, { error: 'Acción no válida.' });
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
export const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'OPTIONS') return responder(res, 204);
    // Las pruebas NUNCA deben tocar el proyecto real: se sirve una configuración que apunta a este simulador.
    if (url.pathname === '/config.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end("window.CITAS_CONFIG = { SUPABASE_URL: 'http://localhost:54400', SUPABASE_KEY: 'clave-de-prueba' };"); }
    if (url.pathname.startsWith('/rest/v1/rpc/')) return await rpc(req, res, url, uidDe(req));
    if (url.pathname.startsWith('/rest/v1/')) return await tabla(req, res, url, uidDe(req));
    if (url.pathname === '/functions/v1/login') return await funcLogin(await leerCuerpo(req), res);
    if (url.pathname === '/functions/v1/admin-usuarios') return await funcAdmin(await leerCuerpo(req), res, uidDe(req));
    if (url.pathname === '/auth/v1/user') {
      const uid = uidDe(req); if (!uid) return responder(res, 401, { message: 'jwt' });
      if (req.method === 'PUT') { const b = await leerCuerpo(req); if (b.password) { if (passwords.get(uid) === b.password) return responder(res, 422, { code: 'same_password', message: 'New password should be different from the old password.' }); passwords.set(uid, b.password); } }
      return responder(res, 200, { id: uid, aud: 'authenticated', role: 'authenticated', email: `${uid}@x.invalid` });
    }
    if (url.pathname === '/auth/v1/token') { const b = await leerCuerpo(req); const uid = refresh.get(b.refresh_token); return uid ? responder(res, 200, sesion(uid)) : responder(res, 400, { message: 'refresh inválido' }); }
    if (url.pathname === '/auth/v1/logout') return responder(res, 204);
    // archivos estáticos
    let f = join(DIST, url.pathname === '/' ? 'index.html' : url.pathname.replace(/\.\./g, ''));
    if (!existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' http://localhost:54400 https://*.supabase.co; object-src 'none'; base-uri 'none'" }); res.end(readFileSync(f));
  } catch (e) { console.error('shim:', e.message); responder(res, e.code ? 400 : 500, errPg(e)); }
});
export const claves = { passwords };
export async function sembrar() {
  const mk = async (rol, nombre, tipo, correo, pass, cambiar = false) => {
    const id = randomUUID(); await pool.query('insert into auth.users(id,email) values ($1,$2)', [id, `${id}@x.invalid`]);
    await pool.query('insert into perfiles(id,rol,nombre,tipo,correo_contacto,debe_cambiar_password,usuario) values ($1,$2,$3,$4,$5,$6,$7)', [id, rol, nombre, tipo, correo, cambiar, rol === 'proveedor' ? null : correo.split('@')[0]]);
    passwords.set(id, pass); return id;
  };
  return { principal: await mk('admin_principal', 'Nataly Guerrero', null, 'nataly@issste.test', 'Principal-2026x'), directivo: await mk('directivo', 'Dir Uno', null, 'dir@issste.test', 'Directivo-2026x'),
    prov1: await mk('proveedor', 'Galletas Ejemplo SA', 'basico', null, 'Proveedor-2026x'), prov2: await mk('proveedor', 'Lácteos del Valle', 'volumen', null, 'Proveedor-2026x'), provNuevo: await mk('proveedor', 'Nuevo Proveedor SA', 'basico', null, 'Temporal-2026x', true) };
}
async function resembrar() {
  const ya = (await pool.query('select id, nombre from perfiles')).rows;
  if (!ya.length) return sembrar();
  const pw = { 'Nataly Guerrero': 'Principal-2026x', 'Dir Uno': 'Directivo-2026x', 'Galletas Ejemplo SA': 'Proveedor-2026x', 'Lácteos del Valle': 'Proveedor-2026x', 'Nuevo Proveedor SA': 'Temporal-2026x' };
  for (const r of ya) if (pw[r.nombre]) passwords.set(r.id, pw[r.nombre]);
}
if (process.argv[1] === new URL(import.meta.url).pathname) { await resembrar(); servidor.listen(54400, () => console.log('shim en :54400')); }
