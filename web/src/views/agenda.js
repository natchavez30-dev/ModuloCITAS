import { h, vaciar, modal, aviso, chip, campo, entrada, confirmar, llenar } from '../ui.js';
import { camposCita } from '../formcita.js';
import { abrirCorreo, botonCorreo, plantillaSugerida } from '../correo.js';
import { conDecision, CANCELADO } from '../decision.js';
import * as api from '../api.js';
import { hoyMX, sumarDias, lunesDe, etiquetaDia, etiquetaCorta, nombreDia, mayus, rangoHora, etiquetaHorario, diaSemana, fechaHoraLocal, nombreTurno } from '../fechas.js';

const ETQ_TIPO = { basico: 'Básico', volumen: 'Volumen' };
const ETQ_ESTADO = { confirmada: 'Confirmada', pendiente: 'Por confirmar', cancelada: 'Cancelada', no_entrego: 'No entregó' };
export const etiquetaEstado = (c) => (c.estado === 'cancelada' && c.rechazada ? 'Rechazada' : ETQ_ESTADO[c.estado]);
const cubre = (c, hora) => c.ocupa_dia || (hora >= c.hora && hora < c.hora + 2 * c.bloques);

// Ventana para mover una cita (también la usa "Solicitudes")
export function moverCita({ cita: c, proveedor, nombreProveedor, fechaInicial, turnos = [9, 13], alTerminar, titulo = 'Mover cita', textoBoton = 'Mover cita', solicitudId = null, respuesta = null, nota = null }) {
  const hoy = hoyMX();
  const fecha = entrada({ type: 'date', min: hoy, value: fechaInicial || c.fecha });
  const hora = h('select', { 'aria-label': 'Horario' });
  const msg = h('p', { class: 'texto-suave' });
  const esVol = c.bloques >= 2;
  const cargar = async () => {
    vaciar(hora); msg.className = 'texto-suave'; msg.textContent = 'Buscando horarios libres…';
    if (!fecha.value) return;
    if (esVol && diaSemana(fecha.value) < 4) { msg.className = 'aviso-fuerte'; msg.textContent = 'Los proveedores de volumen solo se reciben jueves y viernes.'; return; }
    try {
      const filas = await api.disponibilidad(fecha.value, fecha.value);
      // Una cita de volumen necesita todos sus bloques seguidos libres
      const libre = (x) => filas.some((f) => f.hora === x && f.estado === 'libre');
      // Los de volumen (2 bloques) solo van en turno: mañana (9:00) o tarde (13:00)
      const libres = filas.filter((x) => x.estado === 'libre' && (c.bloques < 2 || turnos.includes(x.hora))
        && Array.from({ length: c.bloques }, (_, k) => libre(x.hora + 2 * k)).every(Boolean));
      libres.forEach((x) => hora.append(h('option', { value: x.hora }, etiquetaHorario(x.hora, c.bloques))));
      const bloq = filas.find((x) => x.estado === 'bloqueado');
      msg.textContent = libres.length ? '' : bloq && filas.every((x) => x.estado === 'bloqueado') ? `Día bloqueado: ${bloq.motivo}` : filas.length ? 'No hay horarios libres ese día.' : 'El CEDIS no recibe ese día.';
      if (!libres.length) msg.className = 'aviso-fuerte';
    } catch (e) { msg.className = 'aviso-fuerte'; msg.textContent = e.message; }
  };
  fecha.addEventListener('change', () => { marcarSugerida(null); cargar(); });

  // Fechas sugeridas: primero los espacios que dejó libres una cancelación, luego los demás huecos
  const sugeridas = h('div', { class: 'sugeridas' }, h('p', { class: 'texto-suave' }, 'Buscando fechas con espacio…'));
  let botones = [];
  const marcarSugerida = (btn) => botones.forEach((b) => b.classList.toggle('activa', b === btn));
  const elegirSugerida = async (o, btn) => {
    fecha.value = o.fecha; marcarSugerida(btn); await cargar();
    hora.value = String(o.hora);
  };
  api.rpc('opciones_cambio', { p_cita: c.id }).then((filas) => {
    vaciar(sugeridas);
    const orden = [...filas].sort((a, b) => (a.origen === b.origen ? (a.fecha + a.hora < b.fecha + b.hora ? -1 : 1) : a.origen === 'cancelada' ? -1 : 1));
    if (!orden.length) { sugeridas.append(h('p', { class: 'aviso-fuerte' }, `No encontré espacios libres en los próximos días para ${esVol ? 'un turno de volumen' : 'esta cita'}.`)); return; }
    const pintar = (todos) => {
      vaciar(sugeridas); botones = [];
      sugeridas.append(h('p', { class: 'sugeridas-titulo' }, 'Fechas sugeridas', h('small', {}, ' toca una para elegirla')));
      const lista = h('div', { class: 'sugeridas-lista' });
      for (const o of (todos ? orden : orden.slice(0, 6))) {
        const b = h('button', { type: 'button', class: `sugerida${o.origen === 'cancelada' ? ' sugerida-cancelada' : ''}`, onClick: () => elegirSugerida(o, b) },
          h('strong', {}, mayus(etiquetaCorta(o.fecha))), h('span', {}, esVol ? nombreTurno(o.hora) : rangoHora(o.hora)),
          o.origen === 'cancelada' ? h('em', { title: o.detalle ? `Lo dejó libre ${o.detalle}` : '' }, 'Se liberó') : null);
        botones.push(b); lista.append(b);
      }
      sugeridas.append(lista);
      if (!todos && orden.length > 6) sugeridas.append(h('button', { type: 'button', class: 'btn-mini', onClick: () => pintar(true) }, `Ver ${orden.length - 6} más`));
      if (orden.some((o) => o.origen === 'cancelada')) sugeridas.append(h('p', { class: 'texto-chico texto-suave' }, '"Se liberó" = espacio que dejó libre una cita cancelada hace poco.'));
    };
    pintar(false);
  }).catch(() => vaciar(sugeridas));

  cargar();
  modal({ titulo, ancho: true,
    cuerpo: [h('p', {}, `${nombreProveedor} · ahora: ${mayus(etiquetaDia(c.fecha))}, ${rangoHora(c.hora, c.bloques)}`), nota ? h('p', { class: 'nota' }, nota) : null,
      sugeridas, campo('Nueva fecha', fecha), campo('Nuevo horario', hora), msg],
    acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, { texto: textoBoton, onClick: async () => {
      if (!fecha.value || !hora.value) { aviso('Elige fecha y horario.', 'error'); return false; }
      await api.rpc('admin_mover_cita', { p_cita: c.id, p_fecha: fecha.value, p_hora: Number(hora.value) });
      // al mover la cita, la base de datos marca como atendida la solicitud de cambio pendiente
      aviso(solicitudId ? 'Cita reprogramada y solicitud atendida.' : 'Cita movida.'); await alTerminar();
      // Ofrece el correo de aviso con la fecha nueva
      abrirCorreo({ cita: { ...c, fecha: fecha.value, hora: Number(hora.value) }, proveedor: proveedor ?? { nombre: nombreProveedor }, plantilla: 'reprogramada',
        anterior: { fecha: c.fecha, hora: c.hora, bloques: c.bloques } }); } }] });
}

