import { h, vaciar, modal, aviso, chip, llenar, seccion, bloqueFecha } from '../ui.js';
import { camposCita, resumenCita } from '../formcita.js';
import { campo, entrada, confirmar } from '../ui.js';
import * as api from '../api.js';
import { descargarComprobante } from '../documentos.js';
import { hoyMX, sumarDias, etiquetaDia, etiquetaCorta, nombreDia, mayus, rangoHora, etiquetaHorario, diaSemana } from '../fechas.js';

const ETQ_ESTADO = { confirmada: 'Confirmada', pendiente: 'Por confirmar', cancelada: 'Cancelada', no_entrego: 'No entregó' };
// Una solicitud que el CEDIS rechazó se guarda como "cancelada" con la marca de rechazo
const claveEstado = (c) => (c.estado === 'cancelada' && c.rechazada ? 'rechazada' : c.estado);
const etiquetaEstado = (c) => (claveEstado(c) === 'rechazada' ? 'Rechazada' : ETQ_ESTADO[c.estado]);

export function imprimirComprobante(perfil, c) {
  document.getElementById('comprobante')?.remove();
  const filas = resumenCita({ ...c, fechaTxt: mayus(etiquetaDia(c.fecha)), horarioTxt: rangoHora(c.hora, c.bloques) }, perfil.nombre);
  const nodo = h('div', { id: 'comprobante', class: 'comprobante' },
    h('img', { src: 'logo.png', alt: '', class: 'logo-comprobante' }),
    h('h1', {}, 'Comprobante de cita — CEDIS'),
    h('table', {}, filas.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, String(v))))),
    h('p', { class: 'texto-chico' }, `Folio: ${c.id}`));
  document.body.append(nodo);
  window.print();
}
// =====================================================================
export async function vistaAgendar(raiz, ctx) {
  const { perfil, config } = ctx;
  llenar(raiz, h('p', { class: 'cargando' }, 'Cargando calendario…'));
  const hoy = hoyMX();
  const desde = sumarDias(hoy, config.dias_min_anticipacion), hasta = sumarDias(hoy, config.dias_max_anticipacion);
  const { filas, mias } = await api.vistaAgendar(desde, hasta);
  const esVolumenTipo = perfil.tipo === 'volumen';   // los de volumen solo ven jueves y viernes
  const dias = new Map();
  for (const f of filas) { if (esVolumenTipo && diaSemana(f.fecha) < 4) continue; if (!dias.has(f.fecha)) dias.set(f.fecha, []); dias.get(f.fecha).push(f); }
  const activas = mias.filter((c) => (c.estado === 'confirmada' || c.estado === 'pendiente') && c.fecha >= hoy).length;
  const esBasico = perfil.tipo === 'basico';
  const esVolumen = perfil.tipo === 'volumen';
  const turnos = config.turnos_volumen ?? [9, 13];
  const esSolicitud = (fecha) => esBasico && diaSemana(fecha) >= 4;   // básico en jueves/viernes: queda por confirmar
  let elegido = [...dias.keys()].find((d) => dias.get(d).some((s) => s.estado === 'libre')) || [...dias.keys()][0];

  const estadoDia = (slots) => {
    if (slots.some((s) => s.es_mia && s.cita_estado === 'pendiente')) return ['Tu solicitud', 'chip-aviso'];
    if (slots.some((s) => s.es_mia)) return ['Tu cita', 'chip-mia'];
    const libres = slots.filter((s) => s.estado === 'libre').length;
    if (libres) return [`${libres} libre${libres > 1 ? 's' : ''}`, 'chip-libre'];
    if (slots.every((s) => s.estado === 'bloqueado')) return ['Bloqueado', 'chip-bloq'];
    if (slots.every((s) => s.estado === 'ocupado')) return ['Lleno', 'chip-lleno'];
    return ['No disponible', 'chip-nd'];
  };

  const tonoDia = (slots) => (slots.some((s) => s.es_mia && s.cita_estado === 'pendiente') ? 'pend' : slots.some((s) => s.es_mia) ? 'mia' : slots.some((s) => s.estado === 'libre') ? 'libre' : 'lleno');
  const DATOS = [['pedido', 'Pedido / OC'], ['cajas', 'Cajas'], ['tarimas', 'Tarimas'], ['tipo_unidad', 'Unidad'], ['placas', 'Placas'], ['chofer', 'Chofer'], ['telefono_chofer', 'Teléfono del chofer'], ['notas', 'Notas']];
  // Si el proveedor ya tiene cita ese día, en lugar de los horarios se muestran los datos de su cita
  const detalleMiCita = (c) => {
    const pend = c.estado === 'pendiente';
    const filas = DATOS.filter(([k]) => c[k] !== null && c[k] !== undefined && c[k] !== '');
    return h('div', { class: `mi-cita${pend ? ' mi-cita-pend' : ''}` },
      h('div', { class: 'mi-cita-cab' }, h('div', {}, h('p', { class: 'mi-cita-eyebrow' }, pend ? 'Solicitud por confirmar' : 'Tu cita'), h('p', { class: 'mi-cita-horario' }, etiquetaHorario(c.hora, c.bloques))),
        chip(pend ? 'Por confirmar' : 'Confirmada', pend ? 'estado-pendiente' : 'estado-confirmada')),
      pend ? h('p', { class: 'nota' }, 'El CEDIS todavía debe autorizarla. El horario está apartado para ti.') : null,
      filas.length ? h('dl', { class: 'detalle' }, filas.map(([k, t]) => [h('dt', {}, t), h('dd', {}, String(c[k]))])) : h('p', { class: 'texto-suave' }, 'No capturaste datos adicionales para esta cita.'),
      h('div', { class: 'fila-botones' },
        pend ? null : h('button', { type: 'button', class: 'btn btn-sec', onClick: () => descargarComprobante(perfil, c) }, 'Descargar comprobante (PDF)'),
        h('a', { class: 'btn btn-sec', href: '#/mis-citas' }, pend ? 'Retirar o ver en Mis citas' : 'Solicitar cambio en Mis citas')));
  };
  const cuerpoDia = h('div', { class: 'tarjeta panel-dia' });
  const tira = h('div', { class: 'tira-dias', role: 'tablist', 'aria-label': 'Días disponibles' });
  const pintar = () => {
    vaciar(tira);
    for (const [fecha, slots] of dias) {
      const [txt, cls] = estadoDia(slots);
      const dd = fecha.split('-')[2];
      const b = h('button', { type: 'button', role: 'tab', class: `dia dia-${tonoDia(slots)}${fecha === elegido ? ' activa' : ''}`, 'aria-selected': String(fecha === elegido) },
        h('span', { class: 'dia-nombre' }, mayus(nombreDia(fecha)).slice(0, 3)), h('span', { class: 'dia-num' }, String(Number(dd))),
        h('span', { class: 'dia-mes' }, etiquetaCorta(fecha).split(' ')[1]), h('span', { class: 'dia-estado' }, h('i', { class: `punto punto-${tonoDia(slots)}` }), txt));
      b.addEventListener('click', () => { elegido = fecha; pintar(); });
      tira.append(b);
    }
    vaciar(cuerpoDia);
    if (!elegido) { cuerpoDia.append(h('p', {}, 'No hay días disponibles en este periodo.')); return; }
    const citasDia = mias.filter((c) => c.fecha === elegido && (c.estado === 'confirmada' || c.estado === 'pendiente'));
    if (citasDia.length) {
      cuerpoDia.append(h('h2', { class: 'panel-dia-titulo' }, h('span', { class: 'panel-dia-fecha' }, bloqueFecha(elegido)), mayus(etiquetaDia(elegido))));
      citasDia.forEach((c) => cuerpoDia.append(detalleMiCita(c)));
      return;
    }
    const todos = dias.get(elegido);
    // Proveedor de volumen en jueves/viernes: solo ve los dos turnos (mañana y tarde)
    const porTurnos = esVolumen && diaSemana(elegido) >= 4;
    const slots = porTurnos ? todos.filter((s) => turnos.includes(s.hora)) : todos;
    cuerpoDia.append(h('h2', { class: 'panel-dia-titulo' }, h('span', { class: 'panel-dia-fecha' }, bloqueFecha(elegido)), mayus(etiquetaDia(elegido))));
    if (porTurnos) cuerpoDia.append(h('p', { class: 'texto-suave' }, 'Los proveedores de volumen agendan por turno: mañana (9:00 a 13:00) o tarde (13:00 a 17:00).'));
    const motivos = [...new Set(slots.filter((s) => s.estado === 'no_disponible' && s.motivo).map((s) => s.motivo))];
    if (!slots.some((s) => s.estado === 'libre') && motivos.length) cuerpoDia.append(h('div', { class: 'aviso-fuerte', role: 'alert' }, h('strong', {}, 'No hay horarios disponibles'), h('span', {}, motivos[0])));
    if (slots.every((s) => s.estado === 'bloqueado')) cuerpoDia.append(h('div', { class: 'aviso-fuerte', role: 'alert' }, h('strong', {}, 'Día no disponible'), h('span', {}, 'El CEDIS no recibe citas ese día.')));
    if (esSolicitud(elegido) && slots.some((x) => x.estado === 'libre')) {
      cuerpoDia.append(h('p', { class: 'nota' }, 'Jueves y viernes son días de proveedores de volumen. Si pides este día, tu cita queda "por confirmar" y el CEDIS te responde. Mientras tanto el horario queda apartado para ti.'));
    }
    for (const s of slots) {
      let derecha;
      const etiqueta = esSolicitud(elegido) ? 'Solicitar' : 'Agendar';
      if (s.estado === 'libre') derecha = h('button', { type: 'button', class: 'btn', onClick: () => abrirFormulario(elegido, s.hora, s.bloques) }, etiqueta);
      else if (s.es_mia && s.cita_estado === 'pendiente') derecha = chip(s.continuacion ? 'Tu solicitud (continúa)' : 'Tu solicitud · por confirmar', 'chip-aviso');
      else if (s.es_mia) derecha = chip(s.continuacion ? 'Tu cita (continúa)' : 'Tu cita', 'chip-mia');
      else if (s.estado === 'ocupado') derecha = chip('Ocupado', 'chip-lleno');
      else if (s.estado === 'bloqueado') derecha = chip('Bloqueado', 'chip-bloq');
      else derecha = chip('No disponible', 'chip-nd');
      const rotulo = porTurnos ? etiquetaHorario(s.hora, 2) : rangoHora(s.hora, s.estado === 'libre' ? s.bloques : 1);
      cuerpoDia.append(h('div', { class: `bloque-hora bloque-${s.es_mia ? (s.cita_estado === 'pendiente' ? 'pend' : 'mia') : s.estado}` }, h('strong', { class: 'bloque-rotulo' }, rotulo), derecha));
    }
  };

  function abrirFormulario(fecha, hora, bloques = 1) {
    const f = camposCita();
    const solicitud = esSolicitud(fecha);
    modal({
      titulo: solicitud ? 'Solicitar cita' : 'Confirmar cita', ancho: true,
      cuerpo: [h('p', { class: 'resumen-cita' }, h('strong', {}, mayus(etiquetaDia(fecha))), ` · ${rangoHora(hora, bloques)}`),
        bloques > 1 ? h('p', { class: 'texto-suave' }, `Como proveedor de volumen, tu cita es por turno (${etiquetaHorario(hora, bloques)}).`) : null,
        solicitud ? h('p', { class: 'nota' }, 'Es una solicitud: el CEDIS la confirmará o te avisará si no es posible. Solo puedes tener una solicitud pendiente a la vez.') : null,
        h('p', { class: 'texto-suave' }, 'Estos datos ayudan al CEDIS a recibirte más rápido. Puedes dejar en blanco lo que no tengas.'), f.nodo],
      acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, {
        texto: solicitud ? 'Enviar solicitud' : 'Confirmar cita',
        onClick: async () => {
          let c;
          try { c = await api.rpc('agendar_cita', { p_fecha: fecha, p_hora: hora, ...f.valores() }); }
          catch (e) { aviso(e.message, 'error'); await vistaAgendar(raiz, ctx); return true; }
          if (c.estado === 'pendiente') mostrarSolicitud(c); else mostrarConfirmacion(c);
          await vistaAgendar(raiz, ctx);
        } }],
    });
  }
  function mostrarSolicitud(c) {
    modal({
      titulo: 'Solicitud enviada', ancho: true,
      cuerpo: [h('p', { class: 'ok-grande' }, `${mayus(etiquetaDia(c.fecha))} · ${rangoHora(c.hora, c.bloques)}`),
        h('p', {}, 'Tu solicitud quedó registrada como "por confirmar". El horario está apartado para ti mientras el CEDIS la revisa.'),
        h('p', { class: 'texto-suave' }, 'Entra a "Mis citas" para ver la respuesta. Hasta que la confirmen, no es una cita autorizada.')],
      acciones: [{ texto: 'Entendido' }],
    });
  }
  function mostrarConfirmacion(c) {
    modal({
      titulo: '¡Cita confirmada!', ancho: true,
      cuerpo: [h('p', { class: 'ok-grande' }, `${mayus(etiquetaDia(c.fecha))} · ${rangoHora(c.hora, c.bloques)}`),
        h('p', {}, 'Tu cita quedó registrada. Guarda tu comprobante:'),
        h('div', { class: 'fila-botones' }, h('button', { type: 'button', class: 'btn btn-sec', onClick: () => descargarComprobante(perfil, c) }, 'Descargar comprobante (PDF)')),],
      acciones: [{ texto: 'Listo' }],
    });
  }

  llenar(raiz, 
    h('p', { class: 'texto-suave intro' }, `Puedes agendar desde ${etiquetaDia(desde)} hasta ${etiquetaDia(hasta)}. Citas activas: ${activas} de ${config.max_citas_activas}.`),
    tira, cuerpoDia);
  pintar();
}

