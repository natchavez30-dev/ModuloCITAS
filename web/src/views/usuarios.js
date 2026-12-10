import { h, vaciar, modal, aviso, chip, campo, entrada, seleccion, confirmar, copiar, descargarCSV, llenar, menuAcciones } from '../ui.js';
import * as api from '../api.js';

const ETQ_TIPO = { basico: 'Básico', volumen: 'Volumen' };
const ETQ_ROL = { admin_principal: 'Administrador principal', admin: 'Administrador', directivo: 'Personal ISSSTE', proveedor: 'Proveedor' };

// Ventana que muestra la contraseña temporal UNA sola vez
function mostrarCredencial({ nombre, usuario, password, titulo = 'Usuario listo' }) {
  const caja = h('div', { class: 'credencial' },
    h('div', {}, h('small', { class: 'texto-suave' }, 'Usuario'), h('div', { class: 'credencial-valor' }, usuario)),
    h('div', {}, h('small', { class: 'texto-suave' }, 'Contraseña temporal'), h('div', { class: 'credencial-valor credencial-pass' }, password)));
  modal({ titulo,
    cuerpo: [h('p', {}, h('strong', {}, nombre)), caja,
      h('p', { class: 'nota' }, 'Esta contraseña se muestra solo ahora y no se puede volver a ver. Entrégala por un medio seguro. Al entrar por primera vez, la persona deberá crear su propia contraseña.'),
      h('div', { class: 'fila-botones' }, h('button', { type: 'button', class: 'btn btn-sec', onClick: () => copiar(`Usuario: ${usuario}\nContraseña temporal: ${password}`) }, 'Copiar datos'))],
    acciones: [{ texto: 'Ya la anoté' }] });
}

