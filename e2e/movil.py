# Capturas en tamaño de teléfono (390 px) de las pantallas principales, contra el simulador local.
import subprocess, time, os, datetime, sys
from playwright.sync_api import sync_playwright, expect
env = dict(os.environ, PGHOST='/tmp/pgtest', PGPORT='54329', PGUSER='postgres', PGDATABASE='citas')
def sql(q): subprocess.run(['psql', '-d', 'citas', '-qc', q], env=env, check=True)
srv = subprocess.Popen(['node', 'shim.mjs'], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
time.sleep(2)
URL = 'http://localhost:54400/'; OUT = sys.argv[1] if len(sys.argv) > 1 else 'shots_movil'
os.makedirs(OUT, exist_ok=True)
hoy = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=-6))).date()
def prox(dow, md=1):
    d = hoy + datetime.timedelta(days=md)
    while d.weekday() != dow: d += datetime.timedelta(days=1)
    return d
jue = prox(3); vie = jue + datetime.timedelta(days=1); lun = prox(0, 2); mar = lun + datetime.timedelta(days=1)
# datos de ejemplo
sql(f"""insert into citas (proveedor_id, fecha, hora, bloques, estado, pedido, cajas, tarimas, creado_por)
 select id, '{jue}', 9, 2, 'confirmada', 'OC-1234', 120, 8, id from perfiles where nombre='Lácteos del Valle';
 insert into citas (proveedor_id, fecha, hora, bloques, estado, pedido, creado_por)
 select id, '{lun}', 9, 1, 'confirmada', 'OC-777', id from perfiles where nombre='Galletas Ejemplo SA';
 insert into citas (proveedor_id, fecha, hora, bloques, estado, motivo_cancelacion, creado_por)
 select id, '{mar}', 11, 1, 'cancelada', 'Ya no llega la mercancía', id from perfiles where nombre='Galletas Ejemplo SA';
 insert into citas_solicitudes (cita_id, proveedor_id, motivo, fecha_preferida, hora_preferida)
 select c.id, c.proveedor_id, 'Se descompuso el camión', '{vie}', 13 from citas c join perfiles p on p.id=c.proveedor_id where p.nombre='Lácteos del Valle';""")
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    def ctx():
        c = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
        return c.new_page()
    def shot(pg, n):
        pg.wait_for_timeout(500); print(n, 'ancho', pg.evaluate('document.documentElement.scrollWidth'), [e for e in pg.evaluate("[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>392).slice(0,4).map(e=>e.className+'|'+e.tagName)")]); pg.screenshot(path=f'{OUT}/{n}.png', full_page=True)
    pg = ctx(); pg.goto(URL); shot(pg, '01_login')
    pg.fill('#usuario-prov', 'Lácteos'); pg.click('#sugerencias li:text-is("Lácteos del Valle")'); pg.fill('#password', 'Proveedor-2026x'); pg.click('button[type=submit]')
    expect(pg.locator('.pagina-titulo')).to_be_visible(timeout=8000); shot(pg, '02_prov_agendar')
    pg.click('a:has-text("Mis citas")'); expect(pg.locator('h2', has_text='Citas confirmadas')).to_be_visible(timeout=8000); shot(pg, '03_prov_mis_citas')
    pg.locator('button:has-text("Solicitar cambio")').first.click() if pg.locator('button:has-text("Solicitar cambio")').count() else None
    pg.wait_for_timeout(800); shot(pg, '04_prov_modal_cambio')
    pa = ctx(); pa.goto(URL); pa.click('text=Personal ISSSTE'); pa.fill('#usuario-pers', 'nataly@issste.test'); pa.fill('#password', 'Principal-2026x'); pa.click('button[type=submit]')
    expect(pa.locator('.pagina-titulo')).to_be_visible(timeout=8000); shot(pa, '10_admin_agenda_dia')
    for ruta, n in [('solicitudes', '11_admin_solicitudes'), ('usuarios', '12_admin_usuarios'), ('bitacora', '13_admin_bitacora'), ('reportes', '14_admin_reportes'), ('configuracion', '15_admin_config')]:
        pa.goto(URL + '#/' + ruta); pa.wait_for_timeout(1200); shot(pa, n)
    pa.goto(URL + '#/solicitudes'); pa.wait_for_timeout(1000)
    if pa.locator('button:has-text("Sugerir fecha")').count():
        pa.locator('button:has-text("Sugerir fecha")').first.click(); pa.wait_for_timeout(1200); shot(pa, '16_admin_modal_sugerir')
    pa.keyboard.press('Escape'); pa.goto(URL + '#/agenda'); pa.wait_for_timeout(800)
    pa.locator('.segmento button:has-text("Semana")').click(); pa.wait_for_timeout(800); shot(pa, '17_admin_agenda_semana')
    pa.goto(URL + '#/agenda'); pa.wait_for_timeout(800)
    pa.locator('.segmento button:has-text("Día")').click(); pa.wait_for_timeout(600)
    pa.locator('.agenda-nav input[type=date]').fill(str(jue)); pa.wait_for_timeout(900); shot(pa, '18_admin_dia_jueves')
    if pa.locator('button:has-text("Detalle y acciones")').count():
        pa.locator('button:has-text("Detalle y acciones")').first.click(); pa.wait_for_timeout(800); shot(pa, '19_admin_detalle')
    b.close()
srv.terminate()
print('listo')
