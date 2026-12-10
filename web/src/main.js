import { h, vaciar, aviso, llenar, icono, abrirMenu, cerrarMenu, iniciales } from './ui.js';
import * as api from './api.js';
import { vistaLogin } from './views/login.js';
import { vistaCambiarPassword } from './views/password.js';
import { vistaAgendar, vistaMisCitas } from './views/proveedor.js';
import { vistaAgenda } from './views/agenda.js';
import { vistaSolicitudes } from './views/solicitudes.js';
import { vistaUsuarios } from './views/usuarios.js';
import { vistaBitacora } from './views/bitacora.js';
import { vistaReportes } from './views/reportes.js';
import { vistaConfig } from './views/config.js';

const raiz = document.getElementById('app');
const ETQ_ROL = { admin_principal: 'Administrador principal', admin: 'Administrador', directivo: 'Personal ISSSTE', proveedor: 'Proveedor' };
let ctx = null, alCambiarHash = null, alDatosNuevos = null, alTiempo = null, relojRenovar = null;

// [ruta, texto del menú, pantalla, icono, línea pequeña de arriba, título de la página]
function menuPara(rol) {
  if (rol === 'proveedor') return [['agendar', 'Agendar cita', vistaAgendar, 'agendar', 'Entrega de mercancía en el CEDIS', 'Agendar cita'], ['mis-citas', 'Mis citas', vistaMisCitas, 'mis-citas', 'Seguimiento de tus entregas', 'Mis citas']];
  const m = [['agenda', 'Agenda', vistaAgenda, 'agenda', 'Agenda semanal de entregas', 'Agenda del CEDIS'],
    ['solicitudes', 'Solicitudes', vistaSolicitudes, 'solicitudes', 'Cambios de fecha que piden los proveedores', 'Solicitudes'],
    ['usuarios', 'Usuarios', vistaUsuarios, 'usuarios', 'Catálogo y accesos', 'Usuarios'],
    ['bitacora', 'Bitácora', vistaBitacora, 'bitacora', 'Registro de movimientos', 'Bitácora de cambios'],
    ['reportes', 'Reportes', vistaReportes, 'reportes', 'Entregas por proveedor', 'Reportes']];
  if (rol === 'admin_principal') m.push(['configuracion', 'Configuración', vistaConfig, 'configuracion', 'Cupos, horarios y reglas', 'Configuración']);
  return m;
}

function detenerInactividad() {
  if (alCambiarHash) window.removeEventListener('hashchange', alCambiarHash);
  alCambiarHash = null;
  if (alDatosNuevos) window.removeEventListener('datos-nuevos', alDatosNuevos);
  if (alTiempo) window.removeEventListener('tiempo-servidor', alTiempo);
  alDatosNuevos = alTiempo = null; clearInterval(relojRenovar);
}

async function salir(mensaje) {
  detenerInactividad(); ctx = null;
  document.getElementById('comprobante')?.remove();
  try { await api.cerrarSesion(); } catch { /* sin conexión: igual se limpia la pantalla */ }
  mostrarLogin(mensaje);
}
function mostrarLogin(mensaje) {
  vistaLogin(raiz, { mensaje, alEntrar: () => arrancar() });
}

async function arrancar() {
  if (!api.configurado) {
    llenar(raiz, h('div', { class: 'pantalla-login' }, h('div', { class: 'tarjeta tarjeta-login' }, h('h1', {}, 'Falta configurar el sistema'),
      h('p', {}, 'No se encontró la conexión con la base de datos. Revisa el archivo config.js.'))));
    return;
  }
  let inicio;
  try { inicio = await api.inicio(); } catch { inicio = null; }
  const perfil = inicio && inicio.perfil;
  if (!perfil) { mostrarLogin(); return; }
  if (!perfil.activo) { await salir('Tu usuario está desactivado. Comunícate con el CEDIS.'); return; }
  if (perfil.debe_cambiar_password) {
    vistaCambiarPassword(raiz, { perfil, alSalir: () => salir(), alTerminar: () => arrancar() });
    return;
  }
  const rol = perfil.rol;
  ctx = { perfil, rol, config: inicio.config, pendientes: inicio.pendientes || 0, esAdmin: rol === 'admin' || rol === 'admin_principal', esPrincipal: rol === 'admin_principal', esDirectivo: rol === 'directivo' };
  montarCascaron();
}

