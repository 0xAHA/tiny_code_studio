// Bundles the editor with esbuild. Output: dist/ (served as-is by server.py).
import { build } from 'esbuild';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const out = 'dist';
const monaco = 'node_modules/monaco-editor/esm/vs';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const common = {
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['es2022'],
  legalComments: 'none',
  logLevel: 'warning',
  outdir: out,
  entryNames: '[name]',
  assetNames: '[name]',
  loader: { '.ttf': 'file' },
};

await build({ ...common, entryPoints: { main: 'src/main.js' } });
// The terminal (xterm.js) is its own file, fetched the first time the panel opens.
await build({ ...common, entryPoints: { terminal: 'src/terminal.js' } });
// Web workers: the editor worker, plus JSON (Monaco loads it from next to main.js).
await build({
  ...common,
  entryPoints: {
    'editor.worker': `${monaco}/editor/editor.worker.js`,
    'json.worker': `${monaco}/languages/features/json/json.worker.js`,
  },
});

cpSync('index.html', join(out, 'index.html'));
cpSync('favicon.svg', join(out, 'favicon.svg'));

// Pre-compress so the server never spends CPU on it.
let raw = 0;
let gz = 0;
for (const f of readdirSync(out)) {
  const p = join(out, f);
  raw += statSync(p).size;
  if (/\.(js|css|ttf|svg|html)$/.test(f)) {
    const z = gzipSync(readFileSync(p), { level: 9 });
    writeFileSync(`${p}.gz`, z);
    gz += z.length;
  }
}
console.log(`built ${out}: ${(raw / 1024).toFixed(0)} KiB raw, ${(gz / 1024).toFixed(0)} KiB over the wire`);
