// Campos del formulario de cita (los usan el proveedor y el administrador).
import { h, campo, entrada } from './ui.js';

export function camposCita(valores = {}) {
  const pedido = entrada({ maxlength: 120, value: valores.pedido ?? '', placeholder: 'Ej. OC-12345' });
  const cajas = entrada({ type: 'number', min: 0, max: 1000000, inputmode: 'numeric', value: valores.cajas ?? '' });
  const tarimas = entrada({ type: 'number', min: 0, max: 100000, inputmode: 'numeric', value: valores.tarimas ?? '' });
  const unidad = entrada({ maxlength: 80, list: 'tipos-unidad', value: valores.tipo_unidad ?? '', placeholder: 'Ej. Torton' });
  const lista = h('datalist', { id: 'tipos-unidad' }, ['Camioneta', 'Rabón', 'Torton', 'Tráiler', 'Otro'].map((t) => h('option', { value: t })));
  const placas = entrada({ maxlength: 20, value: valores.placas ?? '', autocapitalize: 'characters' });
  const chofer = entrada({ maxlength: 120, value: valores.chofer ?? '' });
  const telChofer = entrada({ type: 'tel', maxlength: 30, value: valores.telefono_chofer ?? '' });
  const notas = h('textarea', { maxlength: 500, rows: 2, value: valores.notas ?? '' });
  const entero = (el) => (el.value.trim() === '' ? null : Math.max(0, Math.floor(Number(el.value))));
  return {
    nodo: h('div', { class: 'rejilla-campos' },
      campo('Número de pedido / OC', pedido), campo('Cajas', cajas), campo('Tarimas', tarimas),
      campo('Tipo de unidad', unidad), lista, campo('Placas', placas), campo('Chofer', chofer),
      campo('Teléfono del chofer', telChofer), h('div', { class: 'campo-ancho' }, campo('Notas (opcional)', notas))),
    // nombres de parámetros de agendar_cita / admin_crear_cita
    valores: () => ({
      p_pedido: pedido.value.trim() || null, p_cajas: entero(cajas), p_tarimas: entero(tarimas),
      p_tipo_unidad: unidad.value.trim() || null, p_placas: placas.value.trim().toUpperCase() || null,
      p_chofer: chofer.value.trim() || null, p_telefono_chofer: telChofer.value.trim() || null, p_notas: notas.value.trim() || null,
    }),
  };
}

export function resumenCita(c, nombreProveedor) {
  const filas = [
    ['Proveedor', nombreProveedor], ['Fecha', c.fechaTxt], ['Horario', c.horarioTxt],
    ['Pedido / OC', c.pedido], ['Cajas', c.cajas], ['Tarimas', c.tarimas], ['Unidad', c.tipo_unidad],
    ['Placas', c.placas], ['Chofer', c.chofer], ['Teléfono del chofer', c.telefono_chofer],
  ].filter(([, v]) => v !== null && v !== undefined && v !== '');
  return filas;
}
