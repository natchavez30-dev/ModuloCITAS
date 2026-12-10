// Empaqueta TODA la interfaz en un solo archivo (Index.html) para pegarlo en Apps Script.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const redirigirApi = {
  name: 'api-apps-script',
  setup(b) {
    b.onResolve({ filter: /(^|\/)api\.js$/ }, (a) => ({ path: resolve('src/api_gas.js') }));
    b.onResolve({ filter: /(^|\/)documentos\.js$/ }, (a) => ({ path: resolve('src/documentos_gas.js') }));
  },
};
const r = await build({ entryPoints: ['src/main.js'], bundle: true, minify: true, format: 'iife', target: 'es2019', write: false, legalComments: 'none', charset: 'ascii', supported: { 'template-literal': false }, plugins: [redirigirApi] });
let js = r.outputFiles[0].text;
const b64 = (f) => 'data:image/png;base64,' + readFileSync(f).toString('base64');
js = js.replaceAll('"logo.png"', JSON.stringify(b64('public/logo.png'))).replaceAll("'logo.png'", JSON.stringify(b64('public/logo.png')));
if (/emblema\.png|logo\.png/.test(js)) throw new Error('quedó una imagen sin incrustar');
js = js.replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); // todo ASCII: nada que el editor o el navegador puedan alterar
js = js.replaceAll('</script', '<\\/script');
const css = readFileSync('src/styles.css', 'utf8');
const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><title>Módulo de Citas CEDIS · SUPERISSSTE</title>
<style>${css}</style></head>
<body><div id="app"><p class="cargando">Cargando…</p></div>
<script>
/* Diagnóstico: si algo falla al arrancar, se muestra en pantalla en vez de quedarse en "Cargando…" */
(function () {
  function mostrar(txt) {
    var app = document.getElementById('app'); if (!app || app.getAttribute('data-listo')) return;
    var d = document.createElement('div'); d.style.cssText = 'font:14px system-ui;padding:16px;max-width:640px;margin:20px auto;background:#fff;border:2px solid #9d2449;border-radius:10px';
    d.textContent = 'No se pudo iniciar el sistema.\\n\\n' + txt; d.style.whiteSpace = 'pre-wrap'; app.innerHTML = ''; app.appendChild(d);
  }
  window.__diag = function () {
    var g = typeof google !== 'undefined' && google.script && google.script.run ? 'sí' : 'NO';
    var ss; try { sessionStorage.setItem('x', '1'); sessionStorage.removeItem('x'); ss = 'sí'; } catch (e) { ss = 'NO (' + e.name + ')'; }
    return 'google.script.run disponible: ' + g + '\\nalmacenamiento de sesión: ' + ss + '\\nnavegador: ' + navigator.userAgent;
  };
  window.addEventListener('error', function (e) { mostrar('Error: ' + e.message + (e.lineno ? ' (línea ' + e.lineno + ')' : '') + '\\n\\n' + window.__diag()); });
  window.addEventListener('unhandledrejection', function (e) { mostrar('Error: ' + (e.reason && e.reason.message || e.reason) + '\\n\\n' + window.__diag()); });
  setTimeout(function () { var a = document.getElementById('app'); if (a && !a.querySelector('form, .cabecera, .tarjeta')) mostrar('El sistema tardó demasiado en arrancar.\\n\\n' + window.__diag()); }, 10000);
})();
</script>
<noscript><p class="cargando">Este sistema necesita JavaScript activado.</p></noscript>
<script>${js}</script></body></html>`;
mkdirSync('../appsscript', { recursive: true });
writeFileSync('../appsscript/Index.html', html);
console.log(`Index.html generado (${Math.round(html.length / 1024)} KB)`);
