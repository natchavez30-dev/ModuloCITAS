import { h, vaciar, modal, aviso, chip, campo, entrada, llenar, seccion, bloqueFecha } from '../ui.js';
import * as api from '../api.js';
import { moverCita, confirmarSolicitud, rechazarSolicitud } from './agenda.js';
import { hoyMX, etiquetaDia, mayus, rangoHora, fechaHoraLocal, etiquetaHorario } from '../fechas.js';
import { abrirCorreo } from '../correo.js';

export async function vistaSolicitudes(raiz, ctx) {
  const { esAdmin } = ctx;
  llenar(raiz, h('p', { class: 'cargando' }, 'Cargando solicitudes…'));
  const { solicitudes: sols, citas, perfiles, porConfirmar } = await api.vistaSolicitudes();
  const nombres = new Map(perfiles.map((p) => [p.id, p]));
  const citaPor = new Map(citas.map((c) => [c.id, c]));
  const pend = sols.filter((s) => s.estado === 'pendiente').reverse();
  const resueltas = sols.filter((s) => s.estado !== 'pendiente').slice(0, 30);
  const recargar = async () => { await vistaSolicitudes(raiz, ctx); ctx.refrescarInsignias?.(); };

  function responder(s, estado) {
    const texto = entrada({ maxlength: 500, placeholder: estado === 'rechazada' ? 'Motivo del rechazo (opcional)' : 'Comentario para el proveedor (opcional)' });
    modal({ titulo: estado === 'rechazada' ? 'Rechazar solicitud' : 'Marcar como atendida', cuerpo: campo('Respuesta', texto),
      acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, { texto: 'Guardar', onClick: async () => {
        await api.rpc('resolver_solicitud', { p_id: s.id, p_estado: estado, p_respuesta: texto.value }); aviso('Solicitud actualizada.'); await recargar(); } }] });
  }
  const prov = (c) => nombres.get(c.proveedor_id);
  // El administrador acepta la fecha y el horario que pidió el proveedor
  function aceptar(s, c) {
    const dest = `${mayus(etiquetaDia(s.fecha_preferida))} · ${etiquetaHorario(s.hora_preferida, c.bloques)}`;
    modal({ titulo: 'Aceptar reprogramación',
      cuerpo: [h('p', {}, h('strong', {}, prov(c)?.nombre ?? 'Proveedor')),
        h('p', {}, 'Ahora: ', h('strong', {}, `${mayus(etiquetaDia(c.fecha))} · ${etiquetaHorario(c.hora, c.bloques)}`)),
        h('p', {}, 'Nueva: ', h('strong', {}, dest)),
        h('p', { class: 'texto-suave' }, 'La cita se mueve a la fecha y horario que pidió el proveedor y la solicitud queda atendida.')],
      acciones: [{ texto: 'Volver', clase: 'btn btn-sec' }, { texto: 'Aceptar reprogramación', onClick: async () => {
        await api.rpc('admin_mover_cita', { p_cita: c.id, p_fecha: s.fecha_preferida, p_hora: s.hora_preferida });
        aviso('Reprogramación aceptada.'); await recargar();
        abrirCorreo({ cita: { ...c, fecha: s.fecha_preferida, hora: s.hora_preferida }, proveedor: prov(c) ?? { nombre: 'Proveedor' }, plantilla: 'reprogramada', anterior: { fecha: c.fecha, hora: c.hora, bloques: c.bloques } }); } }] });
  }
  // Si el proveedor no indicó horario (solicitudes anteriores) o el administrador propone otro, se elige fecha y horario
  function sugerir(s, c, { aceptando = false } = {}) {
    moverCita({ cita: c, proveedor: prov(c), nombreProveedor: prov(c)?.nombre ?? 'Proveedor', turnos: ctx.config.turnos_volumen ?? [9, 13],
      fechaInicial: s.fecha_preferida && s.fecha_preferida >= hoyMX() ? s.fecha_preferida : c.fecha,
      titulo: aceptando ? 'Aceptar reprogramación' : 'Sugerir fecha de reprogramación', textoBoton: aceptando ? 'Aceptar reprogramación' : 'Reprogramar en esta fecha',
      nota: aceptando ? 'El proveedor no indicó horario: elige uno para aceptar su fecha.' : 'Elige la fecha y el horario que propones. El proveedor lo verá en "Mis citas" y puedes avisarle por correo.',
      solicitudId: s.id, respuesta: null, alTerminar: recargar });
  }
  const tarjeta = (s, abierta) => {
    const c = citaPor.get(s.cita_id), p = nombres.get(s.proveedor_id);
    return h('div', { class: `tarjeta cita-tarjeta cita-sol-${s.estado}` },
      c ? bloqueFecha(c.fecha) : h('div', { class: 'cita-fecha', 'aria-hidden': 'true' }, h('span', { class: 'cita-dia' }, '·')),
      h('div', { class: 'cita-cuerpo' },
      h('div', { class: 'cita-cab' }, h('strong', {}, p?.nombre ?? 'Proveedor'), chip(s.estado === 'pendiente' ? 'Pendiente' : s.estado === 'atendida' ? 'Atendida' : 'Rechazada', `sol-${s.estado}`)),
      c ? h('p', {}, `Cita: ${mayus(etiquetaDia(c.fecha))} · ${rangoHora(c.hora, c.bloques)}`) : null,
      h('p', {}, h('strong', {}, 'Motivo: '), s.motivo),
      s.fecha_preferida ? h('p', { class: 'prefiere' }, h('span', {}, 'Prefiere'), h('strong', {}, `${mayus(etiquetaDia(s.fecha_preferida))}${s.hora_preferida != null && c ? ` · ${etiquetaHorario(s.hora_preferida, c.bloques)}` : ''}`)) : h('p', { class: 'texto-suave' }, 'No indicó fecha preferida.'),
      h('small', { class: 'texto-suave' }, `Enviada ${fechaHoraLocal(s.creada_en)}`),
      s.respuesta ? h('p', { class: 'texto-suave' }, `Respuesta: ${s.respuesta}`) : null,
      abierta && esAdmin && c ? h('div', { class: 'fila-botones' },
        s.fecha_preferida
          ? h('button', { type: 'button', class: 'btn', onClick: () => (s.hora_preferida != null ? aceptar(s, c) : sugerir(s, c, { aceptando: true })) }, 'Aceptar reprogramación')
          : null,
        h('button', { type: 'button', class: s.fecha_preferida ? 'btn btn-sec' : 'btn', onClick: () => sugerir(s, c) }, 'Sugerir fecha de reprogramación'),
        h('button', { type: 'button', class: 'btn btn-peligro', onClick: () => responder(s, 'rechazada') }, 'Rechazar')) : null));
  };
  const tarjetaConfirmar = (c) => {
    const p = nombres.get(c.proveedor_id);
    const datos = [c.pedido ? `Pedido ${c.pedido}` : null, c.cajas != null ? `${c.cajas} cajas` : null, c.tarimas != null ? `${c.tarimas} tarimas` : null].filter(Boolean).join(' · ');
    return h('div', { class: 'tarjeta cita-tarjeta cita-por-confirmar' },
      bloqueFecha(c.fecha),
      h('div', { class: 'cita-cuerpo' },
      h('div', { class: 'cita-cab' }, h('strong', {}, p?.nombre ?? 'Proveedor'), chip('Por confirmar', 'estado-pendiente')),
      h('p', {}, `${mayus(etiquetaDia(c.fecha))} · ${rangoHora(c.hora, c.bloques)}`),
      p?.num_prov || p?.comprador ? h('p', { class: 'texto-suave' }, [p.num_prov ? `No. Prov ${p.num_prov}` : null, p.comprador ? `Comprador: ${p.comprador}` : null].filter(Boolean).join(' · ')) : null,
      datos ? h('p', { class: 'texto-suave' }, datos) : null,
      h('small', { class: 'texto-suave' }, `Solicitada ${fechaHoraLocal(c.creado_en)}`),
      esAdmin ? h('div', { class: 'fila-botones' },
        h('button', { type: 'button', class: 'btn', onClick: () => confirmarSolicitud({ cita: c, proveedor: p, alTerminar: recargar }) }, 'Confirmar'),
        h('button', { type: 'button', class: 'btn btn-peligro', onClick: () => rechazarSolicitud({ cita: c, proveedor: p, alTerminar: recargar }) }, 'Rechazar')) : null));
  };
  const vacio = (t) => h('p', { class: 'texto-suave' }, t);
  llenar(raiz,
    esAdmin ? h('p', { class: 'texto-suave' }, 'Aquí llegan las solicitudes de proveedores básicos para jueves o viernes (días de volumen) y los cambios que piden los proveedores sobre una cita ya agendada. Mientras las resuelves, el horario queda apartado.') : null,
    seccion('por-confirmar', 'Citas por confirmar', porConfirmar.length, 'Proveedores básicos que piden jueves o viernes. Confirma o rechaza.',
      porConfirmar.length ? porConfirmar.map(tarjetaConfirmar) : vacio('No hay citas por confirmar.')),
    seccion('cambios', 'Cambios de cita pendientes', pend.length, esAdmin ? 'Los proveedores no pueden mover sus citas solos. Acepta la fecha y el horario que piden, sugiere otra fecha o rechaza el cambio con un motivo.' : null,
      pend.length ? pend.map((s) => tarjeta(s, true)) : vacio('No hay solicitudes pendientes.')),
    seccion('pasadas', 'Resueltas recientes', resueltas.length, null,
      resueltas.length ? h('details', { class: 'detalle-historial' }, h('summary', {}, `Ver ${resueltas.length} solicitud(es) resueltas`), resueltas.map((s) => tarjeta(s, false))) : vacio('Aún no hay solicitudes resueltas.')));
}
