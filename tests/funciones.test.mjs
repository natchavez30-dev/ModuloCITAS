// Pruebas del bloque compartido de las Edge Functions (sin necesitar Supabase).
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const leer = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const bloque = (src) => src.split('// <<COMPARTIDO>>')[1].split('// <</COMPARTIDO>>')[0];
const login = leer('../supabase/functions/login/index.ts');
const adminU = leer('../supabase/functions/admin-usuarios/index.ts');

test('el bloque compartido es idéntico en las dos funciones', () => {
  assert.equal(bloque(login), bloque(adminU));
});

const dir = mkdtempSync(join(tmpdir(), 'citas-'));
const archivo = join(dir, 'compartido.ts');
writeFileSync(archivo, bloque(login) + '\nexport { emailSintetico, normalizar, sinAcentos, generarPassword, sha256Hex };\n');
const lib = await import(pathToFileURL(archivo).href);

test('el correo interno es estable, opaco y depende de la clave secreta', async () => {
  const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const a = await lib.emailSintetico('x'.repeat(40), id);
  assert.equal(a, await lib.emailSintetico('x'.repeat(40), id));
  assert.notEqual(a, await lib.emailSintetico('y'.repeat(40), id));
  assert.notEqual(a, await lib.emailSintetico('x'.repeat(40), 'otro-id'));
  assert.match(a, /^u-[0-9a-f]{40}@citas\.invalid$/);
  assert.ok(!a.includes(id.slice(0, 8)), 'no debe filtrar el id');
});

test('normalizar y sinAcentos', () => {
  assert.equal(lib.normalizar('  Abarrotes   LA  Esquina  '), 'abarrotes la esquina');
  assert.equal(lib.sinAcentos('Cuétara Ñandú  S.A.'), 'cuetara nandu s.a.');
  assert.equal(lib.normalizar(null), '');
});

test('contraseñas temporales: formato, clases de caracteres y no se repiten', () => {
  const vistas = new Set();
  for (let i = 0; i < 2000; i++) {
    const p = lib.generarPassword();
    assert.match(p, /^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    assert.match(p, /[A-Z]/); assert.match(p, /[a-z]/); assert.match(p, /[2-9]/);
    assert.ok(!/[0O1lI]/.test(p), 'no debe tener caracteres ambiguos: ' + p);
    vistas.add(p);
  }
  assert.equal(vistas.size, 2000);
});

test('las funciones no exponen llaves ni usan la llave de servicio en el navegador', () => {
  for (const src of [login, adminU]) {
    assert.ok(!/eyJ[A-Za-z0-9_-]{20,}/.test(src), 'no debe haber tokens incrustados');
    assert.ok(/Deno\.env\.get\('SUPABASE_SERVICE_ROLE_KEY'\)/.test(src));
  }
});
