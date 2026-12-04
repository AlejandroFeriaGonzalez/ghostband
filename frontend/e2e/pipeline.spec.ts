// Real upload -> Demucs separation -> analysis -> studio, through the UI, against a running
// backend. Not part of `npm run verify` (it needs PyTorch and the model). Run with:
//   npm run backend            (terminal 1, repo root)
//   npm run dev                (terminal 2, repo root)
//   cd frontend; $env:PIPELINE_E2E='1'; npx playwright test pipeline
// Against the hosted site: also set PIPELINE_URL (frontend) and PIPELINE_API (backend).
// It uploads a freshly cut excerpt of demo/out/mix.wav (new bytes each run, so the cache is not hit)
// and checks the studio opens with the backend's stems and chords.
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { watchConsole } from './helpers';

const DEV = process.env.PIPELINE_URL ?? 'http://localhost:5173';
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SHOTS = path.join(ROOT, 'docs', 'screenshots');

test.skip(!process.env.PIPELINE_E2E, 'set PIPELINE_E2E=1 with backend + dev server running');

test('upload a song, watch the real stages, land in the studio with separated stems', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = watchConsole(page);
  const mix = path.join(ROOT, 'demo', 'out', 'mix.wav');
  const out = path.join(ROOT, 'backend', 'data', 'e2e-upload.wav');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const start = (Date.now() % 997) / 1000; // a different excerpt every run
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(start), '-t', '45', '-i', mix, out]);

  await page.goto(DEV);
  await expect(page.getByText('Backend connected')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('upload-input').setInputFiles(out);

  await expect(page.getByRole('heading', { name: 'e2e-upload' })).toBeVisible();
  // Capture the page while the backend reports a real pipeline stage (not just the upload).
  await expect(page.locator('.stage.is-active .stage-label')).toHaveText(/Separating instruments|Analysing rhythm|Detecting chords|Preparing your band/, { timeout: 60_000 });
  await page.screenshot({ path: path.join(SHOTS, 'processing.png') });

  await expect(page.getByTestId('studio')).toBeVisible({ timeout: 200_000 });
  await expect(page.getByText(/Your upload/)).toBeVisible();
  // Production builds have no window.__ghostband, so wait for what the player sees: the piano loaded.
  await expect(page.locator('.statusbar')).toContainText(/Salamander Grand Piano|Synth piano/, { timeout: 30_000 });
  await expect(page.getByTestId('play')).toBeEnabled();
  // Report the backend's own measured stage timings for this upload.
  const id = new URL(page.url()).hash.replace('#/song/', '');
  const api = process.env.PIPELINE_API ?? 'http://localhost:8000';
  const status = (await (await fetch(`${api}/api/songs/${id}`)).json()) as { timings: Record<string, number> };
  console.log('PIPELINE_TIMINGS', JSON.stringify(status.timings));
  for (const stem of ['drums', 'bass', 'other', 'vocals']) await expect(page.getByTestId(`strip-${stem}`)).toBeVisible();
  await expect(page.getByTestId('strip-other')).toContainText('your part');
  await page.screenshot({ path: path.join(SHOTS, 'studio-upload.png') });
  expect(errors).toEqual([]);
});
