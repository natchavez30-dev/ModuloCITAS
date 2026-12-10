// Edge Function "admin-usuarios" — alta, importación, reinicio de contraseña y baja de usuarios.
//
// Solo la usan administradores desde la pantalla. La función:
//  1) verifica la sesión del que llama,
//  2) deja que la BASE DE DATOS decida si tiene permiso (funciones admin_registrar_perfil /
//     admin_actualizar_perfil, que respetan "solo el principal crea administradores", etc.),
//  3) solo entonces usa la llave de servicio para tocar la cuenta de acceso.
//
// Las contraseñas temporales se generan aquí, se muestran UNA sola vez y no se guardan en ningún lado.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

// <<COMPARTIDO>>
const ENC = new TextEncoder();

function aHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacHex(secreto: string, mensaje: string): Promise<string> {
  const llave = await crypto.subtle.importKey('raw', ENC.encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return aHex(await crypto.subtle.sign('HMAC', llave, ENC.encode(mensaje)));
}

async function sha256Hex(texto: string): Promise<string> {
  return aHex(await crypto.subtle.digest('SHA-256', ENC.encode(texto)));
}

// Correo interno de la cuenta de acceso: no se puede adivinar sin LOGIN_PEPPER.
async function emailSintetico(pepper: string, perfilId: string): Promise<string> {
  return `u-${(await hmacHex(pepper, 'email:' + perfilId)).slice(0, 40)}@citas.invalid`;
}

// Minúsculas, sin espacios dobles (para comparar nombres y correos).
function normalizar(t: unknown): string {
  return String(t ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

// Además quita acentos (para el buscador).
function sinAcentos(t: unknown): string {
  return normalizar(t).normalize('NFD').replace(/[̀-ͯ]/g, '');
}

// Contraseña temporal legible por teléfono: 3 grupos de 4, con mayúscula, minúscula, número y guion.
function generarPassword(): string {
  const letrasM = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const letrasm = 'abcdefghijkmnopqrstuvwxyz';
  const nums = '23456789';
  const todo = letrasM + letrasm + nums;
  const elegir = (alfabeto: string): string => {
    // muestreo sin sesgo
    const limite = 256 - (256 % alfabeto.length);
    const b = new Uint8Array(1);
    do { crypto.getRandomValues(b); } while (b[0] >= limite);
    return alfabeto[b[0] % alfabeto.length];
  };
  for (;;) {
    let s = '';
    for (let i = 0; i < 12; i++) s += elegir(todo);
    if (/[A-Z]/.test(s) && /[a-z]/.test(s) && /[0-9]/.test(s)) {
      return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
    }
  }
}
// <</COMPARTIDO>>

const URL_SB = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const PEPPER = Deno.env.get('LOGIN_PEPPER') ?? '';
const ORIGEN = Deno.env.get('ALLOWED_ORIGIN') ?? '';
// Además del sitio oficial, se permite la vista previa de la rama "main" (para probar cambios).
const ORIGENES = [ORIGEN, 'https://main--modulocitasproveedoressuperissste.netlify.app'].filter(Boolean);

const MAX_CUERPO = 60_000;
const MAX_IMPORTAR = 30; // por llamada (la pantalla las parte en lotes)
const ROLES = ['proveedor', 'admin', 'directivo'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class ErrorUsuario extends Error {}

function cabeceras(req: Request): Record<string, string> {
  const origen = req.headers.get('origin') ?? '';
  const permitido = ORIGENES.includes(origen) ? origen : '';
  return {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(permitido ? { 'Access-Control-Allow-Origin': permitido, 'Vary': 'Origin' } : {}),
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
}
function responder(req: Request, estado: number, cuerpo: unknown): Response {
  return new Response(JSON.stringify(cuerpo), { status: estado, headers: cabeceras(req) });
}

// Los errores de la base de datos con código P0001 / 42501 son mensajes pensados para el usuario.
function mensajeSeguro(e: { code?: string; message?: string } | null | undefined): string {
  if (e?.code === 'P0001' && e.message) return e.message;
  if (e?.code === '42501') return 'No tienes permiso para hacer esto.';
  console.error('error interno:', e?.code, e?.message);
  return 'No se pudo completar la operación.';
}

type Cliente = SupabaseClient;

async function crearUsuario(
  admin: Cliente, usuario: Cliente,
  d: { rol: string; nombre: string; tipo?: string | null; correo?: string | null; telefono?: string | null;
       usuario?: string | null; num_prov?: string | null; comprador?: string | null; tipo_entrega?: string | null },
): Promise<{ id: string; password_temporal: string }> {
  const password = generarPassword();
  // 1) cuenta de acceso con correo provisional
  const tmp = `tmp-${crypto.randomUUID()}@citas.invalid`;
  const c = await admin.auth.admin.createUser({ email: tmp, password, email_confirm: true });
  if (c.error || !c.data.user) {
    console.error('createUser:', c.error?.message);
    throw new ErrorUsuario('No se pudo crear la cuenta de acceso.');
  }
  const id = c.data.user.id;
  try {
    // 2) correo interno definitivo (opaco, derivado del id)
    const u = await admin.auth.admin.updateUserById(id, { email: await emailSintetico(PEPPER, id), email_confirm: true });
    if (u.error) throw new Error('updateUserById: ' + u.error.message);
    // 3) perfil: la BASE DE DATOS valida permisos y reglas
    const r = await usuario.rpc('admin_registrar_perfil', {
      p_id: id, p_rol: d.rol, p_nombre: d.nombre,
      p_tipo: d.rol === 'proveedor' ? d.tipo : null, p_correo: d.correo ?? null, p_telefono: d.telefono ?? null,
      p_usuario: d.usuario ?? null, p_num_prov: d.num_prov ?? null, p_comprador: d.comprador ?? null, p_tipo_entrega: d.tipo_entrega ?? null,
    });
    if (r.error) throw r.error;
  } catch (e) {
    await admin.auth.admin.deleteUser(id).catch(() => {}); // no dejar cuentas huérfanas
    if (e && typeof e === 'object' && 'code' in e) throw new ErrorUsuario(mensajeSeguro(e as { code?: string; message?: string }));
    console.error('crearUsuario:', e instanceof Error ? e.message : e);
    throw new ErrorUsuario('No se pudo crear el usuario.');
  }
  return { id, password_temporal: password };
}

function validarDatos(d: Record<string, unknown>) {
  const rol = String(d.rol ?? '');
  const nombre = String(d.nombre ?? '').trim();
  const tipo = d.tipo == null ? null : String(d.tipo);
  const correo = d.correo == null || String(d.correo).trim() === '' ? null : String(d.correo).trim().toLowerCase();
  const telefono = d.telefono == null || String(d.telefono).trim() === '' ? null : String(d.telefono).trim();
  const limpio = (v: unknown, max: number, etq: string): string | null => {
    const t = v == null ? '' : String(v).trim();
    if (t.length > max) throw new ErrorUsuario(`${etq} es demasiado largo.`);
    return t === '' ? null : t;
  };
  const usuario = d.usuario == null || String(d.usuario).trim() === '' ? null : String(d.usuario).trim().toLowerCase();
  const num_prov = rol === 'proveedor' ? limpio(d.num_prov, 20, 'El No. de proveedor') : null;
  const comprador = rol === 'proveedor' ? limpio(d.comprador, 120, 'El comprador') : null;
  const tipo_entrega = rol === 'proveedor' ? limpio(d.tipo_entrega, 80, 'El tipo de entrega') : null;
  if (!ROLES.includes(rol)) throw new ErrorUsuario('Rol no válido.');
  if (nombre.length < 2 || nombre.length > 120) throw new ErrorUsuario('El nombre debe tener entre 2 y 120 caracteres.');
  if (rol === 'proveedor' && tipo !== 'basico' && tipo !== 'volumen') throw new ErrorUsuario('Indica si el proveedor es básico o de volumen.');
  if (correo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo)) throw new ErrorUsuario('El correo no es válido.');
  if (rol !== 'proveedor' && !usuario) throw new ErrorUsuario('Indica el nombre de usuario con el que iniciará sesión.');
  if (usuario && !/^[a-z0-9][a-z0-9._-]{2,39}$/.test(usuario)) throw new ErrorUsuario('El nombre de usuario debe tener de 3 a 40 caracteres: letras sin acento, números, punto, guion o guion bajo (sin espacios).');
  if (telefono && telefono.length > 30) throw new ErrorUsuario('El teléfono es demasiado largo.');
  return { rol, nombre, tipo, correo, telefono, usuario: rol === 'proveedor' ? null : usuario, num_prov, comprador, tipo_entrega };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cabeceras(req) });
  if (req.method !== 'POST') return responder(req, 405, { error: 'Método no permitido.' });
  if (!PEPPER || PEPPER.length < 32) {
    console.error('LOGIN_PEPPER no está configurado (mínimo 32 caracteres).');
    return responder(req, 500, { error: 'El sistema no está configurado correctamente.' });
  }

  // 1) Sesión del que llama
  const auth = req.headers.get('authorization') ?? '';
  const jwt = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!jwt) return responder(req, 401, { error: 'Sesión requerida.' });

  let cuerpo: Record<string, unknown>;
  try {
    const texto = await req.text();
    if (texto.length > MAX_CUERPO) return responder(req, 413, { error: 'Solicitud demasiado grande.' });
    cuerpo = JSON.parse(texto);
    if (typeof cuerpo !== 'object' || cuerpo === null) throw new Error('formato');
  } catch {
    return responder(req, 400, { error: 'Solicitud no válida.' });
  }

  const admin = createClient(URL_SB, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: sesion, error: errSesion } = await admin.auth.getUser(jwt);
  if (errSesion || !sesion.user) return responder(req, 401, { error: 'Sesión no válida o vencida.' });

  // Filtro previo: solo administradores activos (y sin contraseña temporal pendiente) pasan de aquí.
  // Así un proveedor no puede ni siquiera provocar la creación/borrado de cuentas de acceso.
  const yo = await admin.from('perfiles').select('rol, activo, debe_cambiar_password').eq('id', sesion.user.id).limit(1);
  const perfilYo = yo.data?.[0];
  if (yo.error || !perfilYo || !perfilYo.activo || perfilYo.debe_cambiar_password ||
      (perfilYo.rol !== 'admin_principal' && perfilYo.rol !== 'admin')) {
    return responder(req, 403, { error: 'No tienes permiso para hacer esto.' });
  }

  // Cliente que actúa COMO el usuario: la base de datos sabe quién es (permisos y bitácora).
  const usuario = createClient(URL_SB, ANON, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    switch (cuerpo.accion) {
      case 'crear': {
        const d = validarDatos(cuerpo);
        const r = await crearUsuario(admin, usuario, d);
        return responder(req, 200, { id: r.id, nombre: d.nombre, rol: d.rol, password_temporal: r.password_temporal });
      }

      case 'importar': {
        const filas = Array.isArray(cuerpo.filas) ? cuerpo.filas : null;
        if (!filas || filas.length === 0 || filas.length > MAX_IMPORTAR) {
          return responder(req, 400, { error: `Envía entre 1 y ${MAX_IMPORTAR} filas por lote.` });
        }
        const resultados = [];
        for (const f of filas) {
          const nombre = String((f as Record<string, unknown>)?.nombre ?? '').trim();
          try {
            const d = validarDatos({ ...(f as Record<string, unknown>), rol: 'proveedor' });
            const r = await crearUsuario(admin, usuario, d);
            resultados.push({ nombre: d.nombre, tipo: d.tipo, num_prov: d.num_prov, ok: true, password_temporal: r.password_temporal });
          } catch (e) {
            resultados.push({ nombre, ok: false, error: e instanceof ErrorUsuario ? e.message : 'Error inesperado.' });
          }
        }
        return responder(req, 200, { resultados });
      }

      case 'reiniciar_password': {
        const id = String(cuerpo.id ?? '');
        if (!UUID.test(id)) return responder(req, 400, { error: 'Usuario no válido.' });
        // Primero la base de datos decide si tiene permiso (y marca que debe cambiarla).
        const r = await usuario.rpc('admin_reiniciar_password', { p_id: id });
        if (r.error) return responder(req, 400, { error: mensajeSeguro(r.error) });
        const password = generarPassword();
        const u = await admin.auth.admin.updateUserById(id, { password });
        if (u.error) {
          console.error('reiniciar_password:', u.error.message);
          return responder(req, 500, { error: 'No se pudo cambiar la contraseña.' });
        }
        return responder(req, 200, { id, password_temporal: password });
      }

      case 'activar': {
        const id = String(cuerpo.id ?? '');
        if (!UUID.test(id) || typeof cuerpo.activo !== 'boolean') return responder(req, 400, { error: 'Datos no válidos.' });
        const r = await usuario.rpc('admin_actualizar_perfil', { p_id: id, p_activo: cuerpo.activo });
        if (r.error) return responder(req, 400, { error: mensajeSeguro(r.error) });
        const u = await admin.auth.admin.updateUserById(id, { ban_duration: cuerpo.activo ? 'none' : '876000h' });
        if (u.error) console.error('activar/ban:', u.error.message); // la base de datos ya lo bloquea aunque falle el ban
        return responder(req, 200, { id, activo: cuerpo.activo });
      }

      default:
        return responder(req, 400, { error: 'Acción no válida.' });
    }
  } catch (e) {
    if (e instanceof ErrorUsuario) return responder(req, 400, { error: e.message });
    console.error('admin-usuarios error:', e instanceof Error ? e.message : e);
    return responder(req, 500, { error: 'No se pudo completar la operación.' });
  }
});
