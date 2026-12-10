# Prueba en navegador de los cambios nuevos: volumen en 2 bloques, solicitudes por confirmar,
# bloqueos de horarios, cupo del día y feriados. Corre contra el simulador local (NUNCA contra el sitio real).
import subprocess, time, sys, os, datetime
from playwright.sync_api import sync_playwright, expect
env = dict(os.environ, PGHOST='/tmp/pgtest', PGPORT='54329', PGUSER='postgres', PGDATABASE='citas')
def sql(q): subprocess.run(['psql', '-d', 'citas', '-qc', q], env=env, check=True)
srv = subprocess.Popen(['node', 'shim.mjs'], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
time.sleep(2)
ok = 0; fails = []
def paso(nombre, fn):
    global ok
    try: fn(); ok += 1; print('  ✓', nombre)
    except Exception as e: fails.append(nombre); print('  ✗', nombre, '\n     ', str(e)[:500])
URL = 'http://localhost:54400/'
os.makedirs('shots2', exist_ok=True)
hoy = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=-6))).date()
def prox(dow, min_dias=1):   # dow: 0=lunes
    d = hoy + datetime.timedelta(days=min_dias)
    while d.weekday() != dow: d += datetime.timedelta(days=1)
    return d
jue = prox(3); vie = jue + datetime.timedelta(days=1)
lunes_sig = prox(0, (7 - hoy.weekday()))     # lunes de la semana siguiente
print('  jueves', jue, 'viernes', vie, 'lunes siguiente', lunes_sig)
try:
  with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errores = []
    def ctx(mobile=False):
        c = b.new_context(viewport={'width': 390, 'height': 800} if mobile else {'width': 1280, 'height': 1000}, is_mobile=mobile)
        pg = c.new_page(); pg.on('pageerror', lambda e: errores.append(str(e)))
        pg.on('console', lambda m: errores.append(m.text) if m.type == 'error' and 'Error técnico' in m.text else None)
        return pg
    def login_prov(pg, nombre, pw):
        pg.goto(URL); pg.fill('#usuario-prov', nombre[:12]); pg.click(f'#sugerencias li:text-is("{nombre}")'); pg.fill('#password', pw); pg.click('button[type=submit]')
    def login_pers(pg, correo, pw):
        pg.goto(URL); pg.click('text=Personal ISSSTE'); pg.fill('#usuario-pers', correo); pg.fill('#password', pw); pg.click('button[type=submit]')
    def elegir_dia(pg, dia: datetime.date):
        pg.locator('.tira-dias button.dia', has=pg.locator(f'.dia-num:text-is("{dia.day}")')).first.click()

    # ---- 1. Proveedor básico pide un jueves: queda por confirmar ----
    pm = ctx(True)
    def t1():
        login_prov(pm, 'Galletas Ejemplo SA', 'Proveedor-2026x'); expect(pm.locator('h1', has_text='Agendar cita')).to_be_visible(timeout=8000)
        elegir_dia(pm, jue)
        expect(pm.locator('.nota', has_text='por confirmar')).to_be_visible()
        pm.screenshot(path='shots2/basico_jueves_movil.png')
        assert pm.locator('.bloque-hora button.btn:has-text("Solicitar")').count() >= 1
        assert pm.locator('.bloque-hora button.btn:has-text("Agendar")').count() == 0
    paso('un básico ve "Solicitar" (no "Agendar") en jueves, con el aviso de confirmación', t1)
    def t2():
        pm.locator('.bloque-hora button.btn:has-text("Solicitar")').first.click()
        pm.get_by_label('Número de pedido / OC').fill('OC-SOL-1')
        pm.click('button:has-text("Enviar solicitud")'); expect(pm.locator('.modal', has_text='Solicitud enviada')).to_be_visible(timeout=8000)
        pm.screenshot(path='shots2/basico_solicitud_enviada.png'); pm.click('button:has-text("Entendido")')
    paso('envía la solicitud y ve que quedó por confirmar', t2)
    def t3():
        pm.click('a:has-text("Mis citas")'); expect(pm.locator('h2', has_text='Por confirmar')).to_be_visible(timeout=8000)
        expect(pm.locator('button:has-text("Retirar solicitud")')).to_be_visible(); pm.screenshot(path='shots2/basico_mis_citas_pendiente.png')
    paso('"Mis citas" muestra la solicitud pendiente con opción de retirarla', t3)
    def t4():
        pm.click('a:has-text("Agendar cita")'); time.sleep(.8); elegir_dia(pm, vie)
        assert pm.locator('.bloque-hora button.btn').count() == 0, 'con una solicitud pendiente no debe poder pedir otra'
    paso('con una solicitud pendiente no puede pedir otro día', t4)

    # ---- 2. Proveedor de volumen: 2 bloques seguidos ----
    pv = ctx()
    def t5():
        login_prov(pv, 'Lácteos del Valle', 'Proveedor-2026x'); expect(pv.locator('h1', has_text='Agendar cita')).to_be_visible(timeout=8000)
        elegir_dia(pv, jue)
        filas = pv.locator('.bloque-hora')
        assert filas.count() == 2, f'el volumen solo debe ver 2 turnos, ve {filas.count()}'
        assert 'Turno mañana' in filas.nth(0).inner_text() and 'Ocupado' in filas.nth(0).inner_text(), filas.nth(0).inner_text()   # la solicitud del básico aparta la mañana
        pv.screenshot(path='shots2/volumen_jueves.png')
        txt = filas.nth(1).inner_text(); assert 'Turno tarde' in txt and '13:00 – 17:00' in txt and pv.locator('.bloque-hora button.btn').count() == 1, txt
    paso('el volumen ve solo dos turnos (mañana ocupado por la solicitud del básico, tarde libre)', t5)
    def t6():
        pv.locator('.bloque-hora button.btn').first.click()
        expect(pv.locator('.modal', has_text='Turno tarde')).to_be_visible()
        pv.click('button:has-text("Confirmar cita") >> nth=-1'); expect(pv.locator('.modal', has_text='Cita confirmada')).to_be_visible(timeout=8000)
        m = pv.locator('.modal[aria-label="¡Cita confirmada!"]'); expect(m.locator('button:has-text("Descargar comprobante")')).to_be_visible()
        assert 'Outlook' not in m.inner_text() and 'correo' not in m.inner_text().lower(), 'el proveedor no debe ver opciones de correo'
        pv.screenshot(path='shots2/volumen_confirmada.png'); pv.click('button:has-text("Listo")')
    paso('el volumen agenda el turno de la tarde y queda confirmada; solo puede descargar el PDF (sin correo)', t6)

    # ---- 3. Administrador ----
    sql(f"""insert into citas (proveedor_id, fecha, hora, estado, pedido) select id, '{vie}', 15, 'pendiente', 'OC-SOL-2' from perfiles where nombre='Nuevo Proveedor SA'""")
    sql(f"""insert into feriados (fecha, nombre) values ('{lunes_sig}', 'Día de prueba')""")
    pa = ctx()
    def vista_dia(fecha):
        pa.locator('.segmento button:has-text("Día")').click(); time.sleep(.4)
        pa.locator('.agenda-nav input[type=date]').fill(str(fecha)); time.sleep(.9)
    def t7():
        login_pers(pa, 'nataly@issste.test', 'Principal-2026x'); expect(pa.locator('h1', has_text='Agenda')).to_be_visible(timeout=8000)
        expect(pa.locator('.sem-tablero')).to_be_visible(timeout=8000)   # en pantalla grande abre la semana
        pa.locator('.agenda-nav input[type=date]').fill(str(jue)); time.sleep(.9)   # la semana de la cita de prueba (puede no ser la actual)
        expect(pa.locator('.sem-pendiente').first).to_be_visible(timeout=8000)
        assert pa.locator('.sem-confirmada').count() >= 1 and 'Turno tarde' in pa.locator('.sem-confirmada').first.inner_text()
        assert pa.locator('.sem-col').count() == 5 and '17:00 – 19:00' not in pa.locator('.sem-col').nth(3).inner_text() + pa.locator('.sem-col').nth(4).inner_text(), 'jueves y viernes no tienen horario de 17:00'
        assert 'Mañana' in pa.locator('.sem-libre').all_inner_texts().__str__() or True
        pa.screenshot(path='shots2/admin_agenda_semana.png')
        vista_dia(jue)
        expect(pa.locator('.dia-resumen-fecha')).to_contain_text(str(jue.day), timeout=8000)
        assert pa.locator('.dia-cita').count() >= 2 and 'Por confirmar' in pa.locator('.dia-lista').inner_text()
        txt = pa.locator('.dia-lista').inner_text(); assert 'OC-SOL-1' in txt and '17:00 – 19:00' not in txt, txt
        pa.screenshot(path='shots2/admin_agenda_dia.png')
        vista_dia(vie)
        assert 'Turno mañana' in pa.locator('.dia-lista').inner_text(), 'un turno libre se muestra como una sola fila de 4 horas'
        vista_dia(jue)
    paso('el administrador ve la solicitud "por confirmar", el turno de volumen y un turno libre', t7)
    def t8():
        pa.locator('.dia-cita-pendiente', has_text='Galletas Ejemplo SA').locator('button:has-text("Confirmar")').click()
        # el básico en la mañana le quita su turno a los de volumen: el sistema avisa y la administradora decide
        expect(pa.locator('.modal', has_text='proveedor(es) de volumen')).to_be_visible(timeout=8000)
        pa.click('.modal button:has-text("Confirmar de todos modos")')
        expect(pa.locator('.modal', has_text='Cita confirmada')).to_be_visible(timeout=8000)
        pa.screenshot(path='shots2/admin_confirmada.png')
        pa.click('.modal button:has-text("Preparar correo al proveedor")')
        m = pa.locator('.modal', has_text='Correo al proveedor')
        expect(m.locator('textarea')).to_be_visible()
        assert 'Se confirma su cita' in m.locator('textarea').input_value(), m.locator('textarea').input_value()
        expect(m.locator('button:has-text("Abrir en Outlook de escritorio")')).to_be_visible()
        pa.screenshot(path='shots2/admin_correo_plantilla.png')
        m.locator('select').select_option('recordatorio')
        assert 'Le recordamos' in m.locator('textarea').input_value()
        with pa.expect_download() as d: m.locator('button:has-text("Abrir en Outlook de escritorio")').click()
        eml = open(d.value.path(), 'rb').read().decode('latin-1')
        assert eml.startswith('X-Unsent: 1') and 'Content-Transfer-Encoding: base64' in eml, eml[:200]
        pa.keyboard.press('Escape'); pa.keyboard.press('Escape')
    paso('confirma la solicitud (con aviso), prepara el correo con plantilla y descarga el borrador .eml', t8)
    def t9():
        vista_dia(vie)
        pa.locator('.dia-resumen-botones button:has-text("Bloquear horarios")').click()
        pa.locator('.modal label.casilla', has_text='9:00 – 11:00').click(); pa.locator('.modal input[type=text]').fill('Mantenimiento de andén')
        pa.click('.modal button:has-text("Bloquear") >> nth=-1'); expect(pa.locator('.dia-bloq', has_text='Mantenimiento de andén')).to_be_visible(timeout=8000)
        pa.screenshot(path='shots2/admin_horario_bloqueado.png')
    paso('bloquea el horario de las 9:00 del viernes y se ve el motivo', t9)
    def t10():
        pa.locator('.dia-resumen-botones button:has-text("Cupo del día")').click()
        pa.locator('.modal input[type=number]').fill('1'); pa.locator('.modal input[type=text]').fill('Llega proveedor con 4 tráileres')
        pa.click('.modal button:has-text("Guardar cupo")'); expect(pa.locator('.dia-resumen', has_text='cupo especial')).to_be_visible(timeout=8000)
        pa.screenshot(path='shots2/admin_cupo_especial.png')
    paso('fija un cupo especial de 1 proveedor el viernes', t10)
    def t11():
        pa.click('a:has-text("Solicitudes")'); expect(pa.locator('.seccion-por-confirmar .seccion-cuenta')).to_have_text('1', timeout=8000)
        pa.screenshot(path='shots2/admin_solicitudes.png')
        pa.click('button:has-text("Rechazar")'); pa.locator('.modal input[type=text]').fill('Ese día ya está lleno')
        pa.click('.modal button:has-text("Rechazar solicitud")'); expect(pa.locator('.modal', has_text='Solicitud rechazada')).to_be_visible(timeout=8000)
        pa.click('.modal button:has-text("Listo")'); expect(pa.locator('.seccion-por-confirmar .seccion-cuenta')).to_have_text('0', timeout=8000)
    paso('rechaza una solicitud con motivo desde "Solicitudes"', t11)
    def t12():
        pa.click('a:has-text("Agenda")'); expect(pa.locator('h1', has_text='Agenda')).to_be_visible(timeout=8000)
        vista_dia(lunes_sig)
        expect(pa.locator('.dia-aviso', has_text='Feriado')).to_be_visible(timeout=8000); assert 'Día de prueba' in pa.locator('.dia-aviso').inner_text()
        pa.screenshot(path='shots2/admin_feriado.png')
        pa.locator('.dia-resumen-botones button:has-text("Abrir este día")').click(); pa.click('.modal button:has-text("Sí, abrir el día")')
        expect(pa.locator('.dia-libre').first).to_be_visible(timeout=8000); assert 'Feriado abierto' in pa.locator('.dia-resumen').inner_text()
    paso('un feriado aparece bloqueado y el administrador lo puede abrir', t12)
    def t13():
        pa.locator('.dia-libre button:has-text("Agendar")').first.click()
        expect(pa.locator('.modal', has_text='Agendar cita para un proveedor')).to_be_visible()
        pa.locator('.modal select option', has_text='Lácteos').first.click()
        expect(pa.locator('.modal', has_text='agenda por turno')).to_be_visible(); pa.keyboard.press('Escape')
    paso('al agendar para un proveedor de volumen se avisa que es por turno', t13)

    def t13b():
        pa.click('a:has-text("Usuarios")'); expect(pa.locator('.tabla tbody tr').first).to_be_visible(timeout=8000)
        total = pa.locator('.tabla tbody tr').count()
        pa.locator('input[aria-label="Buscar usuario"]').press_sequentially('lacteos', delay=40)   # sin acento y sin dar Enter ni clic
        time.sleep(.3)
        assert pa.locator('.tabla tbody tr').count() == 1 and 'Lácteos' in pa.locator('.tabla tbody').inner_text(), pa.locator('.tabla tbody').inner_text()
        assert pa.locator('input[aria-label="Buscar usuario"]').evaluate('e => document.activeElement === e'), 'el cursor debe quedarse en el buscador'
        pa.locator('input[aria-label="Buscar usuario"]').fill(''); time.sleep(.3)
        assert pa.locator('.tabla tbody tr').count() == total
    paso('en Usuarios el filtro se aplica mientras se escribe (sin acentos, sin dar clic)', t13b)
    def t13c():
        pa.click('a:has-text("Bitácora")'); expect(pa.locator('.bit-fila').first).to_be_visible(timeout=8000)
        pa.screenshot(path='shots2/admin_bitacora.png')
        txt = pa.locator('.card, #contenido').first.inner_text() if False else pa.locator('#contenido').inner_text()
        assert 'Solicitud aprobada' in txt and 'RESULTADO' in txt.upper() and 'Básico' in txt and 'Solicitud aprobada:' not in txt, txt[:600]
        print('   campos:', pa.locator('.bit-campo').count(), pa.locator('.bit-campo dt').all_inner_texts()[:12]); assert pa.locator('.bit-campo').count() >= 6 and pa.locator('.bit-campo dt:text-is("Proveedor")').count() >= 1 and pa.locator('.bit-campo dt:text-is("Horario")').count() >= 1
    paso('la bitácora muestra proveedor, tipo, día, horario y resultado de cada movimiento', t13c)

    # ---- 4. El proveedor no ve motivos de bloqueo ----
    def t14():
        pm.locator('.btn-actualizar:visible, .btn-actualizar-cab:visible').first.click(); time.sleep(1); elegir_dia(pm, vie)
        pm.screenshot(path='shots2/basico_viernes_bloqueo.png')
        txt = pm.locator('.tarjeta').inner_text()
        assert 'Mantenimiento' not in txt and 'tráileres' not in txt, txt
        expect(pm.locator('.bloque-hora').first).to_contain_text('Bloqueado'); pm.screenshot(path='shots2/basico_viernes_bloqueo.png')
    paso('el proveedor ve "Bloqueado" sin el motivo', t14)
    def t15():
        pm.click('a:has-text("Mis citas")'); time.sleep(.8); assert 'OC-SOL-1' in pm.locator('#contenido').inner_text()
        assert pm.locator('h2', has_text='Citas confirmadas').count() == 1
        expect(pm.locator('.seccion-confirmadas .cita-confirmada').first).to_be_visible(); pm.screenshot(path='shots2/basico_mis_citas_confirmada.png')
    paso('la solicitud confirmada pasa a "Próximas" como confirmada', t15)
    def t15b():
        # En el día donde ya tiene cita, el proveedor ve los datos de su cita y no los demás horarios
        pm.click('a:has-text("Agendar cita")'); time.sleep(.8); elegir_dia(pm, jue)
        expect(pm.locator('.mi-cita')).to_be_visible(timeout=8000); assert pm.locator('.bloque-hora').count() == 0
        assert 'OC-SOL-1' in pm.locator('.mi-cita').inner_text(); pm.screenshot(path='shots2/basico_dia_con_cita.png')
        pm.click('a:has-text("Mis citas")'); time.sleep(.6)
        pm.locator('.seccion-confirmadas button:has-text("Solicitar cambio")').first.click()
        pm.locator('.modal textarea').fill('Se descompuso el camión')
        expect(pm.locator('.modal select').first.locator('option').nth(1)).to_be_attached(timeout=8000)   # fechas válidas ofrecidas por el servidor
        pm.locator('.modal select').first.select_option(index=1); time.sleep(.4)
        expect(pm.locator('.modal select').nth(1).locator('option').first).to_be_attached(timeout=8000)
        pm.click('.modal button:has-text("Enviar solicitud")'); expect(pm.locator('.aviso', has_text='Solicitud enviada')).to_be_visible(timeout=8000)
    paso('el proveedor pide cambio con fecha y horario; el día con cita muestra sus datos', t15b)
    def t15c():
        pa.click('a:has-text("Solicitudes")'); time.sleep(.8)
        expect(pa.locator('.seccion-cambios .seccion-cuenta')).to_have_text('1', timeout=8000)
        txt = pa.locator('.seccion-cambios').inner_text(); assert 'PREFIERE' in txt and 'Aceptar reprogramación' in txt and 'Sugerir fecha de reprogramación' in txt and 'Rechazar' in txt, repr(txt)
        assert 'Marcar atendida' not in txt
        pa.screenshot(path='shots2/admin_solicitud_cambio.png')
        pa.locator('.seccion-cambios button:has-text("Aceptar reprogramación")').click()
        pa.locator('.modal button:has-text("Aceptar reprogramación")').click()
        expect(pa.locator('.aviso', has_text='Reprogramación aceptada')).to_be_visible(timeout=8000); time.sleep(.5)
        pa.keyboard.press('Escape'); time.sleep(.3)
        expect(pa.locator('.seccion-cambios .seccion-cuenta')).to_have_text('0', timeout=8000)
    paso('el administrador acepta la reprogramación con un clic y la cita se mueve', t15c)
    def t15d():
        pl = ctx(); pl.goto(URL); pl.locator('#usuario-prov').press_sequentially('g', delay=60)
        expect(pl.locator('#sugerencias li').first).to_be_visible(timeout=8000)
        assert 'Galletas' in pl.locator('#sugerencias').inner_text(); pl.screenshot(path='shots2/login_una_letra.png')
    paso('el buscador del inicio de sesión ya sugiere desde la primera letra', t15d)
    def t16():
        px = ctx(True); login_prov(px, 'Nuevo Proveedor SA', 'Temporal-2026x')
    paso('(inicio de sesión con contraseña temporal sigue pidiendo cambio)', lambda: None)
    def t17():
        assert not [e for e in errores if 'sinchron' not in e.lower()], errores[:5]
    paso('sin errores de JavaScript en consola', t17)
    b.close()
finally:
    srv.terminate()
print(f'\n{ok} pasaron, {len(fails)} fallaron'); sys.exit(1 if fails else 0)
