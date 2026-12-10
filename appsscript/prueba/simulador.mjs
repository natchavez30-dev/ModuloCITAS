// Simulador mínimo de Google Apps Script (Sheets, Lock, Cache, Utilities...) para probar Codigo.gs en Node.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createHmac, createHash, randomUUID } from 'node:crypto';

export function crearEntorno({ ahora = '2026-11-23T18:00:00Z' } = {}) {
  const reloj = { t: new Date(ahora).getTime() };
  class Hoja {
    constructor(nombre) { this.nombre = nombre; this.datos = []; this.cols = 1; this.formatos = new Set(); }
    getLastRow() { let n = 0; this.datos.forEach((f, i) => { if (f && f.some((v) => v !== '' && v != null)) n = i + 1; }); return n; }
    getMaxRows() { return Math.max(1000, this.datos.length); }
    getMaxColumns() { return Math.max(this.cols, 26); }
    insertColumnsAfter() {}
    setFrozenRows() {}
    getRange(r, c, nr = 1, nc = 1) {
      const h = this; const rg = {
        getValues() { const o = []; for (let i = 0; i < nr; i++) { const f = []; for (let j = 0; j < nc; j++) f.push(((h.datos[r - 1 + i] || [])[c - 1 + j]) ?? ''); o.push(f); } return o; },
        setValues(v) { v.forEach((fila, i) => { const R = (h.datos[r - 1 + i] ||= []); fila.forEach((x, j) => { R[c - 1 + j] = x; }); }); return rg; },
        setValue(x) { return rg.setValues([[x]]); },
        setNumberFormat() { return rg; }, setFontWeight() { return rg; }, setBackground() { return rg; },
      };
      return rg;
    }
    appendRow(fila) { this.datos[this.getLastRow()] = [...fila]; }
    deleteRow(n) { this.datos.splice(n - 1, 1); }
  }
  const hojas = new Map();
  const disparadores = [];
  const ss = {
    getSheetByName: (n) => hojas.get(n) || null,
    insertSheet: (n) => { const h = new Hoja(n); hojas.set(n, h); return h; },
    getSheets: () => [...hojas.values()], deleteSheet: (h) => hojas.delete(h.nombre),
  };
  let candado = false;
  const cache = new Map(), props = new Map();
  const bytes = (b) => [...b].map((x) => (x > 127 ? x - 256 : x));
  const FDate = class extends Date { constructor(...a) { if (a.length) super(...a); else super(reloj.t); } static now() { return reloj.t; } };
  const ctx = {
    console, Date: FDate, Math, JSON, Object, Array, String, Number, isNaN, isFinite, parseInt, Error, Uint8Array, RegExp,
    ScriptApp: { getProjectTriggers: () => disparadores.slice(), deleteTrigger: (t) => { const i = disparadores.indexOf(t); if (i >= 0) disparadores.splice(i, 1); }, newTrigger: (f) => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => { const t = { getHandlerFunction: () => f }; disparadores.push(t); return t; } }) }) }) },
    SpreadsheetApp: { getActive: () => ss, flush() {}, getUi: () => { throw new Error('sin interfaz'); } },
    LockService: { getScriptLock: () => ({
      tryLock() { if (candado) throw new Error('CANDADO ANIDADO (en Apps Script esto se bloquearía)'); candado = true; return true; },
      releaseLock() { candado = false; } }) },
    CacheService: { getScriptCache: () => ({
      get: (k) => { const v = cache.get(k); return v && v.vence > reloj.t ? v.valor : null; },
      put: (k, v, seg = 600) => { cache.set(k, { valor: v, vence: reloj.t + seg * 1000 }); },
      remove: (k) => cache.delete(k) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, v) }) },
    HtmlService: { createHtmlOutputFromFile: () => ({ setTitle() { return this; }, addMetaTag() { return this; }, setXFrameOptionsMode() { return this; } }), XFrameOptionsMode: { DEFAULT: 'DEFAULT' } },
    Utilities: {
      getUuid: () => randomUUID(),
      computeHmacSha256Signature: (msg, key) => bytes(createHmac('sha256', key).update(msg).digest()),
      computeDigest: (alg, txt) => bytes(createHash('sha256').update(txt, 'utf8').digest()),
      DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' },
      sleep() {},
      formatDate: (d, tz, fmt) => { const l = new Date(d.getTime() - 6 * 3600 * 1000); if (fmt !== 'yyyy-MM-dd') throw new Error('formato no soportado'); return l.toISOString().slice(0, 10); },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../Codigo.gs', import.meta.url), 'utf8') + '\n;this.__api = api; this.__ctx = { instalar, crearPrincipal, generarPassword, onEdit, mantenerCaliente, modoRapido };', ctx);
  const llamar = (token, nombre, args) => ctx.__api(token, nombre, args);
  return { ctx, llamar, reloj, hojas, ss, cache, avanzar: (ms) => { reloj.t += ms; }, fijar: (iso) => { reloj.t = new Date(iso).getTime(); for (const [k, v] of cache) if (k.startsWith('s:')) { const d = JSON.parse(v.valor); d.t = reloj.t; cache.set(k, { valor: JSON.stringify(d), vence: reloj.t + 6 * 3600 * 1000 }); } },
    editado: () => ctx.__ctx.onEdit(), mantener: () => ctx.__ctx.mantenerCaliente(), modoRapido: (x) => ctx.__ctx.modoRapido(x), instalar: () => ctx.__ctx.instalar(), crearPrincipal: (n, u, c) => ctx.__ctx.crearPrincipal(n, u, c) };
}