const horaLocal = () => new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Mexico_City' });

function montarCascaron() {
  const menu = menuPara(ctx.rol);
  const insignias = new Map();
  const enlaces = menu.map(([ruta, texto, , ic]) => {
    const ins = h('span', { class: 'insignia', hidden: true });
    insignias.set(ruta, ins);
    const a = h('a', { href: `#/${ruta}`, class: 'menu-enlace' }, icono(ic, 18), h('span', {}, texto), ins);
    a.dataset.ruta = ruta;
    return a;
  });
  const pon = (n) => { const ins = insignias.get('solicitudes'); if (ins) { ins.textContent = String(n); ins.hidden = n === 0; } };
  const lectura = h('span', { class: 'ultima-lectura' }, `Actualizado ${horaLocal()}`);
  const botonActualizar = h('button', { type: 'button', class: 'btn btn-sec btn-actualizar', title: 'Volver a pedir los datos al servidor' }, icono('actualizar', 16), h('span', {}, 'Actualizar'));
  const chipUsuario = h('button', { type: 'button', class: 'usuario-chip', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': `Cuenta de ${ctx.perfil.nombre}` },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, iniciales(ctx.perfil.nombre)),
    h('span', { class: 'usuario-datos' }, h('span', { class: 'usuario-nombre' }, ctx.perfil.nombre), h('small', {}, ETQ_ROL[ctx.rol])), icono('flecha', 16));
  chipUsuario.addEventListener('click', () => {
    if (chipUsuario.getAttribute('aria-expanded') === 'true') cerrarMenu();
    else abrirMenu(chipUsuario, [{ info: ctx.perfil.nombre }, { info: ETQ_ROL[ctx.rol] }, { texto: 'Cerrar sesión', icono: 'salir', onClick: () => salir() }]);
  });
  // En celular el botón de actualizar vive en la cabecera (la barra de abajo es solo para navegar)
  const botonActualizarCab = h('button', { type: 'button', class: 'btn-icono btn-actualizar-cab', 'aria-label': 'Actualizar', title: 'Actualizar' }, icono('actualizar', 20));
  botonActualizarCab.addEventListener('click', () => botonActualizar.click());
  const cabPagina = h('div', { class: 'pagina-cab' });
  const textoAviso = h('span', {}, 'Hay información más reciente.');
  const avisoDatos = h('div', { class: 'aviso-datos', role: 'status', hidden: true }, textoAviso,
    h('button', { type: 'button', class: 'btn btn-sec' }, 'Ver cambios'));
  const pie = h('footer', { class: 'pie-tiempos', 'aria-hidden': 'true' });
  const contenido = h('main', { class: 'contenido', id: 'contenido', tabindex: '-1' });
  llenar(raiz,
    h('header', { class: 'cabecera' },
      h('img', { src: 'logo.png', alt: 'ISSSTE · SUPERISSSTE', class: 'logo-cab' }),
      h('div', { class: 'cabecera-titulo' }, h('strong', {}, 'Módulo de Citas CEDIS'), h('span', {}, 'Abasto · Entregas de proveedores')),
      h('div', { class: 'cabecera-usuario' }, botonActualizarCab, chipUsuario)),
    h('nav', { class: 'menu', 'aria-label': 'Secciones' }, h('div', { class: 'menu-lista' }, enlaces), h('div', { class: 'menu-der' }, lectura, botonActualizar)),
    contenido, pie);

  // Cada celda guarda el título de su columna: en celular las tablas se muestran como tarjetas
  const etiquetarTablas = () => contenido.querySelectorAll('table').forEach((t) => {
    const cab = [...t.querySelectorAll('thead th')].map((x) => x.textContent.trim());
    t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => { if (cab[i] && !td.dataset.label) td.dataset.label = cab[i]; if (td.textContent.trim() === '—') td.dataset.vacio = '1'; }));
  });
  new MutationObserver(etiquetarTablas).observe(contenido, { childList: true, subtree: true });
  ctx.recargar = () => mostrarRuta();
  ctx.refrescarInsignias = async () => {
    if (ctx?.rol === 'proveedor') return;
    try { pon(await api.contarPendientes()); } catch { /* no es crítico */ }
  };
  if (ctx.rol !== 'proveedor') pon(ctx.pendientes);

  let numero = 0, precargado = false;
  const mostrarRuta = async () => {
    if (!ctx) return;
    const ruta = location.hash.replace(/^#\//, '') || menu[0][0];
    const entrada = menu.find(([r]) => r === ruta) || menu[0];
    enlaces.forEach((a) => { const act = a.dataset.ruta === entrada[0]; a.classList.toggle('activo', act); if (act) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    // Cada navegación usa un contenedor nuevo: si una pantalla lenta termina tarde, no pisa a la actual.
    const mio = ++numero;
    api.nuevaPantalla(); avisoDatos.hidden = true;
    const cont = h('div', { class: 'vista' }, h('p', { class: 'cargando' }, 'Cargando…'));
    llenar(cabPagina, h('span', { class: 'pagina-icono' }, icono(entrada[3], 26)), h('div', {}, h('p', { class: 'pagina-eyebrow' }, entrada[4]), h('h1', { class: 'pagina-titulo' }, entrada[5])));
    llenar(contenido, cabPagina, avisoDatos, cont);
    try { await entrada[2](cont, ctx); lectura.textContent = `Actualizado ${horaLocal()}`; }
    catch (e) {
      llenar(cont, h('div', { class: 'tarjeta' }, h('h2', {}, 'No se pudo cargar esta sección'), h('p', {}, e.message || 'Error inesperado.'),
        h('button', { type: 'button', class: 'btn', onClick: mostrarRuta }, 'Reintentar')));
    }
    if (mio === numero) ctx?.refrescarInsignias?.();
    if (!precargado) { precargado = true; api.precargar(ctx?.rol === 'proveedor'); }   // con la primera pantalla lista, se adelantan las demás
  };
  botonActualizar.addEventListener('click', async () => { api.invalidar(); botonActualizar.disabled = true; try { await mostrarRuta(); } finally { botonActualizar.disabled = false; } });
  avisoDatos.querySelector('button').addEventListener('click', () => mostrarRuta());
  if (alDatosNuevos) window.removeEventListener('datos-nuevos', alDatosNuevos);
  alDatosNuevos = (e) => { if (!ctx) return; const t = e.detail && e.detail.texto; textoAviso.textContent = t ? `Novedades: ${t}.` : 'Hay información más reciente.'; avisoDatos.hidden = false; };
  window.addEventListener('datos-nuevos', alDatosNuevos);
  if (alTiempo) window.removeEventListener('tiempo-servidor', alTiempo);
  alTiempo = (e) => { const d = e.detail; pie.textContent = `Última consulta (${String(d.nombre).replace('leer:', '')}): ${(d.total / 1000).toFixed(1)} s en total, ${d.servidor} ms en el servidor`; };
  window.addEventListener('tiempo-servidor', alTiempo);
  clearInterval(relojRenovar);
  if (ctx.rol !== 'proveedor') relojRenovar = setInterval(() => { if (document.visibilityState === 'visible' && ctx) api.renovarPantalla(); }, 120000);   // el personal ve los cambios de otros sin pulsar nada
  if (alCambiarHash) window.removeEventListener('hashchange', alCambiarHash);
  alCambiarHash = mostrarRuta;
  window.addEventListener('hashchange', alCambiarHash);
  if (location.hash.startsWith('#/')) mostrarRuta(); else location.hash = `#/${menu[0][0]}`; // el cambio de hash dispara mostrarRuta
}

// Si el servidor dice que la sesión venció, primero se intenta renovarla en silencio;
// solo si de verdad no se puede (p. ej. la cuenta se desactivó) se regresa al inicio de sesión.
let renovando = false;
window.addEventListener('sesion-vencida', async () => {
  if (!ctx || renovando) return;
  renovando = true;
  try {
    const { data, error } = await api.sb.auth.refreshSession();
    if (error || !data.session) await salir('Tu sesión venció. Inicia sesión de nuevo.');
    else { api.invalidar(); ctx.recargar?.(); }
  } catch { /* sin internet: se conserva la pantalla; al volver la conexión se renueva sola */ }
  finally { renovando = false; }
});
// Al volver a la pestaña (después de dejarla horas abierta) se renueva la sesión antes de pedir datos.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && ctx) api.sb.auth.getSession().catch(() => {}); });
window.addEventListener('unhandledrejection', (e) => { console.error(e.reason); });
arrancar();
