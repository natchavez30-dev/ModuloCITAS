// Correos que prepara el administrador para los proveedores.
// Se abren en Outlook de escritorio (clásico) mediante un borrador .eml, o en Outlook web, o se copian.
// Los proveedores NO envían correos desde el sitio: solo descargan su comprobante en PDF.
import { h, modal, aviso, campo, entrada, copiar } from './ui.js';
import { etiquetaDia, mayus, rangoHora, etiquetaHorario } from './fechas.js';
import { resumenCita } from './formcita.js';

const FIRMA = 'Atentamente,\nÁrea de Abasto — CEDIS\nSUPERISSSTE';

export const PLANTILLAS = {
  confirmacion: 'Confirmación de cita',
  recordatorio: 'Recordatorio de cita',
  reprogramada: 'Cita reprogramada',
  cancelada: 'Cita cancelada',
  rechazo: 'Solicitud de cita no autorizada',
  no_entrego: 'Aviso de no presentación',
};

// Plantilla sugerida según el estado de la cita
export const plantillaSugerida = (c) =>
  c.estado === 'cancelada' ? (c.rechazada ? 'rechazo' : 'cancelada') : c.estado === 'no_entrego' ? 'no_entrego' : 'confirmacion';

const fechaYHora = (c) => `${mayus(etiquetaDia(c.fecha))}, ${c.bloques >= 2 ? etiquetaHorario(c.hora, c.bloques).replace('Turno ', 'turno de ').replace(' · ', ' (') + ')' : rangoHora(c.hora, c.bloques)} hrs.`;
const detalle = (c, nombre) =>
  resumenCita({ ...c, fechaTxt: mayus(etiquetaDia(c.fecha)), horarioTxt: rangoHora(c.hora, c.bloques) }, nombre).map(([k, v]) => `   ${k}: ${v}`).join('\n');

// Devuelve { asunto, cuerpo } para una plantilla. `datos`: { motivo, anterior: { fecha, hora, bloques } }
export function armarCorreo(clave, c, nombre, datos = {}) {
  const saludo = `Estimado proveedor ${nombre || ''}:`.replace(' :', ':');
  const motivo = (datos.motivo || '').trim();
  const dia = mayus(etiquetaDia(c.fecha));
  let asunto, cuerpo;
  switch (clave) {
    case 'recordatorio':
      asunto = `Recordatorio de cita en el CEDIS — ${etiquetaDia(c.fecha)}`;
      cuerpo = `${saludo}\n\nLe recordamos que tiene una cita programada en el CEDIS:\n\n${detalle(c, nombre)}\n\nLe pedimos presentarse puntualmente con la documentación de su entrega. Si no le es posible asistir, avise con anticipación para reprogramar.\n\n${FIRMA}`;
      break;
    case 'reprogramada': {
      const a = datos.anterior;
      asunto = `Cita reprogramada en el CEDIS — ${etiquetaDia(c.fecha)}`;
      cuerpo = `${saludo}\n\nLe informamos que su cita en el CEDIS fue reprogramada${a ? ` (antes: ${mayus(etiquetaDia(a.fecha))}, ${rangoHora(a.hora, a.bloques)} hrs.)` : ''}. La nueva fecha y horario son:\n\n${detalle(c, nombre)}${motivo ? `\n\nMotivo del cambio: ${motivo}` : ''}\n\nAgradecemos su comprensión.\n\n${FIRMA}`;
      break;
    }
    case 'cancelada':
      asunto = `Cita cancelada en el CEDIS — ${etiquetaDia(c.fecha)}`;
      cuerpo = `${saludo}\n\nLe informamos que su cita del ${dia}, ${rangoHora(c.hora, c.bloques)} hrs., fue cancelada.${motivo || c.motivo_cancelacion ? `\n\nMotivo: ${motivo || c.motivo_cancelacion}` : ''}\n\nPuede agendar una nueva fecha desde el módulo de citas o comunicarse con el CEDIS.\n\n${FIRMA}`;
      break;
    case 'rechazo':
      asunto = `Solicitud de cita no autorizada — ${etiquetaDia(c.fecha)}`;
      cuerpo = `${saludo}\n\nLamentamos informarle que su solicitud de cita para el ${dia}, ${rangoHora(c.hora, c.bloques)} hrs., no pudo ser autorizada.${motivo || c.motivo_cancelacion ? `\n\nMotivo: ${motivo || c.motivo_cancelacion}` : ''}\n\nPuede solicitar otro día desde el módulo de citas o comunicarse con el CEDIS.\n\n${FIRMA}`;
      break;
    case 'no_entrego':
      asunto = `Aviso: no se presentó a su cita en el CEDIS — ${etiquetaDia(c.fecha)}`;
      cuerpo = `${saludo}\n\nSu cita del ${dia}, ${rangoHora(c.hora, c.bloques)} hrs., quedó registrada como "no entregó" porque no se recibió la mercancía en el horario acordado.${motivo ? `\n\nObservaciones: ${motivo}` : ''}\n\nPara reprogramar su entrega, agende una nueva cita en el módulo o comuníquese con el CEDIS.\n\n${FIRMA}`;
      break;
    default:
      asunto = `Confirmación de cita en el CEDIS — ${etiquetaDia(c.fecha)}`;
      cuerpo = `${saludo}\n\nSe confirma su cita en el CEDIS:\n\n${detalle(c, nombre)}\n\nLe pedimos presentarse puntualmente con la documentación de su entrega. Para cualquier cambio, comuníquese con el CEDIS.\n\n${FIRMA}`;
  }
  return { asunto, cuerpo };
}

