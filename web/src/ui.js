// Ayudantes de interfaz. IMPORTANTE: nunca se usa innerHTML con datos: todo se inserta como texto,
// así un nombre de proveedor malicioso no puede ejecutar código (XSS).
export function h(tag, attrs, ...hijos) {
  const el = document.createElement(tag);
  let valor;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.length > 2 && k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'string') {
      // La política de seguridad del sitio bloquea style="..." en el HTML; por CSSOM sí se permite.
      for (const par of v.split(';')) { const i = par.indexOf(':'); if (i > 0) el.style.setProperty(par.slice(0, i).trim(), par.slice(i + 1).trim()); }
    }
    else if (k === 'value') valor = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'required') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of hijos.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  if (valor !== undefined) el.value = valor; // después de crear las opciones de un <select>
  return el;
}
export const vaciar = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
// Vacía el contenedor y pone los hijos (acepta listas anidadas y omite null/false, a diferencia de append nativo)
export function llenar(el, ...hijos) {
  vaciar(el);
  for (const c of hijos.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// ---------- Avisos ----------
let zonaAvisos;
export function aviso(texto, tipo = 'ok') {
  if (!zonaAvisos) {
    zonaAvisos = h('div', { class: 'avisos', role: 'status', 'aria-live': 'polite' });
    document.body.append(zonaAvisos);
  }
  const el = h('div', { class: `aviso aviso-${tipo}` }, texto);
  zonaAvisos.append(el);
  setTimeout(() => el.remove(), tipo === 'error' ? 7000 : 3500);
}

// ---------- Ventanas (modales) ----------
// acciones: [{ texto, clase, onClick({cerrar}) }]. Si onClick devuelve false o lanza error, la ventana sigue abierta.
export function modal({ titulo, cuerpo, acciones = [], ancho = false }) {
  const previo = document.activeElement;
  let cerrado = false;
  const fondo = h('div', { class: 'modal-fondo' });
  const cerrar = () => {
    if (cerrado) return;
    cerrado = true; fondo.remove(); document.removeEventListener('keydown', alTeclear);
    if (previo && previo.focus) previo.focus();
  };
  const alTeclear = (e) => { if (e.key === 'Escape') cerrar(); };
  const botones = acciones.map((a) => {
    const b = h('button', { type: 'button', class: a.clase || 'btn' }, a.texto);
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        const r = await a.onClick?.({ cerrar, boton: b });
        if (r !== false && a.cierra !== false) cerrar();
      } catch (e) { aviso(e.message || 'Ocurrió un error.', 'error'); }
      finally { b.disabled = false; }
    });
    return b;
  });
  const caja = h('div', { class: `modal${ancho ? ' modal-ancho' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': titulo },
    h('h2', { class: 'modal-titulo' }, titulo), h('div', { class: 'modal-cuerpo' }, cuerpo),
    botones.length ? h('div', { class: 'modal-acciones' }, botones) : null);
  fondo.append(caja);
  fondo.addEventListener('mousedown', (e) => { if (e.target === fondo) cerrar(); });
  document.addEventListener('keydown', alTeclear);
  document.body.append(fondo);
  const foco = caja.querySelector('input, select, textarea') || caja.querySelector('button');
  if (foco) foco.focus();
  return { cerrar, caja };
}

export function confirmar(mensaje, { si = 'Aceptar', no = 'Cancelar', peligro = false, detalle = null } = {}) {
  return new Promise((resolve) => {
    let respondida = false;
    const fin = (v) => { if (!respondida) { respondida = true; resolve(v); } };
    const m = modal({
      titulo: 'Confirmar', cuerpo: [h('p', {}, mensaje), detalle ? h('p', { class: 'texto-suave' }, detalle) : null],
      acciones: [
        { texto: no, clase: 'btn btn-sec', onClick: () => fin(false) },
        { texto: si, clase: peligro ? 'btn btn-peligro' : 'btn', onClick: () => fin(true) },
      ],
    });
    new MutationObserver((_, o) => { if (!document.body.contains(m.caja)) { fin(false); o.disconnect(); } }).observe(document.body, { childList: true, subtree: true });
  });
}

// ---------- Formularios ----------
export function campo(etiqueta, control, ayuda) {
  const id = control.id || (control.id = 'c' + Math.random().toString(36).slice(2, 9));
  return h('div', { class: 'campo' }, h('label', { for: id }, etiqueta), control, ayuda ? h('small', { class: 'texto-suave' }, ayuda) : null);
}
export const entrada = (attrs = {}) => h('input', { type: 'text', autocomplete: 'off', ...attrs });
export const seleccion = (opciones, valor, attrs = {}) =>
  h('select', { ...attrs, value: valor }, opciones.map(([v, t]) => h('option', { value: v }, t)));

export function chip(texto, clase = '') { return h('span', { class: `chip ${clase}`.trim() }, texto); }

// Ejecuta una acción mostrando "cargando" en el botón y avisos de error
export async function conCarga(boton, fn) {
  if (boton) boton.disabled = true;
  try { return await fn(); }
  catch (e) { aviso(e.message || 'Ocurrió un error.', 'error'); }
  finally { if (boton) boton.disabled = false; }
}

// ---------- Descargas ----------
// Las celdas que empiezan con = + - @ se neutralizan (evita inyección de fórmulas al abrir en Excel)
export function celdaCSV(v) {
  let t = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return `"${t.replace(/"/g, '""')}"`;
}
export function descargarCSV(nombre, filas) {
  const texto = '﻿' + filas.map((f) => f.map(celdaCSV).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' }));
  const a = h('a', { href: url, download: nombre });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export async function copiar(texto) {
  try { await navigator.clipboard.writeText(texto); aviso('Copiado'); return; } catch { /* intenta el método antiguo */ }
  // Respaldo (por ejemplo dentro de Apps Script, donde el portapapeles moderno puede estar bloqueado)
  const t = h('textarea', { style: 'position:fixed;left:-9999px;top:0', 'aria-hidden': 'true' }); t.value = texto;
  document.body.append(t); t.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
  t.remove();
  aviso(ok ? 'Copiado' : 'No se pudo copiar. Selecciona el texto y cópialo manualmente.', ok ? 'ok' : 'error');
}

// ---------- Validación de contraseñas ----------
export function validarPassword(p, nombre = '') {
  if (p.length < 10) return 'La contraseña debe tener al menos 10 caracteres.';
  if (!/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/[0-9]/.test(p)) return 'Usa mayúsculas, minúsculas y números.';
  if (/^(.)\1+$/.test(p)) return 'La contraseña es demasiado simple.';
  if (/(password|contraseña|contrasena|12345678|qwerty|abcdefgh)/i.test(p)) return 'La contraseña es demasiado común.';
  const n = nombre.trim().toLowerCase();
  if (n.length >= 4 && p.toLowerCase().includes(n)) return 'La contraseña no debe contener tu nombre.';
  return null;
}

// ---------- Correo ----------
export function enlacesCorreo({ para = '', asunto, cuerpo }) {
  const q = `subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(cuerpo)}`;
  return {
    mailto: `mailto:${encodeURIComponent(para)}?${q}`,
    // Correo institucional (Outlook Web del SUPERISSSTE)
    outlook: `https://mail.superissste.gob.mx/owa/?ae=Item&a=New&t=IPM.Note&to=${encodeURIComponent(para)}&${q}`,
  };
}

// ---------- Iconos (SVG propios, dibujados con createElementNS: sin innerHTML) ----------
const ICONOS = {
  agenda: [['rect', { x: 3, y: 4, width: 18, height: 18, rx: 2 }], ['path', { d: 'M16 2v4M8 2v4M3 10h18' }]],
  agendar: [['rect', { x: 3, y: 4, width: 18, height: 18, rx: 2 }], ['path', { d: 'M16 2v4M8 2v4M3 10h18M12 13v6M9 16h6' }]],
  'mis-citas': [['path', { d: 'M9 11l3 3L22 4' }], ['path', { d: 'M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11' }]],
  solicitudes: [['path', { d: 'M22 12h-6l-2 3h-4l-2-3H2' }], ['path', { d: 'M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z' }]],
  usuarios: [['path', { d: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2' }], ['circle', { cx: 9, cy: 7, r: 4 }], ['path', { d: 'M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75' }]],
  bitacora: [['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }], ['path', { d: 'M14 2v6h6M16 13H8M16 17H8M10 9H8' }]],
  reportes: [['path', { d: 'M18 20V10M12 20V4M6 20v-6' }]],
  configuracion: [['path', { d: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6' }]],
  actualizar: [['path', { d: 'M23 4v6h-6M1 20v-6h6' }], ['path', { d: 'M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15' }]],
  flecha: [['path', { d: 'M6 9l6 6 6-6' }]],
  salir: [['path', { d: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9' }]],
  editar: [['path', { d: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z' }]],
  llave: [['circle', { cx: 7.5, cy: 15.5, r: 4.5 }], ['path', { d: 'M10.7 12.3L21 2M16 7l3 3' }]],
  desactivar: [['circle', { cx: 12, cy: 12, r: 10 }], ['path', { d: 'M4.9 4.9l14.2 14.2' }]],
  activar: [['path', { d: 'M22 11.08V12a10 10 0 1 1-5.93-9.14' }], ['path', { d: 'M22 4L12 14.01l-3-3' }]],
};
export function icono(nombre, tam = 20) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ width: tam, height: tam, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'icono' })) svg.setAttribute(k, v);
  for (const [tag, attrs] of ICONOS[nombre] || []) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    svg.append(e);
  }
  return svg;
}

// ---------- Menú desplegable flotante ----------
// Se dibuja fuera de la tabla (position: fixed) para que no lo recorte el scroll de la tabla.
// items: [{ texto, icono, onClick, peligro }] o { info: 'texto' } para una línea informativa.
let menuAbierto = null;
export function cerrarMenu() { if (menuAbierto) menuAbierto.cerrar(); }
export function abrirMenu(boton, items, { alinear = 'derecha' } = {}) {
  cerrarMenu();
  const caja = h('div', { class: 'menu-flotante', role: 'menu' });
  const acciones = [];
  for (const it of items) {
    if (it.info) { caja.append(h('div', { class: 'menu-info' }, it.info)); continue; }
    const b = h('button', { type: 'button', role: 'menuitem', class: `menu-item${it.peligro ? ' peligro' : ''}` }, it.icono ? icono(it.icono, 18) : null, h('span', {}, it.texto));
    b.addEventListener('click', () => { cerrarMenu(); it.onClick(); });
    caja.append(b); acciones.push(b);
  }
  document.body.append(caja);
  const r = boton.getBoundingClientRect(), w = caja.offsetWidth, alto = caja.offsetHeight;
  let izq = alinear === 'derecha' ? r.right - w : r.left;
  izq = Math.max(8, Math.min(izq, window.innerWidth - w - 8));
  let arriba = r.bottom + 6; if (arriba + alto > window.innerHeight - 8) arriba = Math.max(8, r.top - alto - 6);
  caja.style.left = `${izq}px`; caja.style.top = `${arriba}px`;
  boton.setAttribute('aria-expanded', 'true');
  const fuera = (e) => { if (!caja.contains(e.target) && !boton.contains(e.target)) cerrar(); };
  const tecla = (e) => {
    if (e.key === 'Escape') { cerrar(); boton.focus(); return; }
    if (e.key === 'Tab') { cerrar(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); const i = acciones.indexOf(document.activeElement);
      acciones[(i + (e.key === 'ArrowDown' ? 1 : -1) + acciones.length) % acciones.length].focus();
    }
  };
  const mover = () => cerrar();
  function cerrar() {
    caja.remove(); boton.setAttribute('aria-expanded', 'false'); menuAbierto = null;
    document.removeEventListener('pointerdown', fuera, true); document.removeEventListener('keydown', tecla, true);
    window.removeEventListener('scroll', mover, true); window.removeEventListener('resize', mover);
  }
  document.addEventListener('pointerdown', fuera, true); document.addEventListener('keydown', tecla, true);
  window.addEventListener('scroll', mover, true); window.addEventListener('resize', mover);
  menuAbierto = { cerrar };
  if (acciones[0]) acciones[0].focus();
}
// Botón "Acciones ▾" con su menú
export function menuAcciones(texto, items) {
  const b = h('button', { type: 'button', class: 'btn btn-sec btn-menu', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, texto, icono('flecha', 16));
  b.addEventListener('click', () => { if (b.getAttribute('aria-expanded') === 'true') cerrarMenu(); else abrirMenu(b, items); });
  return b;
}
export const iniciales = (nombre) => String(nombre || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';

// ---- Piezas visuales compartidas (secciones con color y bloque de fecha) ----
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export function bloqueFecha(fecha) {
  const [, mm, dd] = String(fecha).split('-').map(Number);
  return h('div', { class: 'cita-fecha', 'aria-hidden': 'true' }, h('span', { class: 'cita-dia' }, String(dd)), h('span', { class: 'cita-mes' }, MESES_CORTOS[mm - 1] ?? ''));
}
export const seccion = (clase, titulo, n, ayuda, contenido) => h('section', { class: `seccion-citas seccion-${clase}` },
  h('h2', { class: 'seccion-titulo' }, titulo, h('span', { class: 'seccion-cuenta' }, String(n))), ayuda ? h('p', { class: 'texto-suave seccion-ayuda' }, ayuda) : null, contenido);
