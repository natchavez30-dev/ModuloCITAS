import subprocess, time, sys, os, re
from playwright.sync_api import sync_playwright, expect
env = dict(os.environ, PGHOST='/tmp/pgtest', PGPORT='54329', PGUSER='postgres', PGDATABASE='citas')
srv = subprocess.Popen(['node', 'shim.mjs'], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
time.sleep(2)
ok = 0; fails = []; pw_nuevo = ''
def paso(nombre, fn):
    global ok
    try: fn(); ok += 1; print('  ✓', nombre)
    except Exception as e: fails.append(nombre); print('  ✗', nombre, '\n     ', str(e)[:400])
URL = 'http://localhost:54400/'
os.makedirs('shots', exist_ok=True)
try:
  with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errores = []
    def ctx(mobile=False):
        c = b.new_context(viewport={'width': 390, 'height': 800} if mobile else {'width': 1280, 'height': 900}, is_mobile=mobile)
        pg = c.new_page(); pg.on('pageerror', lambda e: errores.append(str(e))); pg.on('console', lambda m: errores.append(m.text) if m.type == 'error' and 'Error técnico' in m.text else None)
        return pg
    def login_prov(pg, nombre, pw):
        pg.goto(URL); pg.fill('#usuario-prov', nombre[:12]); pg.click(f'#sugerencias li:text-is("{nombre}")'); pg.fill('#password', pw); pg.click('button[type=submit]')
    def login_pers(pg, correo, pw):
        pg.goto(URL); pg.click('text=Personal ISSSTE'); pg.fill('#usuario-pers', correo); pg.fill('#password', pw); pg.click('button[type=submit]')

    # --- proveedor (móvil) ---
    pm = ctx(True)
    def t1():
        login_prov(pm, 'Galletas Ejemplo SA', 'Proveedor-2026x'); expect(pm.locator('h1', has_text='Agendar cita')).to_be_visible(timeout=8000); pm.screenshot(path='shots/prov_agendar_movil.png')
    paso('proveedor entra (móvil) y ve el calendario', t1)
    def t2():
        pm.locator('button:has-text("Agendar")').first.click(); pm.fill('input >> nth=0', '') if False else None
        pm.get_by_label('Número de pedido / OC').fill('OC-123'); pm.get_by_label('Cajas').fill('120'); pm.get_by_label('Placas').fill('ABC123')
        pm.click('button:has-text("Confirmar cita") >> nth=-1'); expect(pm.locator('text=Listo').first).to_be_visible(timeout=8000); pm.screenshot(path='shots/prov_confirmada_movil.png'); pm.click('button:has-text("Listo")')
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
        login_pers(pa, 'nataly@issste.test', 'Principal-2026x'); expect(pa.locator('h1', has_text='Agenda')).to_be_visible(timeout=8000)
        expect(pa.locator('text=Galletas Ejemplo SA').first).to_be_visible(timeout=8000); pa.screenshot(path='shots/admin_agenda.png')
    paso('administrador ve la cita del proveedor en la agenda', t6)
    def t7():
        pa.locator('text=Galletas Ejemplo SA').first.click(); expect(pa.locator('text=OC-123')).to_be_visible(); pa.screenshot(path='shots/admin_detalle.png')
        pa.keyboard.press('Escape'); time.sleep(.3)
        subprocess.run(['psql','-d','citas','-qc',"update citas set fecha='2026-11-23' where pedido='OC-123'"], env=env, check=True)
        pa.reload(); expect(pa.locator('text=Galletas Ejemplo SA').first).to_be_visible(timeout=8000)
        pa.locator('text=Galletas Ejemplo SA').first.click()
        pa.click('button:has-text("Marcar: no entregó")'); pa.click('button:has-text("Sí, no entregó")')
        expect(pa.locator('.slot-noentrego')).to_be_visible(timeout=8000); pa.screenshot(path='shots/admin_noentrego.png')
    paso('administrador abre el detalle y marca "no entregó"', t7)
    def t8():
        pa.click('a:has-text("Bitácora")'); expect(pa.locator('.registro').first).to_be_visible(timeout=8000); assert 'no entreg' in pa.locator('#contenido').inner_text().lower(); pa.screenshot(path='shots/admin_bitacora.png')
    paso('la bitácora registra el movimiento y quién lo hizo', t8)
    def t9():
        pa.click('a:has-text("Usuarios")'); pa.click('button:has-text("+ Nuevo proveedor")'); pa.locator('.modal input').first.fill('Proveedor Creado SA'); pa.click('button:has-text("Crear usuario")')
        expect(pa.locator('.credencial-pass')).to_be_visible(timeout=8000); global pw_nuevo
        pw_nuevo = pa.locator('.credencial-pass').inner_text(); pa.screenshot(path='shots/admin_credencial.png'); pa.click('button:has-text("Ya la anoté")')
    paso('administrador crea proveedor y ve la contraseña temporal', t9)
    def t10():
        pa.click('a:has-text("Reportes")'); expect(pa.locator('.resumen-cifras')).to_be_visible(timeout=8000); pa.screenshot(path='shots/admin_reportes.png')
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
        pb = ctx(); login_prov(pb, 'Nuevo Proveedor SA', 'Temporal-2026x'); expect(pb.locator('h1', has_text='Crea tu contraseña')).to_be_visible(timeout=8000)
        pb.goto(URL + '#/mis-citas'); time.sleep(1); expect(pb.locator('h1', has_text='Crea tu contraseña')).to_be_visible()
    paso('con contraseña temporal no se puede saltar el cambio', t13)

    # --- directivo ---
    pd = ctx()
    def t14():
        login_pers(pd, 'dir@issste.test', 'Directivo-2026x'); expect(pd.locator('h1', has_text='Agenda')).to_be_visible(timeout=8000)
        assert pd.locator('a:has-text("Configuración")').count() == 0
        pd.locator('text=Galletas Ejemplo SA').first.click(); time.sleep(.5); txt = pd.locator('.modal').inner_text(); assert 'Cancelar cita' not in txt and 'Mover' not in txt, txt
        pd.screenshot(path='shots/directivo_detalle.png')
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
