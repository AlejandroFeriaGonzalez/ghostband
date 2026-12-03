// Checks the hosted (static, production) build: it builds under a GitHub Pages sub-path and asserts
//  - asset URLs carry the base path,
//  - the demo session and piano samples are in the bundle,
//  - the test handle window.__ghostband is not shipped,
//  - no backend URL is baked in unless VITE_API_BASE_URL was set.
// Usage: node scripts/check-build.mjs   (part of npm run verify)
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frontend = path.join(root, 'frontend');
const dist = path.join(frontend, 'dist');
const BASE = '/ghostband/';

const env = { ...process.env, GHOSTBAND_BASE: BASE, VITE_API_BASE_URL: '' };
const r = spawnSync('npm run build', { cwd: frontend, stdio: 'inherit', shell: true, env });
if (r.status !== 0) process.exit(1);

const failures = [];
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
};

const html = readFileSync(path.join(dist, 'index.html'), 'utf8');
check(html.includes(`${BASE}assets/`), `index.html references ${BASE}assets/`);

for (const f of ['manifest.json', 'drums.flac', 'bass.flac', 'keys.flac', 'lead.flac'])
  check(existsSync(path.join(dist, 'demo', f)), `dist/demo/${f} present`);
check(existsSync(path.join(dist, 'samples', 'salamander', 'ATTRIBUTION.txt')), 'piano samples + attribution present');

const js = readdirSync(path.join(dist, 'assets'))
  .filter((f) => f.endsWith('.js'))
  .map((f) => readFileSync(path.join(dist, 'assets', f), 'utf8'))
  .join('\n');
check(!js.includes('__ghostband'), 'window.__ghostband is not in the production bundle');
check(!js.includes('localhost:8000'), 'no local backend URL baked into the hosted build');

const size = (dir) => readdirSync(dir).reduce((s, f) => {
  const p = path.join(dir, f);
  return s + (statSync(p).isDirectory() ? size(p) : statSync(p).size);
}, 0);
console.log(`dist size: ${(size(dist) / 1e6).toFixed(2)} MB`);

if (failures.length) {
  console.error(`\n${failures.length} build check(s) failed`);
  process.exit(1);
}
console.log('\nBUILD CHECK OK');
