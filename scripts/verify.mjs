// Cross-platform build proof: lint, type checks, unit/property tests (frontend + backend), e2e.
// Usage: node scripts/verify.mjs [--fast]   (--fast skips Playwright e2e)
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frontend = path.join(root, 'frontend');
const backend = path.join(root, 'backend');
const fast = process.argv.includes('--fast');

const steps = [
  ['frontend: lint', 'npm', ['run', 'lint'], frontend],
  ['frontend: typecheck', 'npm', ['run', 'typecheck'], frontend],
  ['frontend: unit + property tests', 'npm', ['run', 'test'], frontend],
  ['backend: lint', 'uv', ['run', 'ruff', 'check', '.'], backend],
  ['backend: typecheck', 'uv', ['run', 'mypy', 'app'], backend],
  ['backend: unit + property tests', 'uv', ['run', 'pytest', '-q'], backend],
];
if (!fast) {
  steps.push(['frontend: hosted build check (GitHub Pages sub-path, no test handle)', 'node', ['scripts/check-build.mjs'], root]);
  steps.push(['frontend: e2e (Playwright, Chromium)', 'npm', ['run', 'e2e'], frontend]);
}

const results = [];
for (const [name, cmd, args, cwd] of steps) {
  const started = Date.now();
  console.log(`\n=== ${name} ===`);
  // shell: true so npm.cmd / uv.exe resolve on Windows without PowerShell execution policy issues.
  const r = spawnSync([cmd, ...args].join(' '), { cwd, stdio: 'inherit', shell: true });
  const ok = r.status === 0;
  results.push({ name, ok, seconds: ((Date.now() - started) / 1000).toFixed(1) });
  if (!ok) break;
}

console.log('\n=== verify summary ===');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.seconds}s)`);
const skipped = steps.length - results.length;
if (skipped > 0) console.log(`SKIP  ${skipped} later step(s) after failure`);
const allOk = results.length === steps.length && results.every((r) => r.ok);
console.log(allOk ? '\nVERIFY GREEN' : '\nVERIFY RED');
process.exit(allOk ? 0 : 1);
