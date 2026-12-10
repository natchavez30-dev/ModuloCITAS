// Empaqueta la interfaz en la carpeta "dist" (lista para subir a Netlify).
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, existsSync, copyFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
await build({ entryPoints: ['src/main.js'], bundle: true, minify: true, format: 'esm', target: 'es2020', outdir: 'dist', entryNames: 'app', chunkNames: 'chunk-[hash]', splitting: true, legalComments: 'none' });
copyFileSync('src/index.html', 'dist/index.html');
copyFileSync('src/styles.css', 'dist/styles.css');
cpSync('public', 'dist', { recursive: true });
// Si no existe config.js, se deja la plantilla para que la completes
if (!existsSync('public/config.js')) copyFileSync('public/config.example.js', 'dist/config.js');
console.log('Listo: carpeta dist generada.');
