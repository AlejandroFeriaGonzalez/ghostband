// Hosted (production, GitHub Pages sub-path) build smoke test. Not part of npm run verify.
//   node scripts/check-build.mjs                      (repo root; builds dist/ with base /ghostband/)
//   cd frontend; npx vite preview --base /ghostband/ --port 4180
//   $env:HOSTED_URL='http://localhost:4180/ghostband/'; npx playwright test hosted
import { expect, test } from '@playwright/test';
import { watchConsole } from './helpers';

const URL = process.env.HOSTED_URL;
test.skip(!URL, 'set HOSTED_URL to a running production build');

test('hosted build: demo plays under the sub-path with no backend and no console errors', async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto(URL!);
  await expect(page.getByTestId('backend-note')).toBeVisible();
  await page.getByTestId('try-demo').click();
  await expect(page.getByTestId('studio')).toBeVisible();
  await expect(page.getByText('Salamander Grand Piano')).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => 'ghostband' in window && '__ghostband' in window)).toBe(false);
  await page.getByTestId('mode-adaptive').click();
  await page.getByTestId('play').click();
  await expect(page.getByTestId('waiting-banner')).toContainText('Your band is waiting for you.');
  await page.keyboard.press('ArrowRight'); // skip the count-in chord
  await expect.poll(async () => page.getByTestId('time').textContent(), { timeout: 5000 }).not.toBe('0:00.0');
  expect(errors).toEqual([]);
});
