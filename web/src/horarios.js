// Horarios libres de un día para una cita de N bloques (los de volumen solo van por turno).
import * as api from './api.js';

export async function horasLibres(fecha, bloques = 1, turnos = [9, 13]) {
  const filas = await api.disponibilidad(fecha, fecha);
  const libre = (x) => filas.some((f) => f.hora === x && f.estado === 'libre');
  const horas = filas.filter((x) => x.estado === 'libre' && (bloques < 2 || turnos.includes(x.hora))
    && Array.from({ length: bloques }, (_, k) => libre(x.hora + 2 * k)).every(Boolean)).map((x) => x.hora);
  const bloq = filas.find((x) => x.estado === 'bloqueado');
  const mensaje = horas.length ? '' : filas.length && filas.every((x) => x.estado === 'bloqueado') ? 'Ese día no está disponible.' : filas.length ? 'No hay horarios libres ese día.' : 'El CEDIS no recibe citas ese día.';
  return { horas, mensaje, bloq };
}