// =====================================================================
export async function vistaMisCitas(raiz, ctx) {
  const { perfil } = ctx;
  llenar(raiz, h('p', { class: 'cargando' }, 'Cargando tus citas…'));
  const { citas, solicitudes: sols } = await api.vistaMisCitas();
  const hoy = hoyMX();
  const solDe = (id) => sols.filter((s) => s.cita_id === id).sort((a, b) => (a.creada_en < b.creada_en ? 1 : -1))[0];
  const proximas = citas.filter((c) => c.estado === 'confirmada' && c.fecha >= hoy).sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora));
  const porConfirmar = citas.filter((c) => c.estado === 'pendiente').sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora));
  const historial = citas.filter((c) => !proximas.includes(c) && !porConfirmar.includes(c)).sort((a, b) => (a.fecha + a.hora < b.fecha + b.hora ? 1 : -1));

  async function pedirCambio(c) {
    // Solo se ofrecen fechas a las que esa cita sí se puede mover (misma regla que al agendar)
    let opciones;
    try { opciones = await api.rpc('opciones_cambio', { p_cita: c.id }); } catch (e) { aviso(e.message, 'error'); return; }
    const porFecha = new Map();
    for (const o of opciones) { if (!porFecha.has(o.fecha)) porFecha.set(o.fecha, []); porFecha.get(o.fecha).push(o.hora); }
    const esVol = c.bloques >= 2;
    const motivo = h('textarea', { rows: 3, maxlength: 500, placeholder: 'Ej. Se descompuso el camión' });
    const fecha = h('select', { 'aria-label': 'Fecha que prefieres' }, h('option', { value: '' }, 'Sin preferencia: que el CEDIS me proponga una fecha'),
      [...porFecha.keys()].map((f) => h('option', { value: f }, mayus(etiquetaDia(f)))));
    const hora = h('select', { 'aria-label': 'Horario que prefieres' });
    const campoHora = campo(esVol ? 'Turno que prefieres' : 'Horario que prefieres', hora);
    campoHora.hidden = true;
    const dias = ctx.config.dias_max_anticipacion;
    const sinOpciones = porFecha.size === 0
      ? h('div', { class: 'aviso-fuerte', role: 'alert' }, h('strong', {}, 'No hay fechas disponibles por ahora'),
          h('span', {}, `En los próximos ${dias} días no hay lugar para mover esta cita${esVol ? ' (jueves y viernes, por turno)' : ''}. Puedes enviar la solicitud sin elegir fecha y el CEDIS te propondrá una.`))
      : null;
    fecha.disabled = porFecha.size === 0;
    fecha.addEventListener('change', () => {
      vaciar(hora);
      const hs = porFecha.get(fecha.value) ?? [];
      hs.forEach((x) => hora.append(h('option', { value: x }, etiquetaHorario(x, c.bloques))));
      campoHora.hidden = !hs.length;
    });
    modal({
      titulo: 'Solicitar cambio de cita',
      cuerpo: [h('p', {}, `Cita actual: ${mayus(etiquetaDia(c.fecha))} · ${etiquetaHorario(c.hora, c.bloques)}`),
        campo('Motivo', motivo),
        esVol ? h('p', { class: 'nota' }, 'Como proveedor de volumen, solo puedes cambiar a un jueves o viernes, por turno (mañana o tarde).') : null,
        sinOpciones, campo('Fecha que prefieres (opcional)', fecha), campoHora,
        h('p', { class: 'texto-suave' }, 'Solo el CEDIS puede mover citas. Si el día y horario que elijas están disponibles, el CEDIS podrá aceptar tu cambio directamente; si no, te propondrá otra opción.')],
      acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, {
        texto: 'Enviar solicitud',
        onClick: async () => {
          if (motivo.value.trim().length < 3) { aviso('Escribe el motivo del cambio.', 'error'); return false; }
          if (fecha.value && !hora.value) { aviso('Elige un horario disponible para esa fecha, o deja la fecha sin preferencia.', 'error'); return false; }
          await api.rpc('solicitar_reprogramacion', { p_cita: c.id, p_motivo: motivo.value.trim(), p_fecha_preferida: fecha.value || null, p_hora_preferida: fecha.value ? Number(hora.value) : null });
          aviso('Solicitud enviada al CEDIS.'); await vistaMisCitas(raiz, ctx);
        } }],
    });
  }
  async function retirar(c) {
    if (!(await confirmar('¿Retirar esta solicitud? El horario quedará libre.', { si: 'Sí, retirarla', peligro: true }))) return;
    try { await api.rpc('cancelar_solicitud_propia', { p_cita: c.id }); aviso('Solicitud retirada.'); await vistaMisCitas(raiz, ctx); } catch (e) { aviso(e.message, 'error'); }
  }
  const tarjeta = (c, conAcciones) => {
    const s = solDe(c.id);
    const pendiente = c.estado === 'pendiente';
    const pasada = c.estado === 'confirmada' && c.fecha < hoy;
    const tono = pendiente ? 'por-confirmar' : c.estado === 'confirmada' && !pasada ? 'confirmada' : 'pasada';
    return h('div', { class: `tarjeta cita-tarjeta cita-${tono}` },
      bloqueFecha(c.fecha),
      h('div', { class: 'cita-cuerpo' },
        h('div', { class: 'cita-cab' }, h('strong', {}, mayus(etiquetaDia(c.fecha))), pasada ? chip('Pasada', 'estado-pasada') : chip(etiquetaEstado(c), `estado-${claveEstado(c)}`)),
        h('p', {}, etiquetaHorario(c.hora, c.bloques), c.pedido ? ` · Pedido ${c.pedido}` : ''),
        pendiente ? h('p', { class: 'nota' }, 'Esperando confirmación del CEDIS. El horario está apartado para ti, pero todavía no es una cita autorizada.') : null,
        c.rechazada ? h('p', { class: 'texto-suave' }, `El CEDIS no pudo autorizar esta solicitud${c.motivo_cancelacion ? `: ${c.motivo_cancelacion}` : '.'} Puedes pedir otro día.`) : null,
        c.motivo_cancelacion && !c.rechazada ? h('p', { class: 'texto-suave' }, `Motivo de cancelación: ${c.motivo_cancelacion}`) : null,
        s?.estado === 'pendiente' ? h('p', { class: 'nota' }, 'Solicitud de cambio enviada. Esperando respuesta del CEDIS.') : null,
        s && s.estado !== 'pendiente' ? h('p', { class: 'texto-suave' }, `Tu solicitud de cambio fue ${s.estado === 'atendida' ? 'atendida' : 'rechazada'}${s.respuesta ? `: ${s.respuesta}` : '.'}`) : null,
        pendiente ? h('div', { class: 'fila-botones' }, h('button', { type: 'button', class: 'btn btn-sec', onClick: () => retirar(c) }, 'Retirar solicitud')) : null,
        conAcciones ? h('div', { class: 'fila-botones' },
          h('button', { type: 'button', class: 'btn btn-sec', onClick: () => descargarComprobante(perfil, c) }, 'Comprobante (PDF)'),
          s?.estado === 'pendiente' ? null : h('button', { type: 'button', class: 'btn btn-sec', onClick: () => pedirCambio(c) }, 'Solicitar cambio')) : null));
  };
  llenar(raiz,
    porConfirmar.length ? seccion('por-confirmar', 'Por confirmar', porConfirmar.length, 'Son solicitudes: el CEDIS todavía debe autorizarlas. El horario queda apartado mientras tanto.', porConfirmar.map((c) => tarjeta(c, false))) : null,
    seccion('confirmadas', 'Citas confirmadas', proximas.length, proximas.length ? 'Estas citas ya están autorizadas.' : null,
      proximas.length ? proximas.map((c) => tarjeta(c, true)) : h('p', { class: 'texto-suave' }, 'No tienes citas confirmadas próximas.')),
    seccion('pasadas', 'Pasadas y canceladas', historial.length, null,
      historial.length
        ? h('details', { class: 'detalle-historial' }, h('summary', {}, `Ver ${historial.length} cita(s) anteriores`), historial.map((c) => tarjeta(c, false)))
        : h('p', { class: 'texto-suave' }, 'Aún no hay historial.')));
}
