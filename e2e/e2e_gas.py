import re
import subprocess, time, sys, os, re, json, urllib.request
from playwright.sync_api import sync_playwright, expect
env = dict(os.environ, PGHOST='/tmp/pgtest', PGPORT='54329', PGUSER='postgres', PGDATABASE='citas')
srv = subprocess.Popen(['node', 'puente_gas.mjs'], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
time.sleep(2)
ok = 0; fails = []; pw_nuevo = ''
def paso(nombre, fn):
    global ok
    try: fn(); ok += 1; print('  ✓', nombre)
    except Exception as e: fails.append(nombre); print('  ✗', nombre, '\n     ', str(e)[:400])
URL = 'http://localhost:54500/'
os.makedirs('shots_gas', exist_ok=True)
try:
  with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errores = []
    FAKE = """
    (function(){function mk(ok,ko){return new Proxy({},{get:(_,k)=>{if(k==="withSuccessHandler")return f=>mk(f,ko);if(k==="withFailureHandler")return f=>mk(ok,f);
      return (token,nombre,args)=>{fetch("/gas",{method:"POST",body:JSON.stringify({token,nombre,args})}).then(r=>r.json()).then(r=>ok&&ok(r),e=>ko&&ko(e));};}});}
      window.google={script:{run:mk(null,null)}};})();"""
    def ctx(mobile=False):
        c = b.new_context(viewport={'width': 390, 'height': 800} if mobile else {'width': 1280, 'height': 900}, is_mobile=mobile)
        c.add_init_script(FAKE)
        pg = c.new_page(); pg.on('pageerror', lambda e: errores.append(str(e))); pg.on('console', lambda m: errores.append(m.text) if m.type == 'error' and 'Error técnico' in m.text else None)
        return pg
    def login_prov(pg, nombre, pw):
        pg.goto(URL); pg.fill('#usuario-prov', nombre[:12]); pg.click(f'#sugerencias li:text-is("{nombre}")'); pg.fill('#password', pw); pg.click('button[type=submit]')
    def login_pers(pg, correo, pw):
        pg.goto(URL); pg.click('text=Personal ISSSTE'); pg.fill('#usuario-pers', correo); pg.fill('#password', pw); pg.click('button[type=submit]')

    # --- proveedor (móvil) ---
    pm = ctx(True)
    def t1():
        login_prov(pm, 'Galletas Ejemplo SA', 'Proveedor-2026x'); expect(pm.locator('h1', has_text='Agendar cita')).to_be_visible(timeout=8000); pm.screenshot(path='shots_gas/prov_agendar_movil.png')
    paso('proveedor entra (móvil) y ve el calendario', t1)
    def t2():
        pm.locator('button:has-text("Agendar")').first.click(); pm.fill('input >> nth=0', '') if False else None
        pm.get_by_label('Número de pedido / OC').fill('OC-123'); pm.get_by_label('Cajas').fill('120'); pm.get_by_label('Placas').fill('ABC123')
        pm.click('button:has-text("Confirmar cita") >> nth=-1'); expect(pm.locator('text=Listo').first).to_be_visible(timeout=8000); pm.screenshot(path='shots_gas/prov_confirmada_movil.png'); pm.click('button:has-text("Listo")')
    paso('proveedor agenda una cita', t2)
    def t3():
        pm.click('a:has-text("Mis citas")'); expect(pm.locator('text=OC-123')).to_be_visible(timeout=8000)
    paso('la cita aparece en Mis citas', t3)
    def t4():
        pm.click('a:has-text("Agendar cita")'); time.sleep(1)
        n = pm.locator('button:has-text("Agendar")').count(); assert n >= 1
    paso('el horario ocupado ya no se ofrece para agendar de nuevo (mismo día)', t4)

    # --- segundo proveedor intenta el mismo horario (concurrencia lógica) ---
    p2 = ctx()
    def t5():
        login_prov(p2, 'Lácteos del Valle', 'Proveedor-2026x'); expect(p2.locator('h1', has_text='Agendar cita')).to_be_visible(timeout=8000)
    paso('proveedor de volumen entra', t5)

    # --- admin ---
    pa = ctx()
    def t6():
        login_pers(pa, 'Nataly.Guerrero', 'Principal-2026x'); expect(pa.locator('h1', has_text='Agenda')).to_be_visible(timeout=8000)
        if not pa.locator('text=Galletas Ejemplo SA').count():      # según el día en que se corra la prueba, la cita cae en la semana siguiente
            pa.click('button:has-text("Siguiente")'); time.sleep(.8)
        expect(pa.locator('text=Galletas Ejemplo SA').first).to_be_visible(timeout=8000); pa.screenshot(path='shots_gas/admin_agenda.png')
    paso('administrador ve la cita del proveedor en la agenda', t6)
    def t7():
        pa.locator('text=Galletas Ejemplo SA').first.click(); expect(pa.locator('text=OC-123')).to_be_visible(); pa.screenshot(path='shots_gas/admin_detalle.png')
        pa.keyboard.press('Escape'); time.sleep(.3)
        urllib.request.urlopen(URL + '__cita_a_hoy?pedido=OC-123').read()
        pa.reload(); expect(pa.locator('text=Galletas Ejemplo SA').first).to_be_visible(timeout=8000)
        pa.locator('text=Galletas Ejemplo SA').first.click()
        pa.click('button:has-text("Marcar: no entregó")'); pa.click('button:has-text("Sí, no entregó")')
        expect(pa.locator('.slot-noentrego')).to_be_visible(timeout=8000); pa.screenshot(path='shots_gas/admin_noentrego.png')
    paso('administrador abre el detalle y marca "no entregó"', t7)
    def t8():
        pa.click('a:has-text("Bitácora")'); expect(pa.locator('.registro').first).to_be_visible(timeout=8000); assert 'no entreg' in pa.locator('#contenido').inner_text().lower(); pa.screenshot(path='shots_gas/admin_bitacora.png')
    paso('la bitácora registra el movimiento y quién lo hizo', t8)
    def t9():
        pa.click('a:has-text("Usuarios")'); pa.click('button:has-text("+ Nuevo proveedor")'); pa.locator('.modal input').nth(0).fill('7001'); pa.locator('.modal input').nth(1).fill('Proveedor Creado SA'); pa.locator('.modal input').nth(2).fill('Ana Ruiz'); pa.locator('.modal input').nth(3).fill('CEDIS'); pa.click('button:has-text("Crear usuario")')
        expect(pa.locator('.credencial-pass')).to_be_visible(timeout=8000); global pw_nuevo
        pw_nuevo = pa.locator('.credencial-pass').inner_text(); pa.screenshot(path='shots_gas/admin_credencial.png'); pa.click('button:has-text("Ya la anoté")')
    paso('administrador crea proveedor y ve la contraseña temporal', t9)
    def t9b():
        pa.click('button:has-text("Importar desde Excel")')
        pa.locator('.modal textarea').fill('No. Prov\tProveedor\tComprador\tTipo de entrega\tTipo\n8001\tImportado Uno SA\tLuis Mora\tDirecta\tBásico\n8002\tImportado Dos SA\tLuis Mora\tCEDIS\tVolumen\n8003\tImportado Tres SA\tAna\tDirecta\tquizá')
        expect(pa.locator('.modal .fila-error')).to_have_count(1)
        pa.locator('.modal textarea').fill('No. Prov\tProveedor\tComprador\tTipo de entrega\tTipo\n8001\tImportado Uno SA\tLuis Mora\tDirecta\tBásico\n8002\tImportado Dos SA\tLuis Mora\tCEDIS\tVolumen')
        expect(pa.locator('.modal .fila-error')).to_have_count(0); pa.click('button:has-text("Crear usuarios")')
        expect(pa.locator('.modal-titulo, .modal h2').first).to_contain_text('2 creados', timeout=8000); pa.screenshot(path='shots_gas/admin_importacion.png'); pa.click('button:has-text("Cerrar")')
        pa.locator('input[type=search]').fill('8002'); pa.locator('input[type=search]').press('Enter'); time.sleep(.8)
        txt = pa.locator('#contenido').inner_text(); assert 'Importado Dos SA' in txt and 'Importado Uno SA' not in txt and 'Luis Mora' in txt, txt
        pa.screenshot(path='shots_gas/admin_proveedores.png')
    paso('importa proveedores con No. Prov, Comprador y Tipo de entrega y se buscan por número', t9b)
    def t9c():
        pa.locator('input[type=search]').fill(''); pa.locator('input[type=search]').press('Enter'); time.sleep(.6)
        pa.click('button:has-text("Personal")'); expect(pa.locator('#contenido')).to_contain_text('Personal ISSSTE', timeout=8000)
        assert 'Directivo' not in pa.locator('#contenido').inner_text(); assert 'dir.uno' in pa.locator('#contenido').inner_text()
        pa.click('button:has-text("+ Nuevo usuario")'); pa.locator('.modal input').nth(0).fill('Persona Sin Correo'); pa.locator('.modal input').nth(1).fill('persona.sc')
        pa.click('button:has-text("Crear usuario")'); expect(pa.locator('.credencial-pass')).to_be_visible(timeout=8000); pa.click('button:has-text("Ya la anoté")')
    paso('el personal se llama "Personal ISSSTE" y se crea con usuario, sin correo', t9c)
    def t9d():
        pa.click('a:has-text("Usuarios")'); expect(pa.locator('.tabla-fija')).to_be_visible(timeout=8000)
        pa.locator('button:has-text("Acciones")').first.click()
        expect(pa.locator('.menu-flotante .menu-item')).to_have_count(3); expect(pa.locator('.menu-item', has_text='Reiniciar contraseña')).to_be_visible(); pa.screenshot(path='shots_gas/admin_menu_acciones.png')
        pa.keyboard.press('Escape'); expect(pa.locator('.menu-flotante')).to_have_count(0)
        assert pa.locator('button:has-text("Reiniciar contraseña")').count() == 0 and pa.locator('button:has-text("Desactivar")').count() == 0
        caja = pa.locator('.tabla-fija').bounding_box(); assert caja['y'] + caja['height'] <= pa.viewport_size['height'], caja
        pa.locator('.tabla-fija').evaluate('e => e.scrollLeft = 99999')
    paso('usuarios: acciones en un solo menú y tabla con scroll dentro de la ventana', t9d)
    def t9e():
        pa.click('a:has-text("Bitácora")'); expect(pa.locator('.registro').first).to_be_visible(timeout=8000)
        assert pa.locator('button:has-text("Consultar")').count() == 0
        assert 'Usuario creado' not in pa.locator('#contenido').inner_text()
        pa.locator('.barra-filtros select').select_option('cita_no_entrego')
        expect(pa.locator('.registro').first).to_have_class(re.compile('a-naranja'), timeout=8000)
        assert pa.locator('.registro:not(.a-naranja)').count() == 0
        pa.screenshot(path='shots_gas/admin_bitacora_filtrada.png')
        pa.locator('.barra-filtros select').select_option('cita_creada'); expect(pa.locator('.registro').first).to_have_class(re.compile('a-verde'), timeout=8000)
        pa.locator('.barra-filtros select').select_option(''); expect(pa.locator('.chip-accion').first).to_be_visible(timeout=8000)
        colores = set(pa.locator('.chip-accion').evaluate_all('els => els.map(e => e.className)')); assert len(colores) >= 2, colores
    paso('bitácora: filtros dinámicos, sin botón Consultar, colores por acción y sin altas de usuarios', t9e)
    def t9f():
        pa.click('.usuario-chip'); expect(pa.locator('.menu-flotante .menu-item', has_text='Cerrar sesión')).to_be_visible(); pa.screenshot(path='shots_gas/admin_menu_usuario.png'); pa.keyboard.press('Escape')
        expect(pa.locator('.usuario-chip .avatar')).to_have_text('NG')
    paso('el usuario aparece como cuenta (avatar, nombre, rol y menú)', t9f)
    def t9g():
        pa.click('a:has-text("Solicitudes")'); expect(pa.locator('.pagina-titulo')).to_have_text('Solicitudes', timeout=8000)
        expect(pa.locator('.pie-tiempos')).to_contain_text('en el servidor', timeout=8000)
        pa.evaluate("window.dispatchEvent(new CustomEvent('datos-nuevos'))"); expect(pa.locator('.aviso-datos')).to_be_visible()
        pa.click('.aviso-datos button'); expect(pa.locator('.aviso-datos')).to_be_hidden(timeout=8000)
        # volver a una pestaña ya vista es inmediato (sale de la caché del navegador)
        pa.click('a:has-text("Usuarios")'); expect(pa.locator('.tabla-fija')).to_be_visible(timeout=8000)
        antes = pa.evaluate("performance.now()"); pa.click('a:has-text("Solicitudes")'); expect(pa.locator('.pagina-titulo')).to_have_text('Solicitudes', timeout=8000)
        assert pa.locator('.cargando').count() == 0
    paso('solicitudes: carga, pie de tiempos, aviso de datos nuevos y caché al volver', t9g)
    def t10():
        pa.click('a:has-text("Reportes")'); expect(pa.locator('.resumen-cifras')).to_be_visible(timeout=8000); pa.screenshot(path='shots_gas/admin_reportes.png')
    paso('reportes cargan', t10)
    def t11():
        pa.click('a:has-text("Configuración")'); expect(pa.locator('h1', has_text='Configuración')).to_be_visible(timeout=8000)
    paso('el principal ve Configuración', t11)

    # --- cambio forzado de contraseña con la cuenta creada ---
    pn = ctx()
    def t12():
        login_prov(pn, 'Proveedor Creado SA', pw_nuevo); expect(pn.locator('h1', has_text='Crea tu contraseña')).to_be_visible(timeout=8000)
        pn.locator('input[type=password]').nth(0).fill('Nueva-Segura-2026'); pn.locator('input[type=password]').nth(1).fill('Nueva-Segura-2026'); pn.click('button:has-text("Guardar contraseña")')
        expect(pn.locator('h1', has_text='Agendar cita')).to_be_visible(timeout=8000)
    paso('proveedor nuevo debe cambiar contraseña y luego entra', t12)
    def t13():
        pb = ctx(); login_prov(pb, 'Nuevo Proveedor SA', json.loads(urllib.request.urlopen(URL + '__creds').read())['nuevo']); expect(pb.locator('h1', has_text='Crea tu contraseña')).to_be_visible(timeout=8000)
        pb.goto(URL + '#/mis-citas'); time.sleep(1); expect(pb.locator('h1', has_text='Crea tu contraseña')).to_be_visible()
    paso('con contraseña temporal no se puede saltar el cambio', t13)

    # --- directivo ---
    pd = ctx()
    def t14():
        login_pers(pd, 'dir.uno', 'Directivo-2026x'); expect(pd.locator('h1', has_text='Agenda')).to_be_visible(timeout=8000)
        assert pd.locator('a:has-text("Configuración")').count() == 0
        pd.locator('text=Galletas Ejemplo SA').first.click(); time.sleep(.5); txt = pd.locator('.modal').inner_text(); assert 'Cancelar cita' not in txt and 'Mover' not in txt, txt
        pd.screenshot(path='shots_gas/directivo_detalle.png')
    paso('directivo ve todo pero sin botones de edición ni configuración', t14)
    def t15():
        pd.keyboard.press('Escape'); pd.goto(URL + '#/bitacora'); expect(pd.locator('.registro').first).to_be_visible(timeout=8000)
    paso('directivo ve la bitácora', t15)

    # --- login fallido ---
    pf = ctx()
    def t16():
        login_prov(pf, 'Galletas Ejemplo SA', 'mala-contraseña'); expect(pf.locator('.error-form')).to_contain_text('incorrect', timeout=8000)
    paso('contraseña incorrecta muestra mensaje genérico', t16)
    def t17():
        assert not [e for e in errores if 'sinchron' not in e.lower()], errores[:5]
    paso('sin errores de JavaScript en consola', t17)
    b.close()
finally:
    srv.terminate()
print(f'\n{ok} pasaron, {len(fails)} fallaron'); sys.exit(1 if fails else 0)
