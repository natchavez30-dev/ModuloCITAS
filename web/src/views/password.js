import { h, vaciar, campo } from '../ui.js';
import { cambiarPassword } from '../api.js';
import { validarPassword } from '../ui.js';

export function vistaCambiarPassword(raiz, { perfil, alTerminar, alSalir }) {
  vaciar(raiz);
  const nueva = h('input', { type: 'password', autocomplete: 'new-password', maxlength: 200 });
  const repetir = h('input', { type: 'password', autocomplete: 'new-password', maxlength: 200 });
  const error = h('div', { class: 'error-form', role: 'alert' });
  const boton = h('button', { type: 'submit', class: 'btn btn-grande' }, 'Guardar contraseña');
  const form = h('form', { class: 'tarjeta tarjeta-login', novalidate: true },
    h('h1', {}, 'Crea tu contraseña'),
    h('p', {}, `Hola, ${perfil.nombre}. Por seguridad debes cambiar la contraseña temporal antes de continuar.`),
    campo('Nueva contraseña', nueva, 'Mínimo 10 caracteres, con mayúsculas, minúsculas y números.'),
    campo('Repite la nueva contraseña', repetir), error, boton,
    h('button', { type: 'button', class: 'btn-texto', onClick: alSalir }, 'Salir'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); error.textContent = '';
    const problema = validarPassword(nueva.value, perfil.nombre);
    if (problema) { error.textContent = problema; return; }
    if (nueva.value !== repetir.value) { error.textContent = 'Las contraseñas no coinciden.'; return; }
    boton.disabled = true;
    try { await cambiarPassword(nueva.value); await alTerminar(); }
    catch (err) { error.textContent = err.message; }
    finally { boton.disabled = false; }
  });
  raiz.append(h('div', { class: 'pantalla-login' }, form));
  nueva.focus();
}
