// Documentos descargables con el diseño del sitio: comprobante de cita (PDF) y reporte (Excel).
// Las librerías pesadas se cargan solo cuando se descarga algo (no alargan la carga inicial).
import { aviso } from './ui.js';
import { etiquetaDia, mayus, rangoHora, hoyMX } from './fechas.js';
import { resumenCita } from './formcita.js';

const GUINDA = [157, 36, 73], GUINDA_OSC = [97, 18, 50], GUINDA_CLARO = [247, 233, 238], DORADO = [188, 149, 92], SUAVE = [91, 100, 112];

async function imagenDatos(url) {
  const blob = await (await fetch(url)).blob();
  const datos = await new Promise((ok, mal) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = mal; r.readAsDataURL(blob); });
  const dim = await new Promise((ok) => { const i = new Image(); i.onload = () => ok({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => ok({ w: 1, h: 1 }); i.src = datos; });
  return { datos, ...dim };
}
function guardar(blob, nombre) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = nombre;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const limpiarNombre = (t) => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

// ------------------------------------------------------------------ Comprobante de cita (PDF)
export async function descargarComprobante(perfil, c) {
  try {
    const { jsPDF } = await import('jspdf');
    const filas = resumenCita({ ...c, fechaTxt: mayus(etiquetaDia(c.fecha)), horarioTxt: rangoHora(c.hora, c.bloques) }, perfil.nombre);
    const logo = await imagenDatos('logo.png').catch(() => null);
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const W = 210, M = 18;

    // Encabezado: logo + título institucional
    if (logo) { const alto = 14, ancho = Math.min(60, alto * logo.w / logo.h); doc.addImage(logo.datos, 'PNG', M, 12, ancho, alto); }
    doc.setFont('helvetica', 'bold').setFontSize(11).setTextColor(...GUINDA_OSC);
    doc.text('SUPERISSSTE', W - M, 17, { align: 'right' });
    doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(...SUAVE);
    doc.text('MÓDULO DE CITAS · CEDIS', W - M, 22, { align: 'right' });
    doc.setFillColor(...GUINDA).rect(0, 31, W, 2.2, 'F');
    doc.setFillColor(...DORADO).rect(0, 33.2, W, 0.8, 'F');

    // Título y sello de estado
    doc.setFont('helvetica', 'bold').setFontSize(20).setTextColor(...GUINDA_OSC);
    doc.text('Comprobante de cita', M, 50);
    doc.setFillColor(229, 244, 236).roundedRect(W - M - 38, 43, 38, 9, 4.5, 4.5, 'F');
    doc.setFont('helvetica', 'bold').setFontSize(9).setTextColor(29, 122, 70);
    doc.text('CITA CONFIRMADA', W - M - 19, 48.9, { align: 'center' });

    // Tarjeta destacada con fecha y horario
    doc.setFillColor(...GUINDA_CLARO).roundedRect(M, 58, W - 2 * M, 26, 3, 3, 'F');
    doc.setFillColor(...GUINDA).rect(M, 58, 2.2, 26, 'F');
    doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(...SUAVE);
    doc.text('FECHA', M + 8, 66); doc.text('HORARIO DE RECEPCIÓN', W / 2 + 4, 66);
    doc.setFont('helvetica', 'bold').setFontSize(13).setTextColor(...GUINDA_OSC);
    const lineasFecha = doc.splitTextToSize(mayus(etiquetaDia(c.fecha)), W / 2 - M - 10);
    doc.text(lineasFecha, M + 8, 74);
    doc.text(rangoHora(c.hora, c.bloques) + ' h', W / 2 + 4, 74);

    // Tabla de datos
    let y = 98;
    doc.setFont('helvetica', 'bold').setFontSize(9).setTextColor(...GUINDA);
    doc.text('DATOS DE LA ENTREGA', M, y - 4);
    doc.setDrawColor(...DORADO).setLineWidth(0.4).line(M, y - 2, W - M, y - 2);
    const datos = filas.filter(([k]) => k !== 'Fecha' && k !== 'Horario');
    datos.forEach(([k, v], i) => {
      if (i % 2 === 0) doc.setFillColor(250, 244, 246).rect(M, y, W - 2 * M, 9, 'F');
      doc.setFont('helvetica', 'bold').setFontSize(9.5).setTextColor(...SUAVE);
      doc.text(String(k), M + 4, y + 6);
      doc.setFont('helvetica', 'normal').setFontSize(10.5).setTextColor(31, 35, 40);
      doc.text(doc.splitTextToSize(String(v), 110)[0], M + 62, y + 6);
      y += 9;
    });
    doc.setDrawColor(217, 221, 227).setLineWidth(0.3).line(M, y + 1, W - M, y + 1);

    // Indicaciones y pie
    y += 12;
    doc.setFont('helvetica', 'bold').setFontSize(9).setTextColor(...GUINDA);
    doc.text('INDICACIONES', M, y);
    doc.setFont('helvetica', 'normal').setFontSize(9.5).setTextColor(31, 35, 40);
    const notas = doc.splitTextToSize('Presente este comprobante (impreso o en su teléfono) al llegar al CEDIS. Para cualquier cambio de fecha u horario, solicítelo desde el sistema o comuníquese con el CEDIS con anticipación.', W - 2 * M);
    doc.text(notas, M, y + 6);
    doc.setFillColor(...GUINDA).rect(0, 285, W, 12, 'F');
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(255, 255, 255);
    doc.text(`Folio: ${c.id}`, M, 292);
    doc.text(`Generado el ${hoyMX().split('-').reverse().join('/')}`, W - M, 292, { align: 'right' });

    doc.save(`comprobante_cita_${c.fecha}_${limpiarNombre(perfil.nombre)}.pdf`);
  } catch (e) {
    console.error('Error técnico:', e);
    aviso('No se pudo crear el PDF. Intenta de nuevo.', 'error');
  }
}

// ------------------------------------------------------------------ Reporte de citas (Excel)
export async function descargarReporte({ desde, hasta, datos, etqTipo }) {
  try {
    const { default: ExcelJS } = await import('exceljs/dist/exceljs.min.js');
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Módulo de Citas CEDIS · SUPERISSSTE';
    const ws = wb.addWorksheet('Reporte de citas', { views: [{ state: 'frozen', ySplit: 6, showGridLines: false }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    const cols = [
      ['No. Prov', 11], ['Proveedor', 38], ['Comprador', 24], ['Tipo de entrega', 18], ['Tipo', 12],
      ['Confirmadas', 13], ['No entregó', 12], ['Canceladas', 12], ['Cajas', 12], ['Tarimas', 11],
    ];
    ws.columns = cols.map(([, w]) => ({ width: w }));
    const n = cols.length, hex = (a) => 'FF' + a;

    // Encabezado institucional
    ws.mergeCells(1, 1, 1, n); ws.mergeCells(2, 1, 2, n); ws.mergeCells(3, 1, 3, n);
    ws.getRow(1).height = 30;
    Object.assign(ws.getCell(1, 1), { value: 'SUPERISSSTE · Módulo de Citas CEDIS' });
    ws.getCell(1, 1).font = { name: 'Calibri', size: 16, bold: true, color: { argb: hex('FFFFFF') } };
    ws.getCell(1, 1).alignment = { vertical: 'middle', indent: 1 };
    for (let c = 1; c <= n; c++) ws.getCell(1, c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hex('9D2449') } };
    ws.getCell(2, 1).value = 'Reporte de citas por proveedor';
    ws.getCell(2, 1).font = { name: 'Calibri', size: 13, bold: true, color: { argb: hex('611232') } };
    ws.getCell(2, 1).alignment = { indent: 1 };
    const f = (iso) => iso.split('-').reverse().join('/');
    ws.getCell(3, 1).value = `Periodo: ${f(desde)} al ${f(hasta)}   ·   Generado el ${f(hoyMX())}`;
    ws.getCell(3, 1).font = { name: 'Calibri', size: 10, color: { argb: hex('5B6470') } };
    ws.getCell(3, 1).alignment = { indent: 1 };
    for (let c = 1; c <= n; c++) ws.getCell(4, c).border = { top: { style: 'medium', color: { argb: hex('BC955C') } } };
    ws.getRow(5).height = 6;

    // Tabla
    const cab = ws.getRow(6); cab.height = 24;
    cols.forEach(([t], i) => {
      const cel = cab.getCell(i + 1); cel.value = t;
      cel.font = { name: 'Calibri', bold: true, size: 11, color: { argb: hex('FFFFFF') } };
      cel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hex('611232') } };
      cel.alignment = { vertical: 'middle', horizontal: i >= 5 ? 'center' : 'left', wrapText: true, indent: i >= 5 ? 0 : 1 };
    });
    const borde = { bottom: { style: 'thin', color: { argb: hex('D9DDE3') } } };
    datos.forEach((d, k) => {
      const r = ws.getRow(7 + k); r.height = 20;
      const vals = [d.num_prov || '', d.proveedor, d.comprador || '', d.tipo_entrega || '', etqTipo[d.tipo] || d.tipo,
        Number(d.confirmadas), Number(d.no_entrego), Number(d.canceladas), Number(d.cajas), Number(d.tarimas)];
      vals.forEach((v, i) => {
        const cel = r.getCell(i + 1); cel.value = v;
        cel.font = { name: 'Calibri', size: 11, color: { argb: hex(i === 6 && v > 0 ? 'B3261E' : '1F2328') }, bold: i === 6 && v > 0 };
        cel.alignment = { vertical: 'middle', horizontal: i >= 5 ? 'center' : 'left', indent: i >= 5 ? 0 : 1 };
        if (i >= 8) cel.numFmt = '#,##0';
        cel.border = borde;
        if (k % 2 === 1) cel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hex('FAF4F6') } };
      });
    });
    // Totales
    const ini = 7, fin = 6 + datos.length, tot = ws.getRow(fin + 1); tot.height = 24;
    tot.getCell(1).value = 'TOTAL';
    for (let i = 1; i <= n; i++) {
      const cel = tot.getCell(i);
      if (i >= 6 && datos.length) { const L = String.fromCharCode(64 + i); cel.value = { formula: `SUM(${L}${ini}:${L}${fin})` }; cel.numFmt = '#,##0'; }
      cel.font = { name: 'Calibri', bold: true, size: 11, color: { argb: hex('611232') } };
      cel.alignment = { vertical: 'middle', horizontal: i >= 6 ? 'center' : 'left', indent: i >= 6 ? 0 : 1 };
      cel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hex('F6EFE3') } };
      cel.border = { top: { style: 'medium', color: { argb: hex('BC955C') } } };
    }
    if (datos.length) ws.autoFilter = { from: { row: 6, column: 1 }, to: { row: fin, column: n } };

    const buf = await wb.xlsx.writeBuffer();
    guardar(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `reporte_citas_${desde}_${hasta}.xlsx`);
  } catch (e) {
    console.error('Error técnico:', e);
    aviso('No se pudo crear el archivo de Excel. Intenta de nuevo.', 'error');
  }
}