const tipoDeTexto = (t) => {
  const x = String(t || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (x === 'b' || x.startsWith('bas')) return 'basico';
  if (x === 'v' || x.startsWith('vol')) return 'volumen';
  return null;
};
// Acepta texto pegado de Excel (tabuladores) o CSV, en este orden de columnas:
// No. Prov, Proveedor, Comprador, Tipo de entrega, Tipo, [Correo], [Teléfono]
export function parsearFilas(texto) {
  const filas = [];
  for (const linea of texto.split(/\r?\n/)) {
    if (!linea.trim()) continue;
    const cols = (linea.includes('\t') ? linea.split('\t') : linea.split(',')).map((c) => c.trim().replace(/^"|"$/g, ''));
    if (/^(no\.?\s*prov|n[uú]m|proveedor)/i.test(cols[0]) && !tipoDeTexto(cols[4])) continue; // encabezado
    filas.push({ num_prov: cols[0] || '', nombre: cols[1] || '', comprador: cols[2] || '', tipo_entrega: cols[3] || '', tipoTxt: cols[4] || '', tipo: tipoDeTexto(cols[4]), correo: cols[5] || '', telefono: cols[6] || '' });
  }
  return filas;
}

export async function vistaUsuarios(raiz, ctx, estado = { pestana: 'proveedores', q: '', tipo: '', activo: '' }) {
  const { esAdmin, esPrincipal } = ctx;
  llenar(raiz, h('p', { class: 'cargando' }, 'Cargando usuarios…'));
  const todos = await api.listaPerfiles();
  const recargar = () => vistaUsuarios(raiz, ctx, estado);
  const esProv = estado.pestana === 'proveedores';
  const lista = todos.filter((p) => (esProv ? p.rol === 'proveedor' : p.rol !== 'proveedor'));
  const puedeGestionar = esProv ? esAdmin : esPrincipal;

  // ---------- acciones ----------
  async function reiniciar(p) {
    if (!(await confirmar(`¿Reiniciar la contraseña de ${p.nombre}?`, { detalle: 'La contraseña actual dejará de funcionar y se generará una temporal.', si: 'Reiniciar' }))) return;
    try { const r = await api.admin('reiniciar_password', { id: p.id }); mostrarCredencial({ nombre: p.nombre, usuario: p.rol === 'proveedor' ? p.nombre : (p.usuario || p.correo_contacto), password: r.password_temporal, titulo: 'Contraseña reiniciada' }); }
    catch (e) { aviso(e.message, 'error'); }
  }
  async function activar(p, activo) {
    if (!(await confirmar(activo ? `¿Reactivar a ${p.nombre}?` : `¿Desactivar a ${p.nombre}?`, { detalle: activo ? null : 'No podrá entrar al sistema. Sus citas existentes no se modifican.', peligro: !activo, si: activo ? 'Reactivar' : 'Desactivar' }))) return;
    try { await api.admin('activar', { id: p.id, activo }); aviso(activo ? 'Usuario reactivado.' : 'Usuario desactivado.'); await recargar(); }
    catch (e) { aviso(e.message, 'error'); }
  }
  function editar(p) {
    const nombre = entrada({ value: p.nombre, maxlength: 120 });
    const tipo = seleccion([['basico', 'Básico'], ['volumen', 'Volumen']], p.tipo || 'basico');
    const correo = entrada({ type: 'email', value: p.correo_contacto || '', maxlength: 160 });
    const tel = entrada({ type: 'tel', value: p.telefono || '', maxlength: 30 });
    const prov = p.rol === 'proveedor';
    const usuario = entrada({ value: p.usuario || '', maxlength: 40, autocapitalize: 'none', spellcheck: 'false' });
    const numProv = entrada({ value: p.num_prov || '', maxlength: 20 });
    const comprador = entrada({ value: p.comprador || '', maxlength: 120 });
    const entrega = entrada({ value: p.tipo_entrega || '', maxlength: 80 });
    modal({ titulo: `Editar: ${p.nombre}`,
      cuerpo: [prov ? campo('No. Prov', numProv) : null,
        campo(prov ? 'Proveedor' : 'Nombre', nombre, prov ? 'Es el usuario con el que el proveedor inicia sesión.' : null),
        prov ? campo('Comprador', comprador) : null, prov ? campo('Tipo de entrega', entrega) : null,
        prov ? campo('Tipo', tipo) : campo('Usuario', usuario, 'Con este nombre inicia sesión (sin espacios ni acentos).'),
        campo(prov ? 'Correo de contacto (opcional)' : 'Correo (opcional)', correo), campo('Teléfono (opcional)', tel)],
      acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, { texto: 'Guardar', onClick: async () => {
        await api.rpc('admin_actualizar_perfil', { p_id: p.id, p_nombre: nombre.value, p_tipo: prov ? tipo.value : null, p_correo: correo.value, p_telefono: tel.value,
          ...(prov ? { p_num_prov: numProv.value, p_comprador: comprador.value, p_tipo_entrega: entrega.value } : { p_usuario: usuario.value }) });
        aviso('Cambios guardados.'); await recargar(); } }] });
  }
  function nuevo() {
    const nombre = entrada({ maxlength: 120 });
    const rol = seleccion([['admin', 'Administrador'], ['directivo', 'Personal ISSSTE']], 'directivo');
    const tipo = seleccion([['basico', 'Básico'], ['volumen', 'Volumen']], 'basico');
    const correo = entrada({ type: 'email', maxlength: 160 });
    const tel = entrada({ type: 'tel', maxlength: 30 });
    const usuario = entrada({ maxlength: 40, autocapitalize: 'none', spellcheck: 'false', placeholder: 'ej. maria.lopez' });
    const numProv = entrada({ maxlength: 20 });
    const comprador = entrada({ maxlength: 120 });
    const entrega = entrada({ maxlength: 80 });
    modal({ titulo: esProv ? 'Nuevo proveedor' : 'Nuevo usuario del personal',
      cuerpo: esProv ? [campo('No. Prov', numProv), campo('Proveedor', nombre, 'Es el usuario con el que iniciará sesión (se escribe tal cual aparece en el buscador).'),
          campo('Comprador', comprador), campo('Tipo de entrega', entrega), campo('Tipo', tipo), campo('Correo de contacto (opcional)', correo), campo('Teléfono (opcional)', tel)]
        : [campo('Nombre completo', nombre), campo('Rol', rol), campo('Usuario', usuario, 'Con este nombre iniciará sesión (sin espacios ni acentos).'),
          campo('Correo (opcional)', correo), campo('Teléfono (opcional)', tel)],
      acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, { texto: 'Crear usuario', onClick: async () => {
        const r = await api.admin('crear', esProv
          ? { rol: 'proveedor', nombre: nombre.value, tipo: tipo.value, correo: correo.value, telefono: tel.value, num_prov: numProv.value, comprador: comprador.value, tipo_entrega: entrega.value }
          : { rol: rol.value, nombre: nombre.value, usuario: usuario.value, correo: correo.value, telefono: tel.value });
        await recargar();
        mostrarCredencial({ nombre: r.nombre, usuario: esProv ? r.nombre : usuario.value.trim().toLowerCase(), password: r.password_temporal }); } }] });
  }
  function importar() {
    const area = h('textarea', { rows: 8, placeholder: 'Pega aquí desde Excel, en este orden:\nNo. Prov, Proveedor, Comprador, Tipo de entrega, Tipo\n1234\tGalletas Ejemplo SA\tJuan Pérez\tDirecta\tvolumen', 'aria-label': 'Lista de proveedores' });
    const vista = h('div', { class: 'tabla-scroll' });
    const revisar = () => {
      const filas = parsearFilas(area.value);
      vaciar(vista);
      if (!filas.length) return;
      vista.append(h('table', { class: 'tabla' }, h('thead', {}, h('tr', {}, ['No. Prov', 'Proveedor', 'Comprador', 'Tipo de entrega', 'Tipo', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, filas.map((f) => h('tr', { class: f.tipo && f.nombre.length >= 2 ? '' : 'fila-error' },
          h('td', {}, f.num_prov), h('td', {}, f.nombre), h('td', {}, f.comprador), h('td', {}, f.tipo_entrega), h('td', {}, f.tipo ? ETQ_TIPO[f.tipo] : `¿"${f.tipoTxt}"?`),
          h('td', {}, f.tipo && f.nombre.length >= 2 ? '✓' : 'Revisar'))))));
    };
    area.addEventListener('input', revisar);
    modal({ titulo: 'Importar proveedores desde Excel', ancho: true,
      cuerpo: [h('p', { class: 'texto-suave' }, 'Copia las celdas en Excel con las columnas No. Prov, Proveedor, Comprador, Tipo de entrega y Tipo (básico o volumen), sin importar si incluyes la fila de encabezados, y pégalas aquí. Se crea un usuario por fila con una contraseña temporal. Opcional: agrega Correo y Teléfono como columnas 6 y 7.'), area, vista],
      acciones: [{ texto: 'Cancelar', clase: 'btn btn-sec' }, { texto: 'Crear usuarios', onClick: async ({ boton }) => {
        const filas = parsearFilas(area.value);
        const malas = filas.filter((f) => !f.tipo || f.nombre.length < 2);
        if (!filas.length) { aviso('Pega al menos una fila.', 'error'); return false; }
        if (malas.length) { aviso(`Corrige las ${malas.length} fila(s) marcadas antes de continuar.`, 'error'); return false; }
        const resultados = [];
        for (let i = 0; i < filas.length; i += 25) {
          boton.textContent = `Creando… ${Math.min(i + 25, filas.length)}/${filas.length}`;
          const r = await api.admin('importar', { filas: filas.slice(i, i + 25).map((f) => ({ nombre: f.nombre, tipo: f.tipo, correo: f.correo, telefono: f.telefono, num_prov: f.num_prov, comprador: f.comprador, tipo_entrega: f.tipo_entrega })) });
          resultados.push(...r.resultados);
        }
        await recargar(); mostrarResultadosImportacion(resultados); } }] });
  }
  function mostrarResultadosImportacion(res) {
    const ok = res.filter((r) => r.ok), mal = res.filter((r) => !r.ok);
    modal({ titulo: `Importación: ${ok.length} creados${mal.length ? `, ${mal.length} con error` : ''}`, ancho: true,
      cuerpo: [h('p', { class: 'nota' }, 'Descarga las contraseñas ahora: no se podrán ver después. Guarda el archivo en un lugar seguro y bórralo cuando ya las hayas entregado.'),
        h('div', { class: 'fila-botones' }, ok.length ? h('button', { type: 'button', class: 'btn', onClick: () => descargarCSV('credenciales_proveedores.csv', [['No. Prov', 'Usuario (nombre del proveedor)', 'Tipo', 'Contraseña temporal'], ...ok.map((r) => [r.num_prov, r.nombre, ETQ_TIPO[r.tipo], r.password_temporal])]) }, 'Descargar credenciales (CSV)') : null,
          ok.length ? h('button', { type: 'button', class: 'btn btn-sec', onClick: () => copiar(ok.map((r) => `${r.nombre}\t${r.password_temporal}`).join('\n')) }, 'Copiar (para pegar en Excel)') : null),
        mal.length ? h('div', { class: 'tabla-scroll' }, h('table', { class: 'tabla' }, h('thead', {}, h('tr', {}, h('th', {}, 'Nombre'), h('th', {}, 'Problema'))), h('tbody', {}, mal.map((r) => h('tr', { class: 'fila-error' }, h('td', {}, r.nombre), h('td', {}, r.error)))))) : null],
      acciones: [{ texto: 'Cerrar' }] });
  }

  // ---------- pintar ----------
  const quitaAc = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const filtrar = () => {
    const q = quitaAc(estado.q.trim());
    return lista.filter((p) => (!q || quitaAc(p.nombre).includes(q) || quitaAc(p.correo_contacto).includes(q) || quitaAc(p.usuario).includes(q) || quitaAc(p.num_prov).includes(q) || quitaAc(p.comprador).includes(q)) && (!estado.tipo || p.tipo === estado.tipo) && (estado.activo === '' || String(p.activo) === estado.activo));
  };
  const buscador = h('input', { type: 'search', placeholder: 'Buscar por nombre, No. Prov, comprador o correo…', value: estado.q, 'aria-label': 'Buscar usuario' });
  const contador = h('p', { class: 'texto-suave', 'aria-live': 'polite' });
  const cuerpoTabla = h('tbody');
  // Solo se vuelve a dibujar la tabla (no toda la pantalla), así el cursor se queda en el buscador mientras se escribe.
  const pintarFilas = () => {
    const filtrada = filtrar();
    contador.textContent = `${filtrada.length} de ${lista.length}`;
    vaciar(cuerpoTabla);
    if (!filtrada.length) cuerpoTabla.append(h('tr', {}, h('td', { colspan: esProv ? 9 : 6, class: 'texto-suave' }, 'No hay resultados con ese filtro.')));
    for (const p of filtrada) cuerpoTabla.append(h('tr', { class: p.activo ? '' : 'fila-inactiva' },
        (esProv ? [h('td', {}, p.num_prov || '—'), h('td', {}, p.nombre), h('td', {}, p.comprador || '—'), h('td', {}, p.tipo_entrega || '—'), h('td', {}, ETQ_TIPO[p.tipo]), h('td', {}, p.correo_contacto || '—'), h('td', {}, p.telefono || '—')]
          : [h('td', {}, p.nombre), h('td', {}, p.usuario || '—'), h('td', {}, ETQ_ROL[p.rol]), h('td', {}, p.correo_contacto || '—')]),
        h('td', {}, chip(p.activo ? 'Activo' : 'Inactivo', p.activo ? 'chip-libre' : 'chip-nd'), p.debe_cambiar_password ? chip('Contraseña temporal', 'chip-aviso') : null),
        h('td', { class: 'acciones-fila' }, puedeGestionar && p.rol !== 'admin_principal' ? menuAcciones('Acciones', [
          { texto: 'Editar', icono: 'editar', onClick: () => editar(p) },
          { texto: 'Reiniciar contraseña', icono: 'llave', onClick: () => reiniciar(p) },
          { texto: p.activo ? 'Desactivar' : 'Reactivar', icono: p.activo ? 'desactivar' : 'activar', peligro: p.activo, onClick: () => activar(p, !p.activo) }]) : null)));
  };
  buscador.addEventListener('input', () => { estado.q = buscador.value; pintarFilas(); });
  const fTipo = seleccion([['', 'Todos los tipos'], ['basico', 'Básicos'], ['volumen', 'Volumen']], estado.tipo, { 'aria-label': 'Filtrar por tipo' });
  fTipo.addEventListener('change', () => { estado.tipo = fTipo.value; pintarFilas(); });
  const fAct = seleccion([['', 'Todos'], ['true', 'Activos'], ['false', 'Inactivos']], estado.activo, { 'aria-label': 'Filtrar por estado' });
  fAct.addEventListener('change', () => { estado.activo = fAct.value; pintarFilas(); });

  const pestanas = esPrincipal ? h('div', { class: 'pestanas', role: 'tablist' },
    h('button', { type: 'button', class: `pestana${esProv ? ' activa' : ''}`, onClick: () => { estado.pestana = 'proveedores'; estado.tipo = ''; recargar(); } }, 'Proveedores'),
    h('button', { type: 'button', class: `pestana${!esProv ? ' activa' : ''}`, onClick: () => { estado.pestana = 'personal'; estado.tipo = ''; recargar(); } }, 'Personal (administradores y personal ISSSTE)')) : null;

  llenar(raiz, pestanas,
    h('div', { class: 'barra-herramientas' }, buscador, esProv ? fTipo : null, fAct,
      puedeGestionar ? h('button', { type: 'button', class: 'btn', onClick: nuevo }, esProv ? '+ Nuevo proveedor' : '+ Nuevo usuario') : null,
      puedeGestionar && esProv ? h('button', { type: 'button', class: 'btn btn-sec', onClick: importar }, 'Importar desde Excel') : null),
    contador,
    h('div', { class: 'tabla-scroll tabla-fija', tabindex: '0', role: 'region', 'aria-label': 'Tabla de usuarios (se desliza hacia los lados y hacia abajo)' }, h('table', { class: 'tabla' },
      h('thead', {}, h('tr', {}, (esProv ? ['No. Prov', 'Proveedor', 'Comprador', 'Tipo de entrega', 'Tipo', 'Correo', 'Teléfono', 'Estado', ''] : ['Nombre', 'Usuario', 'Rol', 'Correo', 'Estado', '']).map((t) => h('th', {}, t)))),
      cuerpoTabla)));
  pintarFilas();
}
