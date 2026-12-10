import { h, vaciar, campo, entrada, aviso, llenar, modal } from '../ui.js';
import * as api from '../api.js';

export async function vistaConfig(raiz, ctx) {
  const c = await api.configCitas();
  const num = (v, min, max) => entrada({ type: 'number', min, max, inputmode: 'numeric', value: v });
  const horas = entrada({ value: c.horas_bloques.join(', '), placeholder: '9, 11, 13, 15, 17' });
  const basicos = num(c.max_basicos_lun_mie, 1, 24), volumen = num(c.max_volumen_jue_vie, 1, 24);
  const dmin = num(c.dias_min_anticipacion, 0, 30), dmax = num(c.dias_max_anticipacion, 1, 60);
  const activas = num(c.max_citas_activas, 1, 20);
  const guardar = h('button', { type: 'submit', class: 'btn' }, 'Guardar configuración');
  const form = h('form', { class: 'tarjeta', novalidate: true },
    h('p', { class: 'texto-suave intro' }, 'Los cambios aplican a las citas nuevas. Las citas ya agendadas no se modifican.'),
    h('div', { class: 'rejilla-campos' },
      campo('Horarios de inicio (horas separadas por coma)', horas, 'Cada bloque dura 2 horas. Ej. 9, 11, 13, 15, 17'),
      campo('Cupo de básicos (lunes a miércoles)', basicos), campo('Cupo de volumen (jueves y viernes)', volumen, 'Cada proveedor de volumen ocupa 2 bloques seguidos (4 horas).'),
      campo('Anticipación mínima (días)', dmin), campo('Anticipación máxima (días)', dmax),
      campo('Citas activas por proveedor', activas)), guardar);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); guardar.disabled = true;
    try {
      const hs = horas.value.split(',').map((x) => Number(x.trim())).filter((x) => x === x);
      if (horas.value.split(',').some((x) => x.trim() === '' || !Number.isInteger(Number(x)))) throw new Error('Escribe los horarios como números enteros separados por coma.');
      await api.rpc('actualizar_config', { p_horas: hs, p_max_basicos: Number(basicos.value), p_max_volumen: Number(volumen.value), p_dias_min: Number(dmin.value),
        p_dias_max: Number(dmax.value), p_hora_liberacion: Number(c.hora_liberacion_basicos), p_max_activas: Number(activas.value) });
      aviso('Configuración guardada. Recarga la página para ver los cambios en todas las pantallas.');
    } catch (err) { aviso(err.message, 'error'); } finally { guardar.disabled = false; }
  });

  // ---- Zona de pruebas: vaciar lo que se registró mientras se probaba el sistema ----
  const zona = h('div', { class: 'tarjeta zona-pruebas' },
    h('h2', {}, 'Datos de prueba'),
    h('p', { class: 'texto-suave' }, 'Borra citas, solicitudes de cambio, bloqueos, cupos especiales y la bitácora. No borra usuarios, configuración ni feriados. No se puede deshacer.'));
  const limpiar = h('button', { type: 'button', class: 'btn btn-peligro' }, 'Limpiar datos de prueba');
  limpiar.addEventListener('click', async () => {
    let n;
    try { n = await api.rpc('contar_datos_prueba'); } catch (e) { aviso(e.message, 'error'); return; }
    const frase = entrada({ placeholder: 'Escribe LIMPIAR', autocomplete: 'off', autocapitalize: 'characters' });
    modal({ titulo: 'Limpiar datos de prueba',
      cuerpo: [h('p', {}, 'Se borrará de forma permanente:'),
        h('ul', { class: 'lista-borrar' }, h('li', {}, `${n.citas} cita(s)`), h('li', {}, `${n.solicitudes} solicitud(es) de cambio`),
          h('li', {}, `${n.bloqueos} bloqueo(s) de día u horario`), h('li', {}, `${n.cupos} cupo(s) especial(es)`), h('li', {}, `${n.bitacora} registro(s) de la bitácora`)),
        h('p', { class: 'texto-suave' }, 'Los usuarios, la configuración y los feriados se quedan. En la bitácora solo quedará una línea que dice quién hizo la limpieza.'),
        campo('Para confirmar, escribe LIMPIAR', frase)],
      acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, { texto: 'Borrar todo', clase: 'btn btn-peligro', onClick: async () => {
        if (frase.value.trim().toUpperCase() !== 'LIMPIAR') { aviso('Escribe LIMPIAR para confirmar.', 'error'); return false; }
        await api.rpc('limpiar_datos_prueba', { p_confirmacion: frase.value });
        api.invalidar(); aviso('Listo: datos de prueba borrados.');
      } }] });
  });
  zona.append(limpiar);
  llenar(raiz, form, zona);
}