// Confirmar o rechazar una solicitud de un básico en día de volumen (la usan Agenda y Solicitudes)
export async function confirmarSolicitud({ cita: c, proveedor: p, alTerminar }) {
  const r = await conDecision((forzar) => api.rpc('admin_resolver_cita', { p_cita: c.id, p_aprobar: true, p_motivo: null, p_forzar: forzar }),
    { si: 'Confirmar de todos modos', detalle: 'Puedes rechazar esta solicitud, o confirmarla y bloquear/mover lo que haga falta después.' });
  if (r === CANCELADO) return;
  aviso('Cita confirmada.');
  await alTerminar();
  modal({ titulo: 'Cita confirmada', ancho: true,
    cuerpo: [h('p', {}, `${p?.nombre ?? 'Proveedor'} · ${mayus(etiquetaDia(c.fecha))} · ${rangoHora(c.hora, c.bloques)}`),
      h('p', { class: 'texto-suave' }, 'Avísale al proveedor por correo:'), botonCorreo({ cita: { ...c, estado: 'confirmada' }, proveedor: p, plantilla: 'confirmacion' })],
    acciones: [{ texto: 'Listo' }] });
}
export function rechazarSolicitud({ cita: c, proveedor: p, alTerminar }) {
  const motivo = entrada({ maxlength: 300, placeholder: 'Motivo (opcional, el proveedor lo verá)' });
  modal({ titulo: 'Rechazar solicitud',
    cuerpo: [h('p', {}, `${p?.nombre ?? 'Proveedor'} · ${mayus(etiquetaDia(c.fecha))} · ${rangoHora(c.hora, c.bloques)}`), campo('Motivo', motivo),
      h('p', { class: 'texto-suave' }, 'El horario quedará libre y el proveedor podrá pedir otro día.')],
    acciones: [{ texto: 'Volver', clase: 'btn btn-sec' }, { texto: 'Rechazar solicitud', clase: 'btn btn-peligro', onClick: async () => {
      const m = motivo.value.trim();
      await api.rpc('admin_resolver_cita', { p_cita: c.id, p_aprobar: false, p_motivo: m || null, p_forzar: false });
      aviso('Solicitud rechazada.');
      await alTerminar();
      modal({ titulo: 'Solicitud rechazada', ancho: true,
        cuerpo: [h('p', { class: 'texto-suave' }, 'Avísale al proveedor por correo:'), botonCorreo({ cita: { ...c, estado: 'cancelada', rechazada: true }, proveedor: p, plantilla: 'rechazo', motivo: m })],
        acciones: [{ texto: 'Listo' }] });
    } }] });
}

