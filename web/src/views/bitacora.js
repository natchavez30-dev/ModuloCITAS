import { h, vaciar, campo, entrada, seleccion, llenar } from '../ui.js';
import * as api from '../api.js';
import { hoyMX, sumarDias, fechaHoraLocal, etiquetaDia, mayus } from '../fechas.js';

// Cada acción tiene su etiqueta y su color (la etiqueta siempre se escribe: el color no es lo único que la distingue)
const META = {
  cita_creada: ['Cita creada', 'a-verde'], cita_movida: ['Cita movida', 'a-azul'], cita_cancelada: ['Cita cancelada', 'a-rojo'],
  cita_no_entrego: ['No entregó', 'a-naranja'], cita_restaurada: ['Marca revertida', 'a-turquesa'],
  bloqueos_insert: ['Día bloqueado', 'a-ambar'], bloqueos_delete: ['Día desbloqueado', 'a-gris'],
  password_reiniciada: ['Contraseña reiniciada', 'a-morado'], citas_solicitudes_insert: ['Solicitud de cambio', 'a-indigo'],
  citas_solicitudes_update: ['Solicitud resuelta', 'a-rosa'], citas_config_update: ['Configuración', 'a-guinda'],
  cita_solicitada: ['Cita por confirmar', 'a-indigo'], cita_aprobada: ['Solicitud aprobada', 'a-verde'], cita_rechazada: ['Solicitud rechazada', 'a-rojo'],
  cita_ocupa_dia: ['Cita ocupa el día', 'a-azul'], feriado_abierto: ['Feriado abierto', 'a-turquesa'], feriado_cerrado: ['Feriado cerrado', 'a-gris'],
  horas_bloqueadas: ['Horario bloqueado', 'a-ambar'], horas_desbloqueadas: ['Horario desbloqueado', 'a-gris'],
  cupo_dia_fijado: ['Cupo del día', 'a-guinda'], cupo_dia_quitado: ['Cupo restablecido', 'a-gris'],
};
const ACCIONES = [['', 'Todas las acciones'], ...Object.entries(META).map(([k, [etq]]) => [k, etq])];
const ETQ_ROL = { admin_principal: 'Administrador principal', admin: 'Administrador', directivo: 'Personal ISSSTE', proveedor: 'Proveedor' };
const diaDe = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const horaDe = (iso) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Mexico_City' });
const rotuloDia = (d) => (d === hoyMX() ? 'Hoy' : d === sumarDias(hoyMX(), -1) ? 'Ayer' : mayus(etiquetaDia(d)));
// Convierte el texto de un movimiento en campos separados (Proveedor, Día, Horario, Motivo…)
const RE_CITA = /^(.*?) \((Básico|Volumen)\) — (.+?), (turno .+|ocupa todo el día|\d{1,2}:\d{2}–\d{1,2}:\d{2} hrs)$/;
const RE_DIA_HORA = /^(\w+ \d{2}\/\d{2}\/\d{4}), (.+)$/;
// Registros anteriores al formato nuevo: "Proveedor, 2026-12-17 a las 9:00 (motivo: …)"
const RE_VIEJO = /^(.*), (\d{4})-(\d{2})-(\d{2}) a las (\d{1,2}):00(?: \(motivo: (.*)\))?$/;
const RE_VIEJO_HORARIO = /^(\d{4})-(\d{2})-(\d{2}) a las (\d{1,2}):00(?: \((.*)\))?$/;
const DIAS_LARGOS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const diaLargo = (a, m, d) => `${DIAS_LARGOS[new Date(Date.UTC(+a, +m - 1, +d)).getUTCDay()]} ${d}/${m}/${a}`;
export function desglosar(resumen) {
  const lineas = String(resumen ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const campos = [];
  const [primera = '', ...resto] = lineas;
  const i = primera.indexOf(': ');
  const titulo = i > 0 ? primera.slice(0, i) : primera;
  const detalle = i > 0 ? primera.slice(i + 2) : '';
  if (detalle) {
    let m;
    if ((m = detalle.match(RE_VIEJO))) {
      campos.push(['Proveedor', m[1]], ['Día', diaLargo(m[2], m[3], m[4])], ['Hora de inicio', `${m[5]}:00 hrs`]);
      if (m[6]) campos.push(['Motivo', m[6]]);
    } else if ((m = detalle.match(RE_VIEJO_HORARIO))) {
      campos.push(['Día', diaLargo(m[1], m[2], m[3])], ['Hora de inicio', `${m[4]}:00 hrs`]);
      if (m[5]) campos.push(['Motivo', m[5]]);
    } else if ((m = detalle.match(/^(.*) \((Proveedor|Administrador|Administrador principal|Personal ISSSTE|Directivo)\)$/)) && /^Usuario /.test(titulo)) {
      campos.push(['Usuario', m[1]], ['Rol', m[2]]);
    } else if ((m = detalle.match(RE_CITA))) {
      campos.push(['Proveedor', m[1]], ['Tipo', m[2]]);
      const dh = m[3]; campos.push(['Día', dh]); campos.push(['Horario', m[4].replace(/ hrs$/, ' hrs')]);
    } else if ((m = detalle.match(/^(\w+ \d{2}\/\d{2}\/\d{4}) \((.+)\)$/))) campos.push(['Día', m[1]], ['Detalle', m[2]]);
    else if ((m = detalle.match(RE_DIA_HORA))) campos.push(['Día', m[1]], ['Horario', m[2]]);
    else if (/^\w+ \d{2}\/\d{2}\/\d{4}$/.test(detalle)) campos.push(['Día', detalle]);
    else if (/^(Usuario creado|Usuario modificado|Usuario eliminado|Cambió su propia contraseña)$/.test(titulo)) campos.push(['Usuario', detalle]);
    else campos.push([titulo === 'Cita movida' ? 'Proveedor' : 'Detalle', detalle]);
  }
  let ultimo = null;
  for (const l of resto) {
    const j = l.indexOf(': ');
    if (j > 0 && j < 40) { ultimo = [l.slice(0, j), l.slice(j + 2)]; campos.push(ultimo); }
    else if (ultimo) ultimo[1] += ` ${l}`;
    else { ultimo = ['Detalle', l]; campos.push(ultimo); }
  }
  return { titulo, campos };
}
const sinAcentos = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export async function vistaBitacora(raiz, ctx, estado = { desde: sumarDias(hoyMX(), -7), hasta: hoyMX(), accion: '', texto: '' }) {
  const desde = entrada({ type: 'date', value: estado.desde }), hasta = entrada({ type: 'date', value: estado.hasta });
  const accion = seleccion(ACCIONES, estado.accion), texto = entrada({ type: 'search', value: estado.texto, placeholder: 'Persona, proveedor o texto…' });
  const lista = h('div', { class: 'tarjeta bit-lista' }), mas = h('button', { type: 'button', class: 'btn btn-sec', hidden: true }, 'Cargar más');
  const cuenta = h('p', { class: 'texto-suave', 'aria-live': 'polite' });
  let filas = [], offset = 0, hayMas = false, turno = 0, temporizador = null;

  const pintar = () => {
    const t = sinAcentos(texto.value.trim());
    const vis = filas.filter((f) => !t || sinAcentos(f.resumen).includes(t) || sinAcentos(f.actor_nombre).includes(t));
    vaciar(lista);
    if (!vis.length) { lista.append(h('p', { class: 'texto-suave bit-vacio' }, 'No hay movimientos con esos filtros.')); cuenta.textContent = '0 movimientos'; mas.hidden = !hayMas; return; }
    lista.append(h('div', { class: 'bit-cab', 'aria-hidden': 'true' }, h('span', {}, 'Hora'), h('span', {}, 'Movimiento'), h('span', {}, 'Detalle'), h('span', {}, 'Realizado por')));
    const cuentaDia = new Map();
    for (const f of vis) { const d = diaDe(f.ocurrido_en); cuentaDia.set(d, (cuentaDia.get(d) || 0) + 1); }
    let diaActual = null;
    for (const f of vis) {
      const [etq, clase] = META[f.accion] || [f.accion, 'a-gris'];
      const d = diaDe(f.ocurrido_en);
      if (d !== diaActual) {
        diaActual = d;
        lista.append(h('div', { class: 'bit-dia' }, h('strong', {}, rotuloDia(d)), h('span', {}, `${cuentaDia.get(d)} movimiento${cuentaDia.get(d) > 1 ? 's' : ''}`)));
      }
      const { titulo, campos } = desglosar(f.resumen ?? f.accion);
      lista.append(h('div', { class: `bit-fila ${clase}` },
        h('div', { class: 'bit-hora' }, horaDe(f.ocurrido_en)),
        h('div', { class: 'bit-accion' }, h('span', { class: `chip-accion ${clase}` }, etq)),
        h('div', { class: 'bit-detalle' }, h('p', { class: 'bit-titulo' }, titulo),
          campos.length ? h('dl', { class: 'bit-campos' }, campos.map(([k, v]) => h('div', { class: `bit-campo${v.length > 38 ? ' bit-largo' : ''}` }, h('dt', {}, k), h('dd', {}, v)))) : null),
        h('div', { class: 'bit-quien' }, h('strong', {}, f.actor_nombre ?? 'Sistema'), f.actor_rol ? h('small', {}, ETQ_ROL[f.actor_rol] ?? f.actor_rol) : null)));
    }
    cuenta.textContent = `${vis.length} movimiento${vis.length === 1 ? '' : 's'} mostrado${vis.length === 1 ? '' : 's'}`;
    mas.hidden = !hayMas;
  };
  // Cada cambio de filtro consulta solo; si llega una respuesta vieja después de una nueva, se ignora.
  const cargar = async (reiniciar) => {
    const mio = ++turno;
    if (reiniciar) { filas = []; offset = 0; cuenta.textContent = 'Buscando…'; lista.classList.add('ocupada'); }
    try {
      const pagina = await api.auditoria({ desde: desde.value, hasta: hasta.value, accion: accion.value, texto: texto.value.trim(), desplazamiento: offset, tam: 100 });
      if (mio !== turno) return;
      filas = filas.concat(pagina); offset += pagina.length; hayMas = pagina.length === 100; pintar();
    } catch (e) { if (mio === turno) { cuenta.textContent = e.message || 'No se pudo consultar.'; } }
    finally { if (mio === turno) lista.classList.remove('ocupada'); }
  };
  const alCambiar = () => { estado.desde = desde.value; estado.hasta = hasta.value; estado.accion = accion.value; cargar(true); };
  desde.addEventListener('change', alCambiar); hasta.addEventListener('change', alCambiar); accion.addEventListener('change', alCambiar);
  texto.addEventListener('input', () => { estado.texto = texto.value; pintar(); clearTimeout(temporizador); temporizador = setTimeout(() => cargar(true), 400); });
  mas.addEventListener('click', () => cargar(false));
  llenar(raiz,
    h('p', { class: 'texto-suave' }, 'Registro automático de quién hizo cada cambio. No se puede modificar ni borrar. Los filtros se aplican solos al cambiarlos.'),
    h('div', { class: 'barra-herramientas barra-filtros' }, campo('Desde', desde), campo('Hasta', hasta), campo('Acción', accion), campo('Buscar', texto)), cuenta, lista, mas);
  await cargar(true);
}
