import { createClient } from '@supabase/supabase-js';

const cfg = window.CITAS_CONFIG || {};
export const configurado = Boolean(cfg.SUPABASE_URL && cfg.SUPABASE_KEY);

// La sesión se guarda en localStorage: sigue abierta aunque se cierre la pestaña o el navegador,
// y solo termina con "Cerrar sesión". Se renueva sola mientras se use.
export const sb = configurado
  ? createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY, {
      auth: { storage: window.localStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    })
  : null;

export class ErrorApp extends Error {
  constructor(mensaje, extra = {}) { super(mensaje); Object.assign(this, extra); }
}

// Convierte errores técnicos en mensajes entendibles. Los mensajes de las reglas de negocio
// (código P0001) están escritos para el usuario; cualquier otra cosa se muestra genérica.
function limpiar(error) {
  const code = error?.code, msg = error?.message || '';
  if (code === 'P0001' && msg) {
    // El servidor avisa (sin hacer el cambio) cuando hay citas de por medio: el administrador decide.
    let m = msg.match(/^HAY_CITAS\|(\d+)\|([\s\S]*)$/);
    if (m) return new ErrorApp(m[2], { hayCitas: Number(m[1]) });
    m = msg.match(/^AVISO\|([\s\S]*)$/);
    if (m) return new ErrorApp(m[1], { aviso: true });
    return new ErrorApp(msg);
  }
  if (code === '42501') return new ErrorApp('No tienes permiso para hacer esto.');
  if (code === 'PGRST301' || /jwt|token/i.test(msg)) {
    window.dispatchEvent(new CustomEvent('sesion-vencida'));
    return new ErrorApp('Tu sesión venció. Inicia sesión de nuevo.');
  }
  console.error('Error técnico:', code, msg);
  return new ErrorApp('Ocurrió un error. Intenta de nuevo; si continúa, avisa al administrador.');
}

export async function rpc(nombre, args = {}) {
  const { data, error } = await sb.rpc(nombre, args);
  if (error) throw limpiar(error);
  return data;
}
async function leer(consulta) {
  const { data, error } = await consulta;
  if (error) throw limpiar(error);
  return data;
}

