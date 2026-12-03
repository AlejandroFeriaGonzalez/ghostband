// Screenshot review at 1440x900 (brief §4). Not part of `npm run verify`:
//   cd frontend; $env:SCREENSHOTS='1'; npx playwright test screenshots
// Writes docs/screenshots/*.png. Console errors fail the run.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { gb, openDemo, playChord, releaseAll, watchConsole } from './helpers';

const OUT = path.resolve(import.meta.dirname, '..', '..', 'docs', 'screenshots');
test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to capture');

test('capture review screenshots', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = watchConsole(page);
  await page.goto('/');
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/landing.png` });

  await openDemo(page);
  await page.getByTestId('play').click();
  await expect.poll(async () => (await gb(page)).position, { timeout: 30000 }).toBeGreaterThan(14);
  await page.evaluate(() => window.__ghostband!.chord([53, 57, 60]));
  await page.screenshot({ path: `${OUT}/studio-jam.png` });
  await releaseAll(page);

  await page.getByTestId('mode-learn').click();
  await page.evaluate(() => window.__ghostband!.seek(20));
  await page.waitForTimeout(900);
  const exp = (await gb(page)).expected;
  if (exp) await playChord(page, exp.label === 'Am' ? 'Am' : exp.label);
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${OUT}/studio-learn.png` });
  await releaseAll(page);

  await page.getByTestId('mode-adaptive').click();
  await page.evaluate(() => window.__ghostband!.seek(11.2));
  await expect.poll(async () => (await gb(page)).status, { timeout: 10000 }).toBe('WAITING_FOR_CHORD');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/studio-adaptive-waiting.png` });
  await page.evaluate(() => window.__ghostband!.chord([50, 55, 59]));
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/studio-adaptive-wrong.png` });
  await releaseAll(page);
  await page.waitForTimeout(450);
  const e2 = (await gb(page)).expected!;
  await playChord(page, e2.label);
  await page.waitForTimeout(60);
  await page.screenshot({ path: `${OUT}/studio-adaptive-recognized.png` });
  await page.waitForTimeout(800);
  await releaseAll(page);
  await page.getByTestId('settings').click();
  await page.screenshot({ path: `${OUT}/studio-settings.png` });
  expect(errors).toEqual([]);
});
