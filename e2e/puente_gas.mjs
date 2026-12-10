// Sirve Index.html (versión Apps Script) y conecta google.script.run con el servidor simulado. Solo para pruebas locales.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { crearEntorno } from '../appsscript/prueba/simulador.mjs';

const E = crearEntorno({ ahora: new Date().toISOString() });
E.instalar();
const J = (x) => JSON.parse(JSON.stringify(x));
const pr = E.crearPrincipal('Nataly Guerrero', 'nataly.guerrero', 'nataly@issste.test');
const tp = J(E.llamar(null, 'entrar', { tipo: 'personal', usuario: pr.usuario, password: pr.password })).data.token;
J(E.llamar(tp, 'cambiar_password', { nueva: 'Principal-2026x' }));
const tok = J(E.llamar(null, 'entrar', { tipo: 'personal', usuario: pr.usuario, password: 'Principal-2026x' })).data.token;
const crear = (rol, nombre, tipo, correo, extra = {}) => J(E.llamar(tok, 'admin:crear', { rol, nombre, tipo, correo, ...extra })).data;
const activar = (tipo, usuario, temp, pass) => { const t = J(E.llamar(null, 'entrar', { tipo, usuario, password: temp })).data.token; J(E.llamar(t, 'cambiar_password', { nueva: pass })); };
const d = crear('directivo', 'Dir Uno', null, null, { usuario: 'dir.uno' }); activar('personal', 'dir.uno', d.password_temporal, 'Directivo-2026x');
for (const [n, t] of [['Galletas Ejemplo SA', 'basico'], ['Lácteos del Valle', 'volumen']]) { const u = crear('proveedor', n, t, null, { num_prov: n.startsWith('G') ? '1001' : '1002', comprador: 'Juan Pérez', tipo_entrega: 'Directa' }); activar('proveedor', n, u.password_temporal, 'Proveedor-2026x'); }
const nuevo = crear('proveedor', 'Nuevo Proveedor SA', 'basico');

const html = readFileSync(new URL('../appsscript/Index.html', import.meta.url), 'utf8');
const cuerpo = (req) => new Promise((ok) => { let s = ''; req.on('data', (x) => s += x); req.on('end', () => ok(s ? JSON.parse(s) : {})); });
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/gas') { const b = await cuerpo(req); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(J(E.llamar(b.token, b.nombre, b.args)))); }
  if (url.pathname === '/__creds') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ nuevo: nuevo.password_temporal })); }
  if (url.pathname === '/__cita_a_hoy') {
    const h = E.hojas.get('Citas'); const hoy = new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);
    h.datos.forEach((f, i) => { if (i > 0 && f && f[5] === url.searchParams.get('pedido')) f[2] = hoy; }); E.editado();
    res.writeHead(200); return res.end('ok');
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html);
}).listen(54500, () => console.log('puente en :54500'));