export async function vistaAgenda(raiz, ctx, estado = { lunes: lunesDe(hoyMX()) }) {
  const { config, esAdmin } = ctx;
  const lunes = estado.lunes, viernes = sumarDias(lunes, 4), hoy = hoyMX();
  const { citas, bloqueos, perfiles, solicitudes: sols, feriados, horasBloq, cupos } = await api.vistaAgenda(lunes, viernes);
  const nombres = new Map(perfiles.map((p) => [p.id, p]));
  const pendientes = new Set(sols.filter((s) => s.estado === 'pendiente').map((s) => s.cita_id));
  const recargar = () => vistaAgenda(raiz, ctx, estado);
  const turnos = config.turnos_volumen ?? [9, 13];

  const HORAS = config.horas_bloques;
  const DIAS_CORTOS = ['LUN', 'MAR', 'MIÉ', 'JUE', 'VIE'];
  // Vista inicial: semana en pantallas grandes, día en celulares
  if (!estado.vista) estado.vista = window.innerWidth >= 900 ? 'semana' : 'dia';
  if (!estado.dia || estado.dia < lunes || estado.dia > viernes) estado.dia = hoy >= lunes && hoy <= viernes ? hoy : lunes;
  const irDia = (f) => { estado.vista = 'dia'; estado.dia = f; estado.lunes = lunesDe(f); recargar(); };
  const diaHabil = (f, paso) => { let d = sumarDias(f, paso); while (diaSemana(d) > 5) d = sumarDias(d, paso); return d; };

  // ---- Modelo de un día: qué se muestra y en qué orden (lo usan la vista de día y la de semana) ----
  function modeloDia(fecha) {
    const bloqueo = bloqueos.find((b) => b.fecha === fecha);
    const feriado = feriados.find((f) => f.fecha === fecha);
    const cerradoFeriado = Boolean(feriado && !feriado.abierto);
    const cerrado = Boolean(bloqueo) || cerradoFeriado;
    const motivoCierre = bloqueo ? bloqueo.motivo : cerradoFeriado ? `Feriado: ${feriado.nombre}` : null;
    const cupoEsp = cupos.find((x) => x.fecha === fecha);
    const delDia = citas.filter((c) => c.fecha === fecha && c.estado !== 'cancelada');
    const canceladas = citas.filter((c) => c.fecha === fecha && c.estado === 'cancelada').length;
    const dow = diaSemana(fecha), volumen = dow >= 4;
    const cupo = cupoEsp ? cupoEsp.cupo : volumen ? config.max_volumen_jue_vie : config.max_basicos_lun_mie;
    const items = [], saltar = new Set();
    if (!cerrado) {
      for (const hora of HORAS) {
        if (saltar.has(hora)) continue;
        const idx = HORAS.indexOf(hora);
        const c = delDia.find((x) => cubre(x, hora));
        if (c) {
          if (c.ocupa_dia) { items.push({ tipo: 'cita', cita: c, idx: 0, span: HORAS.length }); HORAS.forEach((x) => saltar.add(x)); continue; }
          if (c.hora !== hora) continue;
          const span = Math.max(1, c.bloques);
          items.push({ tipo: 'cita', cita: c, idx, span });
          for (let k = 1; k < span; k++) saltar.add(HORAS[idx + k]);
          continue;
        }
        if (volumen && hora >= 17) { items.push({ tipo: 'sin-servicio', hora, idx, span: 1 }); continue; }   // jueves y viernes no hay horario de 17:00 a 19:00
        const hb = horasBloq.find((x) => x.fecha === fecha && x.hora === hora);
        if (hb) { items.push({ tipo: 'bloq', hora, idx, span: 1, motivo: hb.motivo }); continue; }
        if (volumen && turnos.includes(hora)) {
          const h2 = hora + 2;
          const libre2 = HORAS.includes(h2) && !delDia.some((x) => cubre(x, h2)) && !horasBloq.some((b) => b.fecha === fecha && b.hora === h2);
          if (libre2) { items.push({ tipo: 'turno-libre', hora, idx, span: 2 }); saltar.add(h2); continue; }
        }
        items.push({ tipo: 'libre', hora, idx, span: 1 });
      }
    }
    return { fecha, bloqueo, feriado, cerradoFeriado, cerrado, motivoCierre, cupoEsp, delDia, canceladas, dow, volumen, cupo, items };
  }
  const fechas = [0, 1, 2, 3, 4].map((i) => sumarDias(lunes, i));
  const modelos = new Map(fechas.map((f) => [f, modeloDia(f)]));
  const puedeAgendar = (f) => esAdmin && f >= hoy;

  // Botones de acciones de un día (los mismos en cualquier vista)
  const botonesDia = (m) => {
    if (!esAdmin || m.fecha < hoy) return [];
    const b = (t, fn) => h('button', { type: 'button', class: 'btn btn-sec btn-chico', onClick: fn }, t);
    if (m.bloqueo) return [b('Desbloquear día', () => desbloquear(m.fecha))];
    if (m.cerradoFeriado) return [b('Abrir este día', () => abrirFeriado(m.feriado))];
    const l = [b('Bloquear día', () => bloquear(m.fecha)), b('Bloquear horarios', () => bloquearHorarios(m.fecha)), b('Cupo del día', () => fijarCupo(m.fecha, m.cupo, m.cupoEsp))];
    if (m.feriado && m.feriado.abierto) l.push(b('Cerrar feriado', () => cerrarFeriado(m.feriado)));
    return l;
  };
  const chipsCita = (c, p) => [chip(ETQ_TIPO[p?.tipo] ?? '', `tipo-${p?.tipo}`),
    c.estado === 'pendiente' ? chip('Por confirmar', 'estado-pendiente') : null,
    c.estado === 'no_entrego' ? chip('No entregó', 'estado-no_entrego') : null,
    c.ocupa_dia ? chip('Ocupa todo el día', 'chip-aviso') : null,
    pendientes.has(c.id) ? chip('Solicitud de cambio', 'chip-aviso') : null];

  // ---- Barra superior: Día / Semana y navegación ----
  const segmento = h('div', { class: 'segmento', role: 'tablist', 'aria-label': 'Tipo de vista' },
    [['dia', 'Día'], ['semana', 'Semana']].map(([k, t]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(estado.vista === k), class: estado.vista === k ? 'activo' : '',
      onClick: () => { if (estado.vista !== k) { estado.vista = k; recargar(); } } }, t)));
  const diaActual = estado.dia;
  const nav = h('div', { class: 'agenda-barra' },
    segmento,
    h('div', { class: 'agenda-nav' },
      h('button', { type: 'button', class: 'btn btn-sec', 'aria-label': estado.vista === 'dia' ? 'Día anterior' : 'Semana anterior',
        onClick: () => { if (estado.vista === 'dia') { const d = diaHabil(diaActual, -1); estado.dia = d; estado.lunes = lunesDe(d); } else { estado.lunes = sumarDias(lunes, -7); estado.dia = sumarDias(diaActual, -7); } recargar(); } }, '←'),
      h('button', { type: 'button', class: 'btn btn-sec', onClick: () => { const d = diaSemana(hoy) > 5 ? diaHabil(hoy, 1) : hoy; estado.dia = d; estado.lunes = lunesDe(d); recargar(); } }, 'Hoy'),
      h('button', { type: 'button', class: 'btn btn-sec', 'aria-label': estado.vista === 'dia' ? 'Día siguiente' : 'Semana siguiente',
        onClick: () => { if (estado.vista === 'dia') { const d = diaHabil(diaActual, 1); estado.dia = d; estado.lunes = lunesDe(d); } else { estado.lunes = sumarDias(lunes, 7); estado.dia = sumarDias(diaActual, 7); } recargar(); } }, '→'),
      h('input', { type: 'date', 'aria-label': 'Ir a la fecha…', value: estado.vista === 'dia' ? diaActual : lunes,
        onChange: (e) => { const v = e.target.value; if (!v) return; const d = diaSemana(v) > 5 ? diaHabil(v, 1) : v; estado.dia = d; estado.lunes = lunesDe(d); recargar(); } })),
    h('p', { class: 'agenda-titulo-rango' }, estado.vista === 'dia' ? mayus(etiquetaDia(diaActual)) : `Semana del ${etiquetaDia(lunes)} al ${etiquetaDia(viernes)}`, esAdmin ? '' : ' · solo lectura'));

  const DIAS_LARGOS_CAB = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'];
  // ---- Vista de semana: una columna por día, con sus citas una debajo de otra (sin cuadrícula de horas) ----
  function vistaSemana() {
    const columnas = fechas.map((f, i) => {
      const m = modelos.get(f);
      const cab = h('button', { type: 'button', class: `sem-cab${f === hoy ? ' hoy' : ''}`, 'aria-label': `Ver el día ${etiquetaDia(f)}`, onClick: () => irDia(f) },
        h('span', { class: 'sem-num' }, String(Number(f.slice(8)))),
        h('span', { class: 'sem-cab-txt' },
          h('strong', {}, DIAS_LARGOS_CAB[i]),
          h('small', {}, m.cerrado ? (m.cerradoFeriado ? 'Feriado' : 'Bloqueado') : `${m.delDia.length} de ${m.cupo} citas`)),
        h('span', { class: `sem-tipo ${m.volumen ? 'tipo-volumen' : 'tipo-basico'}` }, m.volumen ? 'Volumen' : 'Básicos'));
      const cuerpo = h('div', { class: 'sem-cuerpo' });
      if (m.cerrado) {
        cuerpo.append(h('div', { class: 'sem-cerrado' }, h('strong', {}, m.cerradoFeriado ? 'Feriado' : 'Día bloqueado'), h('span', {}, m.cerradoFeriado ? m.feriado.nombre : m.bloqueo.motivo)));
      } else {
        for (const it of m.items) {
          if (it.tipo === 'cita') {
            const c = it.cita, p = nombres.get(c.proveedor_id);
            cuerpo.append(h('button', { type: 'button', class: `sem-cita sem-${c.estado}`, onClick: () => detalleCita(c) },
              h('span', { class: 'sem-cita-hora' }, c.ocupa_dia ? 'Todo el día' : c.bloques >= 2 ? etiquetaHorario(c.hora, c.bloques) : rangoHora(c.hora)),
              h('span', { class: 'sem-cita-nombre' }, p?.nombre ?? 'Proveedor'),
              h('span', { class: 'slot-chips' }, chipsCita(c, p))));
          } else if (it.tipo === 'libre' || it.tipo === 'turno-libre') {
            const etq = it.tipo === 'turno-libre' ? etiquetaHorario(it.hora, 2) : rangoHora(it.hora);
            cuerpo.append(puedeAgendar(f)
              ? h('button', { type: 'button', class: 'sem-libre', 'aria-label': `Agendar ${etiquetaDia(f)} ${etq}`, onClick: () => crearCita(f, it.hora) }, h('span', {}, etq), h('b', {}, '+ Agendar'))
              : h('div', { class: 'sem-libre sem-libre-ro' }, h('span', {}, etq), h('b', {}, 'Libre')));
          } else if (it.tipo === 'bloq') {
            cuerpo.append(h('div', { class: 'sem-bloq', title: it.motivo }, h('span', {}, `${rangoHora(it.hora)} · Bloqueado`),
              esAdmin && f >= hoy ? h('button', { type: 'button', class: 'btn-mini', onClick: () => desbloquearHora(f, it.hora) }, 'Desbloquear') : null));
          }
        }
        if (!cuerpo.children.length) cuerpo.append(h('p', { class: 'sem-vacio' }, 'Sin horarios'));
      }
      return h('section', { class: `sem-col${f === hoy ? ' hoy' : ''}` }, cab, cuerpo);
    });
    return h('div', { class: 'sem-envoltura' }, h('div', { class: 'sem-tablero' }, columnas),
      h('p', { class: 'texto-suave texto-chico sem-nota' }, 'Toca el encabezado de un día para ver sus citas con todos los datos. Jueves y viernes se reciben por turno (mañana y tarde).'));
  }

  // ---- Vista de día: cada cita con todos sus datos ----
  function vistaDia(fecha) {
    const m = modelos.get(fecha);
    const cupoTxt = m.cerrado ? null : `${m.delDia.length} de ${m.cupo} citas${m.cupoEsp ? ` · cupo especial (${m.cupoEsp.motivo})` : ''}`;
    const cab = h('div', { class: 'dia-resumen' },
      h('div', {}, h('p', { class: 'dia-resumen-fecha' }, mayus(etiquetaDia(fecha))),
        h('p', { class: 'texto-suave' }, [m.volumen ? 'Día de volumen · turnos de mañana y tarde' : 'Día de proveedores básicos', cupoTxt, m.feriado && m.feriado.abierto ? `Feriado abierto: ${m.feriado.nombre}` : null].filter(Boolean).join(' · ')),
        m.canceladas ? h('p', { class: 'texto-suave texto-chico' }, `${m.canceladas} cita(s) cancelada(s) o rechazada(s) este día`) : null),
      h('div', { class: 'dia-resumen-botones' }, botonesDia(m)));
    const cuerpo = h('div', { class: 'dia-lista' });
    if (m.cerrado) cuerpo.append(h('div', { class: 'dia-aviso' }, h('strong', {}, m.cerradoFeriado ? 'Feriado' : 'Día bloqueado'), h('span', {}, m.cerradoFeriado ? m.feriado.nombre : m.bloqueo.motivo)));
    const visibles = m.items.filter((it) => it.tipo !== 'sin-servicio');
    for (const it of visibles) {
      if (it.tipo === 'cita') {
        const c = it.cita, p = nombres.get(c.proveedor_id);
        const campos = [['No. Prov', p?.num_prov], ['Comprador', p?.comprador], ['Pedido / OC', c.pedido], ['Cajas', c.cajas], ['Tarimas', c.tarimas],
          ['Unidad', c.tipo_unidad], ['Placas', c.placas], ['Chofer', c.chofer], ['Tel. del chofer', c.telefono_chofer], ['Notas', c.notas]].filter(([, v]) => v !== null && v !== undefined && v !== '');
        cuerpo.append(h('article', { class: `dia-cita dia-cita-${c.estado}` },
          h('div', { class: 'dia-cita-hora' }, h('strong', {}, c.ocupa_dia ? 'Todo el día' : c.bloques >= 2 ? nombreTurno(c.hora) : `${c.hora}:00`), h('span', {}, c.ocupa_dia ? '' : rangoHora(c.hora, c.bloques))),
          h('div', { class: 'dia-cita-cuerpo' },
            h('div', { class: 'dia-cita-cab' }, h('strong', { class: 'dia-cita-nombre' }, p?.nombre ?? 'Proveedor'), h('span', { class: 'slot-chips' }, chipsCita(c, p))),
            campos.length ? h('dl', { class: 'dia-cita-datos' }, campos.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, String(v))))) : h('p', { class: 'texto-suave texto-chico' }, 'Sin datos de la entrega capturados.')),
          h('div', { class: 'dia-cita-acciones' },
            esAdmin && c.estado === 'pendiente' ? h('button', { type: 'button', class: 'btn btn-chico btn-prim', onClick: () => confirmarSolicitud({ cita: c, proveedor: p, alTerminar: recargar }) }, 'Confirmar') : null,
            esAdmin && c.estado === 'pendiente' ? h('button', { type: 'button', class: 'btn btn-chico', onClick: () => rechazarSolicitud({ cita: c, proveedor: p, alTerminar: recargar }) }, 'Rechazar') : null,
            h('button', { type: 'button', class: 'btn btn-chico', onClick: () => detalleCita(c) }, 'Detalle y acciones'))));
      } else if (it.tipo === 'libre' || it.tipo === 'turno-libre') {
        const etq = it.tipo === 'turno-libre' ? etiquetaHorario(it.hora, 2) : rangoHora(it.hora);
        cuerpo.append(h('div', { class: 'dia-libre' }, h('span', {}, etq), h('span', { class: 'texto-suave' }, 'Disponible'),
          puedeAgendar(fecha) ? h('button', { type: 'button', class: 'btn btn-chico btn-prim', onClick: () => crearCita(fecha, it.hora) }, '+ Agendar') : null));
      } else if (it.tipo === 'bloq') {
        cuerpo.append(h('div', { class: 'dia-libre dia-bloq' }, h('span', {}, rangoHora(it.hora)), h('span', {}, `Bloqueado: ${it.motivo}`),
          esAdmin && fecha >= hoy ? h('button', { type: 'button', class: 'btn btn-chico', onClick: () => desbloquearHora(fecha, it.hora) }, 'Desbloquear') : null));
      }
    }
    if (!m.cerrado && !m.delDia.length && visibles.every((it) => it.tipo !== 'cita')) cuerpo.append(h('p', { class: 'texto-suave dia-vacio' }, 'No hay citas agendadas este día.'));
    return h('div', {}, cab, cuerpo);
  }

  llenar(raiz, nav, estado.vista === 'semana' ? vistaSemana() : vistaDia(estado.dia));

  // ---------------- acciones del administrador ----------------
  function bloquear(fecha) {
    const motivo = entrada({ maxlength: 200, placeholder: 'Ej. Inventario general' });
    modal({ titulo: `Bloquear ${etiquetaDia(fecha)}`, cuerpo: [campo('Motivo', motivo), h('p', { class: 'texto-suave' }, 'Los proveedores verán el día como "no disponible" (sin el motivo). Si ya hay citas, te preguntaré qué hacer con ellas.')],
      acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, { texto: 'Bloquear día', onClick: async () => {
        const r = await conDecision((f) => api.rpc('admin_bloquear_dia', { p_fecha: fecha, p_motivo: motivo.value, p_forzar: f }), { si: 'Bloquear respetando las citas' });
        if (r === CANCELADO) return false;
        aviso('Día bloqueado.'); await recargar(); } }] });
  }
  async function desbloquear(fecha) {
    if (!(await confirmar(`¿Desbloquear ${etiquetaDia(fecha)}?`))) return;
    try { await api.rpc('admin_desbloquear_dia', { p_fecha: fecha }); aviso('Día desbloqueado.'); await recargar(); } catch (e) { aviso(e.message, 'error'); }
  }
  function bloquearHorarios(fecha) {
    const motivo = entrada({ maxlength: 200, placeholder: 'Ej. Mantenimiento de andén' });
    const marcas = config.horas_bloques.map((hr) => {
      const cb = h('input', { type: 'checkbox', value: String(hr) });
      return { hr, cb, nodo: h('label', { class: 'casilla' }, cb, ` ${rangoHora(hr)}`) };
    });
    modal({ titulo: `Bloquear horarios · ${etiquetaDia(fecha)}`,
      cuerpo: [h('div', { class: 'casillas' }, marcas.map((m) => m.nodo)), campo('Motivo', motivo),
        h('p', { class: 'texto-suave' }, 'Un proveedor de volumen necesita 2 bloques seguidos libres; si bloqueas uno en medio, no podrá agendar ahí.')],
      acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, { texto: 'Bloquear', onClick: async () => {
        const horas = marcas.filter((m) => m.cb.checked).map((m) => m.hr);
        if (!horas.length) { aviso('Marca al menos un horario.', 'error'); return false; }
        const r = await conDecision((f) => api.rpc('admin_bloquear_horas', { p_fecha: fecha, p_horas: horas, p_motivo: motivo.value, p_forzar: f }), { si: 'Bloquear respetando las citas' });
        if (r === CANCELADO) return false;
        aviso('Horarios bloqueados.'); await recargar(); } }] });
  }
  async function desbloquearHora(fecha, hora) {
    try { await api.rpc('admin_desbloquear_horas', { p_fecha: fecha, p_horas: [hora] }); aviso('Horario desbloqueado.'); await recargar(); } catch (e) { aviso(e.message, 'error'); }
  }
  function fijarCupo(fecha, cupoActual, cupoEsp) {
    const n = entrada({ type: 'number', min: 0, max: 24, inputmode: 'numeric', value: cupoActual });
    const motivo = entrada({ maxlength: 200, placeholder: 'Ej. Llega un proveedor con 4 tráileres', value: cupoEsp?.motivo ?? '' });
    const acciones = [{ texto: 'Cancelar', clase: 'btn btn-sec' }];
    if (cupoEsp) acciones.push({ texto: 'Volver al cupo normal', clase: 'btn btn-sec', onClick: async () => {
      await api.rpc('admin_quitar_cupo_dia', { p_fecha: fecha }); aviso('Cupo restablecido.'); await recargar(); } });
    acciones.push({ texto: 'Guardar cupo', onClick: async () => {
      const r = await conDecision((f) => api.rpc('admin_fijar_cupo_dia', { p_fecha: fecha, p_cupo: Number(n.value), p_motivo: motivo.value, p_forzar: f }), { si: 'Guardar de todos modos' });
      if (r === CANCELADO) return false;
      aviso('Cupo guardado.'); await recargar(); } });
    modal({ titulo: `Cupo del día · ${etiquetaDia(fecha)}`,
      cuerpo: [campo('Proveedores que se pueden recibir ese día', n), campo('Motivo', motivo),
        h('p', { class: 'texto-suave' }, 'Solo cambia este día; las citas ya agendadas no se tocan. Para cerrar el día completo usa "Bloquear día".')], acciones });
  }
  async function abrirFeriado(f) {
    if (!(await confirmar(`¿Abrir ${etiquetaDia(f.fecha)} (${f.nombre}) para recibir citas?`, { si: 'Sí, abrir el día' }))) return;
    try { await api.rpc('admin_abrir_feriado', { p_fecha: f.fecha }); aviso('Día abierto.'); await recargar(); } catch (e) { aviso(e.message, 'error'); }
  }
  async function cerrarFeriado(f) {
    try {
      const r = await conDecision((forzar) => api.rpc('admin_cerrar_feriado', { p_fecha: f.fecha, p_forzar: forzar }), { si: 'Cerrar respetando las citas' });
      if (r === CANCELADO) return;
      aviso('Feriado cerrado.'); await recargar();
    } catch (e) { aviso(e.message, 'error'); }
  }

  function crearCita(fecha, hora) {
    const proveedores = perfiles.filter((p) => p.rol === 'proveedor' && p.activo);
    const filtro = entrada({ placeholder: 'Escribe para buscar proveedor…' });
    const lista = h('select', { size: 6, 'aria-label': 'Proveedor' });
    const llenarLista = () => {
      const q = filtro.value.trim().toLowerCase();
      vaciar(lista);
      proveedores.filter((p) => p.nombre.toLowerCase().includes(q)).slice(0, 100)
        .forEach((p) => lista.append(h('option', { value: p.id }, `${p.nombre} (${ETQ_TIPO[p.tipo]})`)));
      if (lista.options.length) lista.selectedIndex = 0;
    };
    filtro.addEventListener('input', llenarLista); llenarLista();
    const f = camposCita();
    const horario = h('strong', {}, rangoHora(hora));
    const nota = h('p', { class: 'texto-suave' });
    const actualizar = () => {
      const p = proveedores.find((x) => x.id === lista.value);
      const bl = p?.tipo === 'volumen' ? 2 : 1;
      horario.textContent = etiquetaHorario(hora, bl);
      nota.textContent = bl === 2 ? (turnos.includes(hora) ? 'Es proveedor de volumen: agenda por turno (4 horas).' : 'Los proveedores de volumen agendan por turno: elige el turno de la mañana (9:00) o el de la tarde (13:00).') : '';
    };
    lista.addEventListener('change', actualizar); filtro.addEventListener('input', actualizar); actualizar();
    modal({ titulo: 'Agendar cita para un proveedor', ancho: true,
      cuerpo: [h('p', {}, h('strong', {}, mayus(etiquetaDia(fecha))), ' · ', horario), nota,
        h('p', { class: 'texto-suave' }, 'Como administrador puedes agendar aunque el proveedor no cumpla las reglas de anticipación o de tipo.'),
        campo('Proveedor', filtro), lista, f.nodo],
      acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, { texto: 'Agendar', onClick: async () => {
        if (!lista.value) { aviso('Elige un proveedor.', 'error'); return false; }
        await api.rpc('admin_crear_cita', { p_proveedor: lista.value, p_fecha: fecha, p_hora: hora, ...f.valores() });
        aviso('Cita creada.'); await recargar(); } }] });
  }

  const mover = (c) => moverCita({ cita: c, proveedor: nombres.get(c.proveedor_id), nombreProveedor: proveedorDe(c), turnos, alTerminar: recargar });
  const proveedorDe = (c) => nombres.get(c.proveedor_id)?.nombre ?? 'Proveedor';

  function cancelar(c) {
    const motivo = entrada({ maxlength: 300, placeholder: 'Motivo (opcional)' });
    modal({ titulo: 'Cancelar cita', cuerpo: [h('p', {}, `${proveedorDe(c)} · ${mayus(etiquetaDia(c.fecha))}, ${rangoHora(c.hora, c.bloques)}`), campo('Motivo', motivo), h('p', { class: 'texto-suave' }, 'El horario quedará libre para otros proveedores.')],
      acciones: [{ texto: 'Volver', clase: 'btn btn-sec' }, { texto: 'Cancelar cita', clase: 'btn btn-peligro', onClick: async () => {
        await api.rpc('admin_cancelar_cita', { p_cita: c.id, p_motivo: motivo.value }); aviso('Cita cancelada.'); await recargar();
        abrirCorreo({ cita: { ...c, estado: 'cancelada', motivo_cancelacion: motivo.value.trim() || null }, proveedor: nombres.get(c.proveedor_id), plantilla: 'cancelada' }); } }] });
  }

  async function historial(c) {
    const filas = await api.historialDe(c.id);
    modal({ titulo: 'Historial de la cita', ancho: true,
      cuerpo: filas.length ? h('ul', { class: 'lista-historial' }, filas.map((f) => h('li', {}, h('small', { class: 'texto-suave' }, `${fechaHoraLocal(f.ocurrido_en)} · ${f.actor_nombre ?? 'Sistema'}`), h('div', {}, f.resumen ?? f.accion)))) : h('p', {}, 'Sin movimientos registrados.'),
      acciones: [{ texto: 'Cerrar' }] });
  }

  function detalleCita(c) {
    const p = nombres.get(c.proveedor_id);
    const creador = nombres.get(c.creado_por);
    const s = sols.find((x) => x.cita_id === c.id && x.estado === 'pendiente');
    const filas = [['Proveedor', p?.nombre], ['No. Prov', p?.num_prov], ['Comprador', p?.comprador], ['Tipo de entrega', p?.tipo_entrega], ['Tipo', ETQ_TIPO[p?.tipo]], ['Correo', p?.correo_contacto], ['Teléfono', p?.telefono],
      ['Fecha', mayus(etiquetaDia(c.fecha))], ['Horario', c.ocupa_dia ? `${rangoHora(c.hora, c.bloques)} (ocupa todo el día)` : rangoHora(c.hora, c.bloques)], ['Estado', etiquetaEstado(c)],
      ['Pedido / OC', c.pedido], ['Cajas', c.cajas], ['Tarimas', c.tarimas], ['Unidad', c.tipo_unidad], ['Placas', c.placas],
      ['Chofer', c.chofer], ['Teléfono del chofer', c.telefono_chofer], ['Notas', c.notas],
      ['Creada por', creador ? `${creador.nombre} · ${fechaHoraLocal(c.creado_en)}` : null], ['Motivo de cancelación', c.motivo_cancelacion]]
      .filter(([, v]) => v !== null && v !== undefined && v !== '');
    const acciones = [{ texto: 'Historial', clase: 'btn btn-sec', cierra: false, onClick: () => historial(c) }];
    if (esAdmin && c.estado === 'pendiente') {
      acciones.push({ texto: 'Confirmar', onClick: () => confirmarSolicitud({ cita: c, proveedor: p, alTerminar: recargar }) });
      acciones.push({ texto: 'Rechazar', clase: 'btn btn-peligro', onClick: () => rechazarSolicitud({ cita: c, proveedor: p, alTerminar: recargar }) });
    }
    if (esAdmin && c.estado === 'confirmada') {
      acciones.push({ texto: 'Mover', clase: 'btn btn-sec', onClick: () => mover(c) });
      acciones.push({ texto: 'Cancelar cita', clase: 'btn btn-peligro', onClick: () => cancelar(c) });
      if (c.fecha <= hoy) acciones.push({ texto: 'Marcar: no entregó', clase: 'btn btn-peligro', onClick: async () => {
        if (!(await confirmar('¿Marcar que este proveedor NO entregó?', { si: 'Sí, no entregó', peligro: true }))) return false;
        await api.rpc('admin_marcar_no_entrego', { p_cita: c.id, p_valor: true }); aviso('Marcada como "no entregó".'); await recargar(); } });
    }
    if (esAdmin && (c.estado === 'confirmada' || c.estado === 'pendiente') && c.fecha >= hoy) {
      acciones.push({ texto: c.ocupa_dia ? 'Ya no ocupa todo el día' : 'Ocupa todo el día', clase: 'btn btn-sec', onClick: async () => {
        await api.rpc('admin_marcar_ocupa_dia', { p_cita: c.id, p_valor: !c.ocupa_dia });
        aviso(c.ocupa_dia ? 'La cita ya no ocupa todo el día.' : 'Listo: ese día ya no se agendan más citas.'); await recargar(); } });
    }
    if (esAdmin && c.estado === 'no_entrego') acciones.push({ texto: 'Revertir "no entregó"', clase: 'btn btn-sec', onClick: async () => {
      await api.rpc('admin_marcar_no_entrego', { p_cita: c.id, p_valor: false }); aviso('Se revirtió la marca.'); await recargar(); } });
    acciones.push({ texto: 'Cerrar' });
    modal({ titulo: 'Detalle de la cita', ancho: true,
      cuerpo: [c.estado === 'pendiente' ? h('p', { class: 'nota' }, 'Solicitud de un proveedor básico en día de volumen: está por confirmar y mientras tanto aparta el horario.') : null,
        s ? h('p', { class: 'nota' }, `Solicitud de cambio pendiente: ${s.motivo}${s.fecha_preferida ? ` (prefiere ${etiquetaDia(s.fecha_preferida)})` : ''}. Revísala en "Solicitudes".`) : null,
        h('dl', { class: 'detalle' }, filas.map(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))])),
        esAdmin && c.estado !== 'pendiente' ? [h('p', { class: 'texto-suave' }, 'Correo al proveedor (con texto de plantilla):'), botonCorreo({ cita: c, proveedor: p, plantilla: plantillaSugerida(c) }, 'Preparar correo')] : null],
      acciones });
  }
}
