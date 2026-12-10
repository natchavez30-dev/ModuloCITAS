// Edge Function "login" — inicio de sesión seguro del Módulo de Citas CEDIS.
//
// Qué hace:
//  * accion "buscar":  busca proveedores por nombre (desde la primera letra) para el buscador del login.
//                      Nunca devuelve más de 8 y con límite de búsquedas por IP.
//  * accion "entrar":  valida usuario + contraseña con límite de intentos (5 fallos = 15 min de bloqueo),
//                      sin revelar si el usuario existe, y devuelve la sesión.
//
// Por qué existe: la cuenta de acceso real en Supabase Auth usa un correo interno "opaco"
// (derivado con una clave secreta, LOGIN_PEPPER) que nadie puede adivinar. Así, nadie puede
// saltarse este control atacando directamente a Supabase Auth.
//
// Variables necesarias (Supabase las inyecta, excepto las dos últimas):
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, LOGIN_PEPPER, ALLOWED_ORIGIN

import { createClient } from 'npm:@supabase/supabase-js@2';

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

const MAX_CUERPO = 4000;
const ERROR_GENERICO = 'Usuario o contraseña incorrectos.';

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

function ipDe(req: Request): string {
  const cf = req.headers.get('cf-connecting-ip');
  if (cf) return cf.trim();
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return 'desconocida';
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cabeceras(req) });
  if (req.method !== 'POST') return responder(req, 405, { error: 'Método no permitido.' });
  if (!PEPPER || PEPPER.length < 32) {
    console.error('LOGIN_PEPPER no está configurado (mínimo 32 caracteres).');
    return responder(req, 500, { error: 'El sistema no está configurado correctamente.' });
  }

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
  const ip = ipDe(req);

  try {
    // ---------- Buscador de proveedores ----------
    if (cuerpo.accion === 'buscar') {
      const q = sinAcentos(cuerpo.q);
      if (q.length < 1 || q.length > 80) return responder(req, 200, { coincidencias: [] });

      const lim = await admin.rpc('login_intentar', { p_clave: 'b:' + ip, p_max: 120, p_ventana_seg: 300, p_bloqueo_seg: 300 });
      if (lim.error) throw lim.error;
      if (!lim.data?.[0]?.permitido) return responder(req, 429, { error: 'Demasiadas búsquedas. Espera unos minutos.' });

      const { data, error } = await admin.from('perfiles').select('nombre, num_prov').eq('rol', 'proveedor').eq('activo', true).limit(2000);
      if (error) throw error;
      const coincidencias = (data ?? [])
        .filter((p: { nombre: string; num_prov: string | null }) => sinAcentos(p.nombre).includes(q) || (p.num_prov != null && sinAcentos(p.num_prov) === q))
        .map((p: { nombre: string }) => p.nombre)
        // primero los nombres cuyas palabras EMPIEZAN con lo escrito; luego los que solo lo contienen
        .sort((a: string, b: string) => {
          const rango = (n: string) => (sinAcentos(n).split(/[^a-z0-9]+/).some((w: string) => w.startsWith(q)) ? 0 : 1);
          return rango(a) - rango(b) || a.localeCompare(b, 'es');
        })
        .slice(0, 8);
      return responder(req, 200, { coincidencias });
    }

    // ---------- Inicio de sesión ----------
    if (cuerpo.accion === 'entrar') {
      const tipo = cuerpo.tipo;
      const usuario = typeof cuerpo.usuario === 'string' ? cuerpo.usuario : '';
      const password = typeof cuerpo.password === 'string' ? cuerpo.password : '';
      if ((tipo !== 'proveedor' && tipo !== 'personal') || !usuario || usuario.length > 160 || !password || password.length > 200) {
        return responder(req, 401, { error: ERROR_GENERICO });
      }
      const ref = `${tipo}:${normalizar(usuario)}`;
      const claveCuenta = 'u:' + (await sha256Hex(ref));

      // Se cuenta el intento ANTES de verificar (atómico en la base de datos).
      // La clave depende de lo que se escribió, exista o no el usuario: así el bloqueo
      // no revela qué usuarios existen.
      const [porIp, porCuenta] = await Promise.all([
        admin.rpc('login_intentar', { p_clave: 'ip:' + ip, p_max: 300, p_ventana_seg: 900, p_bloqueo_seg: 900 }),
        admin.rpc('login_intentar', { p_clave: claveCuenta, p_max: 5, p_ventana_seg: 900, p_bloqueo_seg: 900 }),
      ]);
      if (porIp.error) throw porIp.error;
      if (porCuenta.error) throw porCuenta.error;
      const bloqueo = [porIp.data?.[0], porCuenta.data?.[0]].find((r) => r && !r.permitido);
      if (bloqueo) {
        const min = Math.max(1, Math.ceil((bloqueo.espera_seg ?? 900) / 60));
        return responder(req, 429, { error: `Demasiados intentos. Intenta de nuevo en ${min} minuto(s).`, espera_seg: bloqueo.espera_seg });
      }

      // Buscar el perfil
      let perfil: { id: string; activo: boolean } | null = null;
      if (tipo === 'proveedor') {
        const { data, error } = await admin.from('perfiles').select('id, nombre, num_prov, activo').eq('rol', 'proveedor').limit(2000);
        if (error) throw error;
        // Sin importar mayúsculas ni acentos. Si dos proveedores solo difirieran en acentos
        // (ambiguo), no se acepta ninguno: deben elegirse del buscador.
        const buscado = sinAcentos(usuario);
        const coinciden = (data ?? []).filter((p: { nombre: string; num_prov: string | null }) =>
          sinAcentos(p.nombre) === buscado || (p.num_prov != null && sinAcentos(p.num_prov) === buscado));
        perfil = coinciden.length === 1 ? coinciden[0] : null;
      } else {
        // El personal entra con su nombre de usuario o, si lo tiene, con su correo.
        const u = normalizar(usuario);
        const { data, error } = await admin.from('perfiles').select('id, activo, usuario, correo_contacto')
          .in('rol', ['admin_principal', 'admin', 'directivo']).limit(2000);
        if (error) throw error;
        const hallados = (data ?? []).filter((p: { usuario: string | null; correo_contacto: string | null }) => p.usuario === u || p.correo_contacto === u);
        perfil = hallados.length === 1 ? hallados[0] : null;
      }

      // Siempre se hace la verificación contra Supabase Auth (aunque el usuario no exista)
      // para que el tiempo de respuesta no delate si el usuario existe.
      const idUsado = perfil?.id ?? '00000000-0000-0000-0000-000000000000';
      const email = await emailSintetico(PEPPER, idUsado);
      const resp = await fetch(`${URL_SB}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: ANON },
        body: JSON.stringify({ email, password }),
      });
      const sesion = await resp.json().catch(() => ({}));

      if (perfil?.activo && resp.ok && sesion.access_token && sesion.refresh_token) {
        await admin.rpc('login_exito', { p_clave: claveCuenta });
        return responder(req, 200, {
          access_token: sesion.access_token,
          refresh_token: sesion.refresh_token,
          expires_in: sesion.expires_in,
        });
      }
      return responder(req, 401, { error: ERROR_GENERICO });
    }

    return responder(req, 400, { error: 'Acción no válida.' });
  } catch (e) {
    // El detalle solo va al registro del servidor, nunca a la pantalla.
    console.error('login error:', e instanceof Error ? e.message : e);
    return responder(req, 500, { error: 'No se pudo completar la operación. Intenta de nuevo.' });
  }
});
