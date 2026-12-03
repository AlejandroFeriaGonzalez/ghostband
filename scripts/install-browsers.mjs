// Installs Playwright's Chromium inside frontend/node_modules (PLAYWRIGHT_BROWSERS_PATH=0), the
// location playwright.config.ts uses, regardless of any user-level browser cache setting.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'frontend');
const r = spawnSync('npx playwright install chromium', { cwd: frontend, stdio: 'inherit', shell: true, env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: '0' } });
process.exit(r.status ?? 1);
