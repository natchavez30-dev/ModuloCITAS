// Utilidades de fechas. Todas las fechas viajan como texto "AAAA-MM-DD" (hora del centro de México).
const TZ = 'America/Mexico_City';
const DIAS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const partes = (iso) => iso.split('-').map(Number);

export function hoyMX(ahora = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ahora);
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
export function sumarDias(iso, n) {
  const [y, m, d] = partes(iso);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
// 1 = lunes … 7 = domingo
export function diaSemana(iso) {
  const [y, m, d] = partes(iso);
  return ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1;
}
export const nombreDia = (iso) => DIAS[diaSemana(iso) - 1];
export const lunesDe = (iso) => sumarDias(iso, -(diaSemana(iso) - 1));
export function etiquetaDia(iso) {
  const [, m, d] = partes(iso);
  return `${nombreDia(iso)} ${d} de ${MESES[m - 1]}`;
}
export function etiquetaCorta(iso) {
  const [, m, d] = partes(iso);
  return `${d} ${MESES[m - 1].slice(0, 3)}`;
}
export const mayus = (t) => t.charAt(0).toUpperCase() + t.slice(1);
// Cada bloque dura 2 horas; una cita de volumen ocupa 2 bloques seguidos (4 horas)
export const rangoHora = (h, bloques = 1) => `${h}:00 – ${h + 2 * bloques}:00`;
// Los proveedores de volumen agendan por turno fijo: mañana 9:00-13:00 y tarde 13:00-17:00
export const nombreTurno = (h) => (h < 13 ? 'Mañana' : 'Tarde');
export const etiquetaHorario = (h, bloques = 1) => (bloques >= 2 ? `Turno ${nombreTurno(h).toLowerCase()} · ${rangoHora(h, bloques)}` : rangoHora(h, bloques));
export function fechaHoraLocal(ts) {
  return new Intl.DateTimeFormat('es-MX', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }).format(new Date(ts));
}
// Rango de fechas del mes que contiene a `iso`
export function mesDe(iso) {
  const [y, m] = partes(iso);
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { desde: `${y}-${mm}-01`, hasta: `${y}-${mm}-${String(ultimo).padStart(2, '0')}` };
}
