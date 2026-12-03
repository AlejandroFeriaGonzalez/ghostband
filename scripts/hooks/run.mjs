// Kiro hook runner. Hook commands may run under cmd.exe or PowerShell 5.1 on Windows (no `&&`),
// so every hook calls this one Node script with a task name.
//   node scripts/hooks/run.mjs engine-tests   PostFileSave on frontend/src/{engine,services}/**
//   node scripts/hooks/run.mjs ts-check       PostFileSave on frontend **/*.ts(x): eslint on the file + tsc
//   node scripts/hooks/run.mjs py-check       PostFileSave on backend/**/*.py: ruff on the file + fast pytest
// Exit code 1 + stderr reports the failure back to the agent.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const frontend = path.join(root, 'frontend');
const backend = path.join(root, 'backend');
const task = process.argv[2];

/** Best-effort: the saved file path from the hook's STDIN event JSON. */
function savedFile() {
  try {
    if (process.stdin.isTTY) return null;
    const raw = readFileSync(0, 'utf8');
    if (!raw.trim()) return null;
    const ev = JSON.parse(raw);
    const candidates = [ev.file_path, ev.filePath, ev.path, ev.tool_input?.path, ev.tool_input?.file_path, ev.file?.path];
    return candidates.find((c) => typeof c === 'string') ?? null;
  } catch {
    return null;
  }
}

function run(label, cmd, args, cwd) {
  const r = spawnSync([cmd, ...args].join(' '), { cwd, shell: true, encoding: 'utf8' });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.status !== 0) {
    process.stderr.write(`[hook ${task}] ${label} FAILED\n${out.slice(-6000)}\n`);
    process.exit(1);
  }
  process.stdout.write(`[hook ${task}] ${label} ok\n`);
}

const file = savedFile();
const rel = (base) => (file ? path.relative(base, path.resolve(root, file)) : null);

switch (task) {
  case 'engine-tests':
    run('vitest engine+services', 'npx', ['vitest', 'run', 'src/engine', 'src/services', '--reporter=dot'], frontend);
    break;
  case 'ts-check': {
    const f = rel(frontend);
    run('eslint', 'npx', ['eslint', f && !f.startsWith('..') ? `"${f}"` : '.'], frontend);
    run('tsc', 'npx', ['tsc', '-b', '--noEmit'], frontend);
    break;
  }
  case 'py-check': {
    const f = rel(backend);
    run('ruff', 'uv', ['run', 'ruff', 'check', f && !f.startsWith('..') ? `"${f}"` : '.'], backend);
    run('pytest (fast)', 'uv', ['run', 'pytest', '-q', '-x'], backend);
    break;
  }
  default:
    process.stderr.write(`unknown hook task ${task}\n`);
    process.exit(2);
}
