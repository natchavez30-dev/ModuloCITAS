import { h, vaciar, chip, campo, entrada, aviso, llenar } from '../ui.js';
import { descargarReporte } from '../documentos.js';
import * as api from '../api.js';
import { hoyMX, mesDe } from '../fechas.js';

const ETQ_TIPO = { basico: 'Básico', volumen: 'Volumen' };

export async function vistaReportes(raiz) {
  const mes = mesDe(hoyMX());
  const desde = entrada({ type: 'date', value: mes.desde }), hasta = entrada({ type: 'date', value: mes.hasta });
  const salida = h('div', {});
  let datos = [];
  const pintar = () => {
    vaciar(salida);
    if (!datos.length) { salida.append(h('p', { class: 'texto-suave' }, 'No hay citas en ese periodo.')); return; }
    const suma = (k) => datos.reduce((a, f) => a + Number(f[k]), 0);
    const total = suma('confirmadas') + suma('no_entrego') + suma('canceladas');
    salida.append(
      h('div', { class: 'resumen-cifras' },
        h('div', { class: 'cifra cifra-total' }, h('strong', {}, String(total)), h('small', {}, 'citas en total')),
        h('div', { class: 'cifra cifra-ok' }, h('strong', {}, String(suma('confirmadas'))), h('small', {}, 'confirmadas / realizadas')),
        h('div', { class: 'cifra cifra-mal' }, h('strong', {}, String(suma('no_entrego'))), h('small', {}, 'no entregó')),
        h('div', { class: 'cifra cifra-gris' }, h('strong', {}, String(suma('canceladas'))), h('small', {}, 'canceladas')),
        h('div', { class: 'cifra cifra-dorado' }, h('strong', {}, suma('cajas').toLocaleString('es-MX')), h('small', {}, 'cajas')),
        h('div', { class: 'cifra cifra-dorado' }, h('strong', {}, suma('tarimas').toLocaleString('es-MX')), h('small', {}, 'tarimas'))),
      h('div', { class: 'tabla-scroll' }, h('table', { class: 'tabla tabla-reporte' },
        h('thead', {}, h('tr', {}, ['No. Prov', 'Proveedor', 'Comprador', 'Tipo', 'Confirmadas', 'No entregó', 'Canceladas', 'Cajas', 'Tarimas'].map((t) => h('th', {}, t)))),
        h('tbody', {}, datos.map((f) => h('tr', {}, h('td', {}, f.num_prov || '—'), h('td', { class: 'td-prov' }, f.proveedor), h('td', {}, f.comprador || '—'), h('td', {}, chip(ETQ_TIPO[f.tipo], `tipo-${f.tipo}`)), h('td', { class: 'td-ok' }, String(f.confirmadas)),
          h('td', {}, Number(f.no_entrego) ? chip(String(f.no_entrego), 'estado-no_entrego') : '0'), h('td', { class: 'td-gris' }, String(f.canceladas)),
          h('td', {}, Number(f.cajas).toLocaleString('es-MX')), h('td', {}, Number(f.tarimas).toLocaleString('es-MX'))))))));
  };
  const consultar = async (boton) => {
    boton.disabled = true;
    try { datos = await api.reporte(desde.value, hasta.value); pintar(); } catch (e) { aviso(e.message, 'error'); } finally { boton.disabled = false; }
  };
  const btn = h('button', { type: 'button', class: 'btn' }, 'Consultar');
  btn.addEventListener('click', () => consultar(btn));
  llenar(raiz,
    h('div', { class: 'barra-herramientas' }, campo('Desde', desde), campo('Hasta', hasta), btn,
      h('button', { type: 'button', class: 'btn btn-sec', onClick: () => datos.length ? descargarReporte({ desde: desde.value, hasta: hasta.value, datos, etqTipo: ETQ_TIPO }) : aviso('Primero consulta un periodo.', 'error') }, 'Descargar Excel')),
    salida);
  await consultar(btn);
}
