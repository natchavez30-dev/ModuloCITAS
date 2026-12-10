import { confirmar } from './ui.js';

export const CANCELADO = Symbol('cancelado');

// Ejecuta una acción del administrador. Si el servidor avisa que hay citas de por medio (HAY_CITAS)
// o un aviso (AVISO), le pregunta qué quiere hacer y, si acepta, repite la acción con `forzar = true`.
export async function conDecision(accion, { si = 'Sí, continuar', detalle = null } = {}) {
  try { return await accion(false); }
  catch (e) {
    if (!e.hayCitas && !e.aviso) throw e;
    const ok = await confirmar(e.message, { si, no: 'No, mejor no', detalle: e.hayCitas
      ? (detalle || 'Las citas ya agendadas se respetan (no se cancelan). Si prefieres, ciérrala primero: cancela o mueve esas citas y vuelve a intentarlo.')
      : detalle });
    if (!ok) return CANCELADO;
    return accion(true);
  }
}