// ---------- Funciones de servidor (login y usuarios) ----------
async function funcion(nombre, cuerpo, token) {
  let r;
  try {
    r = await fetch(`${cfg.SUPABASE_URL}/functions/v1/${nombre}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_KEY, Authorization: `Bearer ${token || cfg.SUPABASE_KEY}` },
      body: JSON.stringify(cuerpo),
    });
  } catch { throw new ErrorApp('No hay conexión con el servidor. Revisa tu internet.'); }
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErrorApp(datos.error || 'No se pudo completar la operación.');
  return datos;
}
export async function buscarProveedores(q) {
  return (await funcion('login', { accion: 'buscar', q })).coincidencias || [];
}
export async function entrar(tipo, usuario, password) {
  const s = await funcion('login', { accion: 'entrar', tipo, usuario, password });
  const { error } = await sb.auth.setSession({ access_token: s.access_token, refresh_token: s.refresh_token });
  if (error) throw new ErrorApp('No se pudo iniciar la sesión. Intenta de nuevo.');
}
export async function admin(accion, datos = {}) {
  const { data } = await sb.auth.getSession();
  if (!data.session) throw new ErrorApp('Tu sesión venció. Inicia sesión de nuevo.');
  return funcion('admin-usuarios', { accion, ...datos }, data.session.access_token);
}
export const cerrarSesion = () => sb.auth.signOut();
export async function cambiarPassword(nueva) {
  const { error } = await sb.auth.updateUser({ password: nueva });
  if (error) {
    if (/same|different|igual/i.test(error.message)) throw new ErrorApp('La nueva contraseña debe ser distinta a la temporal.');
    if (/weak|password|short|character/i.test(error.message)) throw new ErrorApp('La contraseña no cumple los requisitos de seguridad. Usa más caracteres, mayúsculas, minúsculas y números.');
    throw limpiar(error);
  }
  await rpc('marcar_password_cambiado');
}

// ---------- Lecturas ----------
export async function miPerfil() {
  const { data } = await sb.auth.getSession();
  if (!data.session) return null;
  const uid = data.session.user.id;
  const filas = await leer(sb.from('perfiles').select('*').eq('id', uid).limit(1));
  return filas[0] ?? null;
}
export async function configCitas() {
  return (await leer(sb.from('citas_config').select('*').limit(1)))[0];
}
export const listaPerfiles = () => leer(sb.from('perfiles').select('*').order('nombre', { ascending: true }).limit(2000));
export const citasRango = (desde, hasta) =>
  leer(sb.from('citas').select('*').gte('fecha', desde).lte('fecha', hasta).order('fecha').order('hora').limit(2000));
export const citasPorIds = (ids) => (ids.length ? leer(sb.from('citas').select('*').in('id', ids).limit(2000)) : Promise.resolve([]));
export const misCitas = () => leer(sb.from('citas').select('*').order('fecha', { ascending: false }).limit(300));
export const bloqueosRango = (desde, hasta) =>
  leer(sb.from('bloqueos').select('*').gte('fecha', desde).lte('fecha', hasta).order('fecha').limit(100));
export const feriadosRango = (desde, hasta) =>
  leer(sb.from('feriados').select('*').gte('fecha', desde).lte('fecha', hasta).limit(50));
export const bloqueosHorasRango = (desde, hasta) =>
  leer(sb.from('bloqueos_horas').select('*').gte('fecha', desde).lte('fecha', hasta).order('fecha').order('hora').limit(200));
export const cuposRango = (desde, hasta) =>
  leer(sb.from('cupos_dia').select('*').gte('fecha', desde).lte('fecha', hasta).limit(50));
export const citasPorConfirmar = () =>
  leer(sb.from('citas').select('*').eq('estado', 'pendiente').order('fecha').order('hora').limit(300));
// Insignia del menú: solicitudes de cambio pendientes + citas de básicos por confirmar
export async function contarPendientes() {
  const [a, b] = await Promise.all([
    leer(sb.from('citas_solicitudes').select('id').eq('estado', 'pendiente').limit(500)),
    leer(sb.from('citas').select('id').eq('estado', 'pendiente').limit(500)),
  ]);
  return a.length + b.length;
}
export const solicitudes = () => leer(sb.from('citas_solicitudes').select('*').order('creada_en', { ascending: false }).limit(300));
export const disponibilidad = (desde, hasta) => rpc('disponibilidad', { p_desde: desde, p_hasta: hasta });
export const reporte = (desde, hasta) => rpc('reporte_proveedores', { p_desde: desde, p_hasta: hasta });
export const historialDe = (registroId) =>
  leer(sb.from('auditoria').select('*').eq('registro_id', registroId).order('ocurrido_en', { ascending: false }).limit(100));
const OCULTAS = ['perfiles_insert', 'perfiles_edicion', 'perfiles_update', 'password_propia', 'perfiles_delete'];
export function auditoria({ desde, hasta, accion, texto, desplazamiento = 0, tam = 100 }) {
  let q = sb.from('auditoria').select('*').order('ocurrido_en', { ascending: false });
  if (desde) q = q.gte('ocurrido_en', `${desde}T00:00:00-06:00`);
  if (hasta) q = q.lte('ocurrido_en', `${hasta}T23:59:59-06:00`);
  if (accion) q = q.eq('accion', accion);
  else q = q.not('accion', 'in', `(${OCULTAS.join(',')})`);
  const t = String(texto ?? '').trim().replace(/[%,()*\\]/g, ' ');
  if (t) q = q.ilike('resumen', `%${t}%`);
  return leer(q.range(desplazamiento, desplazamiento + tam - 1));
}

// ---- Funciones agrupadas (en esta versión son varias consultas; la de Apps Script las junta en una sola llamada) ----
export const invalidar = () => {};
export const nuevaPantalla = (_ignorar) => {};
export const renovarPantalla = () => {};
export const precargar = () => {};
// Despierta la función de inicio de sesión mientras la persona escribe (la primera búsqueda ya no espera el arranque)
export const calentar = () => funcion('login', { accion: 'buscar', q: '' }).catch(() => {});
export async function inicio() {
  const perfil = await miPerfil(); if (!perfil) return null;
  const listo = perfil.activo && !perfil.debe_cambiar_password;
  const config = listo ? await configCitas() : null;
  const esStaff = perfil.rol !== 'proveedor';
  const pendientes = listo && esStaff ? await contarPendientes() : 0;
  return { perfil, config, pendientes };
}
export async function vistaAgenda(desde, hasta) {
  const [citas, bloqueos, perfiles, sols, feriados, horasBloq, cupos] = await Promise.all([
    citasRango(desde, hasta), bloqueosRango(desde, hasta), listaPerfiles(), solicitudes(),
    feriadosRango(desde, hasta), bloqueosHorasRango(desde, hasta), cuposRango(desde, hasta)]);
  return { citas, bloqueos, perfiles, solicitudes: sols, feriados, horasBloq, cupos };
}
export async function vistaSolicitudes() {
  const sols = await solicitudes();
  const [perfiles, citas, porConfirmar] = await Promise.all([listaPerfiles(), citasPorIds([...new Set(sols.map((x) => x.cita_id))]), citasPorConfirmar()]);
  return { solicitudes: sols, citas, perfiles, porConfirmar };
}
export async function vistaAgendar(desde, hasta) { const [filas, mias] = await Promise.all([disponibilidad(desde, hasta), misCitas()]); return { filas, mias }; }
export async function vistaMisCitas() { const [citas, sols] = await Promise.all([misCitas(), solicitudes()]); return { citas, solicitudes: sols }; }