// ---------- Borrador .eml (se abre como mensaje nuevo en Outlook de escritorio) ----------
const base64 = (t) => { let s = ''; new TextEncoder().encode(t).forEach((b) => { s += String.fromCharCode(b); }); return btoa(s); };
const sinSaltos = (t) => String(t).replace(/[\r\n]+/g, ' ').trim();
function asuntoCodificado(t) {
  // Palabras codificadas de a lo más ~42 bytes, sin partir caracteres
  const palabras = []; let actual = '';
  for (const ch of sinSaltos(t)) {
    if (new TextEncoder().encode(actual + ch).length > 42) { palabras.push(actual); actual = ''; }
    actual += ch;
  }
  if (actual) palabras.push(actual);
  return palabras.map((p) => `=?UTF-8?B?${base64(p)}?=`).join('\r\n ');
}
export function construirEml({ para, asunto, cuerpo }) {
  const lineas = ['X-Unsent: 1'];
  const dest = sinSaltos(para || '').replace(/;/g, ',');
  if (dest) lineas.push(`To: ${dest}`);
  lineas.push(`Subject: ${asuntoCodificado(asunto)}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '');
  lineas.push((base64(String(cuerpo).replace(/\r?\n/g, '\r\n')).match(/.{1,76}/g) || []).join('\r\n'), '');
  return lineas.join('\r\n');
}
function descargarEml(datos, nombreArchivo) {
  const url = URL.createObjectURL(new Blob([construirEml(datos)], { type: 'message/rfc822' }));
  const a = h('a', { href: url, download: nombreArchivo });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
const limpiarNombre = (t) => String(t || 'proveedor').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);

// ---------- Ventana de correo ----------
// opciones: { cita, proveedor, plantilla, motivo, anterior }
export function abrirCorreo({ cita: c, proveedor: p, plantilla, motivo = '', anterior = null }) {
  const datos = { motivo, anterior };
  const nombre = p?.nombre || '';
  const clave = plantilla || plantillaSugerida(c);
  const tipo = h('select', { 'aria-label': 'Tipo de correo' }, Object.entries(PLANTILLAS).map(([k, v]) => h('option', { value: k, selected: k === clave }, v)));
  const para = entrada({ type: 'text', value: p?.correo_contacto || '', placeholder: 'correo@proveedor.com', maxlength: 300 });
  const asunto = entrada({ maxlength: 300 });
  const cuerpo = h('textarea', { rows: 13, spellcheck: 'true' });
  const rellenar = () => { const r = armarCorreo(tipo.value, c, nombre, datos); asunto.value = r.asunto; cuerpo.value = r.cuerpo; };
  tipo.addEventListener('change', rellenar); rellenar();
  const valores = () => ({ para: para.value, asunto: asunto.value, cuerpo: cuerpo.value });
  const owa = () => `https://mail.superissste.gob.mx/owa/?ae=Item&a=New&t=IPM.Note&to=${encodeURIComponent(para.value)}&subject=${encodeURIComponent(asunto.value)}&body=${encodeURIComponent(cuerpo.value)}`;
  modal({
    titulo: 'Correo al proveedor', ancho: true,
    cuerpo: [
      p?.correo_contacto ? null : h('p', { class: 'nota' }, 'Este proveedor no tiene correo registrado. Escríbelo en "Para" (puedes poner varios separados por punto y coma).'),
      campo('Tipo de correo', tipo), campo('Para', para), campo('Asunto', asunto), campo('Mensaje (puedes editarlo antes de enviarlo)', cuerpo),
      h('div', { class: 'fila-botones' },
        h('button', { type: 'button', class: 'btn', onClick: () => { descargarEml(valores(), `Correo_CEDIS_${limpiarNombre(nombre)}.eml`); aviso('Se descargó el borrador. Ábrelo para que se abra en Outlook.'); } }, 'Abrir en Outlook de escritorio'),
        h('button', { type: 'button', class: 'btn btn-sec', onClick: () => window.open(owa(), '_blank', 'noopener,noreferrer') }, 'Abrir en Outlook web'),
        h('button', { type: 'button', class: 'btn btn-sec', onClick: () => copiar(`Para: ${para.value}\nAsunto: ${asunto.value}\n\n${cuerpo.value}`) }, 'Copiar todo')),
      h('details', { class: 'texto-suave' },
        h('summary', {}, '¿Cómo funciona "Abrir en Outlook de escritorio"?'),
        h('p', {}, 'Se descarga un archivo de correo (.eml). Ábrelo desde las descargas del navegador y se abre como mensaje nuevo, con destinatario, asunto y texto ya escritos; solo revisas y das Enviar.'),
        h('p', {}, 'Si se abre otra versión de Outlook (la nueva) o no se abre como borrador: clic derecho en el archivo descargado → Abrir con → Elegir otra aplicación → Outlook (el clásico) → marca "Usar siempre esta aplicación". Si aun así no se abre bien, usa "Copiar todo" y pégalo en un correo nuevo.')),
    ],
    acciones: [{ texto: 'Cerrar', clase: 'btn btn-sec' }],
  });
}

// Botón que abre la ventana de correo (para usar dentro de otras ventanas)
export function botonCorreo(opciones, texto = 'Preparar correo al proveedor') {
  return h('div', { class: 'fila-botones' }, h('button', { type: 'button', class: 'btn btn-sec', onClick: () => abrirCorreo(opciones) }, texto));
}
