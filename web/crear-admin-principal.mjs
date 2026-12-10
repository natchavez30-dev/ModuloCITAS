// Crea al ADMINISTRADOR PRINCIPAL (una sola vez). Se corre en tu computadora, no en el navegador.
// Uso:
//   SUPABASE_URL=https://xxxx.supabase.co SUPABASE_SERVICE_ROLE_KEY=... LOGIN_PEPPER=... \
//   node crear-admin-principal.mjs "Nombre Completo" correo@issste.gob.mx
// Imprime una contraseña temporal; al entrar por primera vez el sistema te pedirá cambiarla.
import { createClient } from '@supabase/supabase-js';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, LOGIN_PEPPER } = process.env;
const [nombre, correo] = process.argv.slice(2);
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !LOGIN_PEPPER || LOGIN_PEPPER.length < 32 || !nombre || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo || '')) {
  console.error('Faltan datos. Revisa el uso al inicio de este archivo (LOGIN_PEPPER debe tener al menos 32 caracteres).'); process.exit(1);
}
const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const pass = 'Tmp' + randomBytes(9).toString('base64url').replace(/[-_]/g, 'x') + '7aB';
const c = await sb.auth.admin.createUser({ email: `tmp-${randomUUID()}@citas.invalid`, password: pass, email_confirm: true });
if (c.error) { console.error('No se pudo crear la cuenta:', c.error.message); process.exit(1); }
const id = c.data.user.id;
const opaco = `u-${createHmac('sha256', LOGIN_PEPPER).update('email:' + id).digest('hex').slice(0, 40)}@citas.invalid`; // igual que las funciones
const u = await sb.auth.admin.updateUserById(id, { email: opaco, email_confirm: true });
const p = u.error ? u : await sb.from('perfiles').insert({ id, rol: 'admin_principal', nombre, correo_contacto: correo.toLowerCase(), debe_cambiar_password: true });
if (p.error) { await sb.auth.admin.deleteUser(id); console.error('No se pudo crear el perfil:', p.error.message); process.exit(1); }
console.log(`\nAdministrador principal creado.\n  Entra con: ${correo.toLowerCase()}  (pestaña "Personal SUPERISSSTE")\n  Contraseña temporal: ${pass}\n`);
