import { h, vaciar, campo, entrada } from '../ui.js';
import { buscarProveedores, entrar, calentar } from '../api.js';

export function vistaLogin(raiz, { mensaje, alEntrar }) {
  vaciar(raiz);
  let modo = 'proveedor';
  const error = h('div', { class: 'error-form', role: 'alert' }, mensaje || '');

  // ---- Campo de proveedor con buscador ----
  const usuarioProv = entrada({ id: 'usuario-prov', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'sugerencias', placeholder: 'Empieza a escribir el nombre de tu empresa', maxlength: 160, autocapitalize: 'none', spellcheck: 'false' });
  const sugerencias = h('ul', { id: 'sugerencias', class: 'sugerencias', role: 'listbox', hidden: true });
  let opciones = [], activo = -1, contador = 0, temporizador;
  const cerrarLista = () => { sugerencias.hidden = true; usuarioProv.setAttribute('aria-expanded', 'false'); activo = -1; };
  const elegir = (nombre) => { usuarioProv.value = nombre; cerrarLista(); passInput.focus(); };
  const pintar = () => {
    vaciar(sugerencias);
    opciones.forEach((o, i) => {
      const li = h('li', { role: 'option', class: i === activo ? 'activa' : '', 'aria-selected': i === activo ? 'true' : 'false' }, o);
      li.addEventListener('mousedown', (e) => { e.preventDefault(); elegir(o); });
      sugerencias.append(li);
    });
    sugerencias.hidden = opciones.length === 0;
    usuarioProv.setAttribute('aria-expanded', String(opciones.length > 0));
  };
  // Si una búsqueda anterior ya trajo TODOS los resultados posibles (menos del tope), las siguientes letras se filtran aquí mismo, sin esperar al servidor.
  const quitaAcentos = (t) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const previas = new Map();
  usuarioProv.addEventListener('input', () => {
    clearTimeout(temporizador);
    const q = usuarioProv.value.trim(), nq = quitaAcentos(q);
    error.textContent = '';
    if (!q.length) { ++contador; opciones = []; pintar(); return; }
    if (!/^\d+$/.test(nq)) {
      for (const [p, v] of previas) if (v.completa && nq.includes(p)) { ++contador; opciones = v.lista.filter((o) => quitaAcentos(o).includes(nq)); activo = -1; pintar(); return; }
    }
    const mio = ++contador;
    sugerencias.hidden = false; vaciar(sugerencias); sugerencias.append(h('li', { class: 'buscando', 'aria-live': 'polite' }, 'Buscando…'));
    temporizador = setTimeout(async () => {
      try {
        const r = await buscarProveedores(q);
        previas.set(nq, { lista: r, completa: r.length < 8 });
        if (mio === contador) { opciones = r; activo = -1; pintar(); }
      } catch (e) { if (mio === contador) { opciones = []; pintar(); error.textContent = e.message; } }
    }, 60);
  });
  calentar();   // despierta al servidor mientras la persona escribe su nombre
  usuarioProv.addEventListener('keydown', (e) => {
    if (!opciones.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); activo = (activo + 1) % opciones.length; pintar(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); activo = (activo - 1 + opciones.length) % opciones.length; pintar(); }
    else if (e.key === 'Enter' && activo >= 0) { e.preventDefault(); elegir(opciones[activo]); }
    else if (e.key === 'Escape') cerrarLista();
  });
  usuarioProv.addEventListener('blur', () => setTimeout(cerrarLista, 120));

  const usuarioPers = entrada({ id: 'usuario-pers', type: 'text', autocomplete: 'username', placeholder: 'tu usuario', maxlength: 160, autocapitalize: 'none', spellcheck: 'false' });
  const passInput = h('input', { id: 'password', type: 'password', autocomplete: 'current-password', maxlength: 200 });
  const ver = h('button', { type: 'button', class: 'btn-texto', 'aria-label': 'Mostrar u ocultar contraseña' }, 'Mostrar');
  ver.addEventListener('click', () => {
    const oculto = passInput.type === 'password';
    passInput.type = oculto ? 'text' : 'password'; ver.textContent = oculto ? 'Ocultar' : 'Mostrar';
  });

  const bloqueProv = h('div', { class: 'campo-combo' }, campo('Proveedor (nombre de tu empresa)', usuarioProv), sugerencias);
  const bloquePers = campo('Usuario', usuarioPers);
  const botonProv = h('button', { type: 'button', role: 'tab', class: 'pestana activa', 'aria-selected': 'true' }, 'Soy proveedor');
  const botonPers = h('button', { type: 'button', role: 'tab', class: 'pestana', 'aria-selected': 'false' }, 'Personal ISSSTE');
  const cambiarModo = (m) => {
    modo = m; error.textContent = '';
    botonProv.classList.toggle('activa', m === 'proveedor'); botonPers.classList.toggle('activa', m === 'personal');
    botonProv.setAttribute('aria-selected', String(m === 'proveedor')); botonPers.setAttribute('aria-selected', String(m === 'personal'));
    bloqueProv.hidden = m !== 'proveedor'; bloquePers.hidden = m !== 'personal';
  };
  botonProv.addEventListener('click', () => cambiarModo('proveedor'));
  botonPers.addEventListener('click', () => cambiarModo('personal'));
  bloquePers.hidden = true;

  const enviar = h('button', { type: 'submit', class: 'btn btn-grande' }, 'Entrar');
  const form = h('form', { class: 'tarjeta tarjeta-login', novalidate: true },
    h('h1', {}, 'Módulo de Citas CEDIS'),
    h('p', { class: 'texto-suave' }, 'Agenda tu entrega de mercancía en el CEDIS.'),
    h('div', { class: 'pestanas', role: 'tablist' }, botonProv, botonPers),
    bloqueProv, bloquePers,
    campo('Contraseña', h('div', { class: 'con-boton' }, passInput, ver)),
    error, enviar,
    h('p', { class: 'texto-suave texto-chico' }, 'Si olvidaste tu contraseña o no tienes usuario, comunícate con el CEDIS.'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); error.textContent = '';
    const usuario = (modo === 'proveedor' ? usuarioProv : usuarioPers).value.trim();
    if (!usuario || !passInput.value) { error.textContent = 'Escribe tu usuario y tu contraseña.'; return; }
    enviar.disabled = true; enviar.textContent = 'Entrando…';
    try { await entrar(modo, usuario, passInput.value); await alEntrar(); }
    catch (err) { error.textContent = err.message; passInput.value = ''; passInput.focus(); }
    finally { enviar.disabled = false; enviar.textContent = 'Entrar'; }
  });
  raiz.append(h('div', { class: 'pantalla-login' },
    h('div', { class: 'marca-login' }, h('img', { src: 'logo.png', alt: 'ISSSTE · SUPERISSSTE', class: 'logo-grande' })), form));
  (modo === 'proveedor' ? usuarioProv : usuarioPers).focus();
}
