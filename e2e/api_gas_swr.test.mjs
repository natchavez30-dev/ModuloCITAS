import test from 'node:test';
import assert from 'node:assert/strict';

// Navegador y servidor falsos: cuenta las llamadas y deja cambiar lo que responde el "servidor".
let llamadas = [], datosCitas = [{ id: 1 }], eventos = [], reloj = 1_000_000;
const real = Date.now; Date.now = () => reloj;
const et = new EventTarget();
globalThis.window = { addEventListener: (...a) => et.addEventListener(...a), removeEventListener: (...a) => et.removeEventListener(...a), dispatchEvent: (e) => et.dispatchEvent(e), setTimeout, clearTimeout };
globalThis.CustomEvent = class extends Event { constructor(t, o) { super(t); this.detail = o && o.detail; } };
window.google = { script: { run: { withSuccessHandler(ok) { return { withFailureHandler() { return { api(token, nombre, args) {
  llamadas.push(nombre);
  const una = (n) => (n === 'leer:citas' ? { ok: true, data: datosCitas } : n === 'leer:bloqueos' ? { ok: true, data: [] } : n === 'leer:listaPerfiles' ? { ok: true, data: [] } : { ok: true, data: [] });
  setTimeout(() => ok(nombre === 'lote' ? { ok: true, t: 5, data: args.llamadas.map((c) => una(c.nombre)) } : { ...una(nombre), t: 5 }), 1);
} }; } }; } } } };
et.addEventListener('datos-nuevos', (e) => eventos.push(e.detail.texto));
const api = await import('../web/src/api_gas.js');
const espera = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('lecturas: frescas no llaman; rancias se muestran al instante, se renuevan por detrás y avisan solo si cambió', async () => {
  api.nuevaPantalla();
  const a = await api.citasRango('2026-11-23', '2026-11-27'); assert.deepEqual(a, [{ id: 1 }]); assert.equal(llamadas.length, 1);
  await api.citasRango('2026-11-23', '2026-11-27'); assert.equal(llamadas.length, 1, 'fresca: sin llamada');
  reloj += 30_000;                                                   // pasa de "fresco" (15 s) pero no de "rancio" (90 s)
  const b = await api.citasRango('2026-11-23', '2026-11-27'); assert.deepEqual(b, [{ id: 1 }], 'devuelve lo guardado al instante');
  await espera(); assert.equal(llamadas.length, 2, 'y renueva por detrás'); assert.equal(eventos.length, 0, 'sin cambios: sin aviso');
  reloj += 30_000; datosCitas = [{ id: 1 }, { id: 2 }];
  const c = await api.citasRango('2026-11-23', '2026-11-27'); assert.deepEqual(c, [{ id: 1 }], 'todavía lo anterior');
  await espera(450); assert.deepEqual(eventos, ['1 cita nueva'], 'cambió: avisa una vez y dice qué');
  const d = await api.citasRango('2026-11-23', '2026-11-27'); assert.deepEqual(d, [{ id: 1 }, { id: 2 }], 'ya con lo nuevo');
  reloj += 200_000; datosCitas = [{ id: 9 }];                        // pasa de "rancio": espera al servidor
  assert.deepEqual(await api.citasRango('2026-11-23', '2026-11-27'), [{ id: 9 }]);
});

test('un cambio en datos que la pantalla actual no usa no avisa; escribir vacía la caché; vistaAgenda usa una sola llamada', async () => {
  llamadas = []; eventos = []; api.invalidar(); api.nuevaPantalla();
  await api.vistaAgenda('2026-11-23', '2026-11-27'); assert.deepEqual(llamadas, ['lote']);
  await api.vistaAgenda('2026-11-23', '2026-11-27'); assert.equal(llamadas.length, 1);
  api.nuevaPantalla();                                               // otra pantalla: ya no le importan esas lecturas
  reloj += 30_000; datosCitas = [{ id: 77 }];
  await api.precargar && null;
  await api.listaPerfiles(); await espera();
  assert.equal(eventos.length, 0);
  await api.rpc('agendar_cita', {}); const antes = llamadas.length;
  await api.citasRango('2026-11-23', '2026-11-27'); assert.ok(llamadas.length > antes, 'tras escribir se vuelve a pedir');
});
test.after(() => { Date.now = real; });

test('solo avisa de citas nuevas y solicitudes nuevas; modificaciones, cancelaciones, usuarios y bloqueos no avisan', async () => {
  llamadas = []; eventos = []; api.invalidar(); datosCitas = [{ id: 1, estado: 'confirmada' }, { id: 2, estado: 'confirmada' }];
  api.nuevaPantalla();
  await api.citasRango('a', 'b'); await api.listaPerfiles();
  reloj += 30_000; datosCitas = [{ id: 1, estado: 'cancelada' }, { id: 2, estado: 'confirmada' }];      // una se canceló: no avisa
  await api.citasRango('a', 'b'); await espera(450); assert.deepEqual(eventos, []);
  reloj += 30_000; datosCitas = [{ id: 1, estado: 'cancelada' }, { id: 2, estado: 'confirmada' }, { id: 3, estado: 'confirmada' }, { id: 4, estado: 'confirmada' }];
  await api.citasRango('a', 'b'); await espera(450); assert.deepEqual(eventos, ['2 citas nuevas']);
});
test('solicitudes de cambio nuevas avisan; resolver una no', async () => {
  llamadas = []; eventos = []; api.invalidar(); api.nuevaPantalla();
  const ant = window.google.script.run; let sols = [{ id: 's1', estado: 'pendiente' }];
  window.google.script.run = { withSuccessHandler(ok) { return { withFailureHandler() { return { api(t, n) { setTimeout(() => ok({ ok: true, t: 1, data: n === 'leer:solicitudes' ? sols : [] }), 1); } }; } }; } };
  await api.solicitudes();
  reloj += 40_000; sols = [{ id: 's1', estado: 'atendida' }];                                         // se resolvió: no avisa
  await api.solicitudes(); await espera(450); assert.deepEqual(eventos, []);
  reloj += 40_000; sols = [{ id: 's2', estado: 'pendiente' }, { id: 's1', estado: 'atendida' }];
  await api.solicitudes(); await espera(450); assert.deepEqual(eventos, ['1 solicitud de cambio nueva']);
  window.google.script.run = ant;
});
