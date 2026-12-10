# Módulo de Citas CEDIS · SUPERISSSTE

Sistema de citas para proveedores del CEDIS. Seguro por diseño: toda regla de negocio y permiso vive en la base de datos (PostgreSQL con RLS) y no se puede saltar desde el navegador.

## Qué trae
- **Proveedor**: ve disponibilidad, agenda (máx. 1 por día y 3 activas), ve y solicita cambio de sus citas, comprobante imprimible, botón que abre el correo de confirmación ya redactado (Outlook web / app de correo).
- **Administrador**: agenda semanal, crear/mover/cancelar citas, marcar "no entregó", bloquear días, solicitudes de cambio, alta/importación de proveedores, reportes, bitácora.
- **Administrador principal** (uno): además crea administradores y directivos y cambia la configuración (horarios, cupos, anticipación).
- **Directivo**: solo lectura de todo, incluida la bitácora de quién cambió qué.
- Reglas: lun–mié hasta 5 básicos/día; jue–vie hasta 2 de volumen/día (los básicos se abren jue/vie un día antes a las 15:00 si no hay de volumen); bloques de 2 h (9, 11, 13, 15, 17); sin traslapes garantizados por la base de datos.

## Puesta en marcha (una sola vez)
1. **Supabase**: crea un proyecto en supabase.com (plan Free). Guarda la contraseña de la base.
2. **Esquema**: en *SQL Editor* pega y ejecuta `supabase/migrations/001_citas_cedis.sql`.
3. **Auth** (Authentication > Providers/Settings): desactiva *Allow new users to sign up*; longitud mínima de contraseña 10; exige letras y números.
4. **Secretos** de las funciones (Edge Functions > Secrets):
   - `LOGIN_PEPPER`: texto aleatorio largo (≥ 32 caracteres). **Guárdalo en lugar seguro; si lo pierdes nadie podrá iniciar sesión.**
   - `ALLOWED_ORIGIN`: la dirección de tu sitio, ej. `https://citas-cedis.netlify.app` (sin diagonal final).
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY` ya las inyecta Supabase.
5. **Funciones** (con la CLI de Supabase): `supabase functions deploy login --no-verify-jwt` y `supabase functions deploy admin-usuarios --no-verify-jwt` (la verificación la hacen las propias funciones y la base).
6. **Primer administrador principal** (dentro de `web/`, después de `npm install`): `SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... LOGIN_PEPPER=... node crear-admin-principal.mjs "Tu Nombre" tu.correo@issste.gob.mx` (la llave service_role se usa solo aquí, nunca en la web).
7. **Interfaz**: en `web/` corre `npm install`, copia `public/config.example.js` a `public/config.js` y pon tu `SUPABASE_URL` y la llave **anon/publishable** (pública por diseño). `npm run build` genera `web/dist`. Sube esa carpeta a Netlify (arrastrar y soltar). Incluye `_headers` con CSP y cabeceras de seguridad.
8. Entra como principal → *Usuarios* → importa los proveedores pegando desde Excel y descarga el CSV de contraseñas temporales (cada quien deberá cambiarla al primer ingreso).

## Mantenimiento imprescindible (plan gratuito)
- **Respaldo**: Supabase Free no respalda. Corre `scripts/respaldo.sh` al menos semanal (idealmente diario) y guarda el archivo fuera de Supabase.
- **Pausa por inactividad**: el proyecto se pausa tras ~1 semana sin actividad. Programa un ping diario (p. ej. cron-job.org, gratis) a `https://TU-PROYECTO.supabase.co/rest/v1/` con el header `apikey: TU-LLAVE-ANON`.
- Cambiar `LOGIN_PEPPER` invalida el acceso de todos: solo hazlo con un plan de reinicio de contraseñas.

## Correos de confirmación
Hoy es un botón que abre el correo redactado desde la sesión de quien agenda (no se envía solo). Para envío automático desde la cuenta institucional hay que pedir a TI un registro de aplicación con Microsoft Graph (Outlook ya no es confiable por SMTP básico).

## Pruebas
`tests/` (base de datos, funciones y reglas) y `e2e/` (Chrome real contra un simulador local). Ver `tests/package.json`.

## Cómo se publica

- `main`: cambios en prueba. Netlify los muestra en https://main--modulocitasproveedoressuperissste.netlify.app (vista previa, sin costo).
- `produccion`: versión oficial. Solo cuando esta rama cambia se publica el sitio real (15 créditos de Netlify por publicación).
