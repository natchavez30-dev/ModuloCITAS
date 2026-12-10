# Módulo de Citas CEDIS — versión Google Sheets + Apps Script

Tres archivos: `Codigo.gs` (servidor y reglas), `Index.html` (pantallas, ya empaquetado) y `appsscript.json` (opcional).

## Instalación (≈20 minutos, todo desde el navegador)
1. Crea una **hoja de cálculo nueva** en tu Google Drive y nómbrala "Citas CEDIS". **No la compartas con nadie** (guarda contraseñas cifradas).
2. En la hoja: **Extensiones → Apps Script**.
3. Borra el contenido de `Código.gs` y pega todo `Codigo.gs`. (Puedes renombrar el archivo a `Codigo`.)
4. Botón **+ → HTML** → nómbralo exactamente `Index` y pega todo el contenido de `Index.html`.
5. (Opcional) Ajustes del proyecto (engrane) → activa "Mostrar archivo de manifiesto appsscript.json" y pega el contenido de `appsscript.json`.
6. Guarda (💾). Arriba elige la función **instalar** y pulsa **Ejecutar**. La primera vez Google pide permisos: *Revisar permisos → tu cuenta → Configuración avanzada → Ir a (proyecto) → Permitir*. Es normal: es tu propio script.
7. Regresa a la hoja y recárgala: aparece el menú **Citas CEDIS**. Elige **2. Crear administrador principal**, escribe tu nombre, un nombre de usuario (ej. nataly.guerrero) y, si quieres, tu correo; te muestra una **contraseña temporal** (anótala).
8. En Apps Script: **Implementar → Nueva implementación → Tipo: Aplicación web** →
   - Ejecutar como: **Yo**
   - Quién tiene acceso: **Cualquier persona**
   Pulsa **Implementar** y copia la **URL de la aplicación web** (termina en `/exec`).
9. Abre esa URL, entra en **Personal ISSSTE** con tu usuario y la contraseña temporal, y crea tu contraseña.
10. En **Usuarios → Importar desde Excel** pega tu lista de proveedores, descarga o copia las contraseñas temporales y envíaselas a cada proveedor junto con la URL.

## Cada vez que cambies el código
Implementar → **Administrar implementaciones** → lápiz → Versión: **Nueva versión** → Implementar. (La URL se conserva.) Si solo editas `Index.html` o `Codigo.gs` sin publicar versión nueva, los usuarios siguen viendo la anterior.

## Importante
- Las hojas **Perfiles** y **Auditoria** son el corazón del sistema: no las edites a mano ni las compartas. Para cambios usa la pantalla.
- Haz **copia de la hoja** seguido (Archivo → Hacer una copia) o activa el historial de versiones; una copia semanal es lo mínimo.
- Cuotas de Google: un mismo usuario puede tener 30 ejecuciones simultáneas, y como el sistema corre "como tú" cuenta todo el tráfico de proveedores junto. Con ~100 proveedores que entran en momentos distintos no debería haber problema; si muchos entran exactamente a la vez, algunos verán "muy ocupado" y reintentan.
- Si olvidas tu contraseña de principal: menú Citas CEDIS → *Reiniciar contraseña del administrador principal*.
- Para pasar a Supabase/Netlify más adelante, los datos de las hojas se exportan a CSV e importan a las tablas equivalentes.

## Pruebas
`prueba/` contiene 19 pruebas del servidor con un simulador de Google Sheets (se corren con `node --test prueba/reglas.test.mjs`).


## Actualizar a la versión con No. Prov / Comprador / Tipo de entrega y usuarios
1. Reemplaza el contenido de `Codigo.gs` y de `Index.html` con los nuevos.
2. En la hoja: menú **Citas CEDIS → 1. Instalar / reparar hojas** (agrega las columnas nuevas, no borra nada).
3. **Implementar → Administrar implementaciones → ✏️ → Versión: Nueva versión → Implementar** (la URL no cambia).
4. Quienes ya existían siguen entrando igual; al personal existente asígnale un usuario con **Usuarios → Personal → Editar** (solo el administrador principal).

Importar proveedores: columnas en este orden **No. Prov, Proveedor, Comprador, Tipo de entrega, Tipo** (Tipo = básico o volumen); Correo y Teléfono son opcionales (columnas 6 y 7). Puedes incluir o no la fila de encabezados.


## Actualizar a la versión rediseñada y más rápida
Mismos 4 pasos de arriba (pegar `Codigo.gs` e `Index.html`, **Instalar / reparar hojas**, nueva versión de la implementación).
Novedades: se agregó la función `onEdit` (descarta la caché si alguien edita la hoja a mano) y las lecturas usan caché; no hace falta ninguna autorización nueva.
- Si editas celdas de la hoja a mano, la app lo refleja de inmediato (o, como máximo, en 5 minutos).
- El botón **Actualizar** de la barra pide los datos de nuevo; sin él, los datos de otras personas pueden tardar hasta 20–120 s en verse.


## Más velocidad: "modo rápido" (una sola vez)
Después de pegar los archivos y de **Instalar / reparar hojas**, en la hoja usa el menú **Citas CEDIS → 3. Activar modo rápido (recomendado)**.
Google pedirá un permiso nuevo (administrar disparadores del proyecto): acéptalo igual que la vez anterior.
Cada 5 minutos deja listos los datos para que nadie espere la lectura en frío de las hojas. Para quitarlo: **Desactivar modo rápido**.

Al pie de la app aparece "Última consulta: X s en total, Y ms en el servidor": si algo se siente lento, mándame esa línea (tiempo total vs. tiempo del servidor indica dónde está la demora).

Bitácora: ahora solo muestra "Contraseña reiniciada" para los usuarios (las altas, ediciones y cambios propios de contraseña se siguen guardando en la hoja Auditoria, pero ya no se ven en la app).
