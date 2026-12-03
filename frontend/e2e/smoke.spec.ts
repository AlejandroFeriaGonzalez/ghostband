import { expect, test } from '@playwright/test';
import { gb, openDemo, watchConsole } from './helpers';

test('landing: tagline, demo action and an honest no-backend note', async ({ page }) => {
  const errors = watchConsole(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /missing one member: you/ })).toBeVisible();
  await expect(page.getByTestId('try-demo')).toBeVisible();
  // The test build has no backend configured: uploads are disabled and explained.
  await expect(page.getByRole('button', { name: 'Create your virtual band' })).toBeDisabled();
  await expect(page.getByTestId('backend-note')).toContainText('npm run backend');
  expect(errors).toEqual([]);
});

test('studio in Jam: play advances the clock, pause freezes it, seek moves it, mute toggles', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  await expect(page.getByText('Prepared demonstration')).toBeVisible();
  expect((await gb(page)).mode).toBe('jam');

  await page.getByTestId('play').click();
  await expect.poll(async () => (await gb(page)).position, { timeout: 5000 }).toBeGreaterThan(0.5);
  expect((await gb(page)).status).toBe('PLAYING');

  await page.getByTestId('play').click(); // pause
  await expect.poll(async () => (await gb(page)).status).toBe('PAUSED');
  const p1 = (await gb(page)).position;
  await page.waitForTimeout(400);
  expect(Math.abs((await gb(page)).position - p1)).toBeLessThan(0.001);

  await page.evaluate(() => window.__ghostband!.seek(30));
  await expect.poll(async () => (await gb(page)).position).toBeCloseTo(30, 2);
  await page.getByTestId('play').click();
  await expect.poll(async () => (await gb(page)).position, { timeout: 5000 }).toBeGreaterThan(30.3);

  const mute = page.getByTestId('mute-drums');
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'false');

  // The ghost track (your part) is the keys stem in the demo, silent by default.
  await expect(page.getByTestId('strip-keys')).toContainText('your part');
  expect(errors).toEqual([]);
});

test('Learn: guidance and per-chord feedback without ever pausing the band', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  await page.getByTestId('mode-learn').click();
  await page.getByTestId('play').click();
  await expect(page.getByTestId('target-chord')).toHaveText('Am');
  await page.evaluate(() => window.__ghostband!.chord([57, 60, 64]));
  await page.waitForTimeout(150);
  await page.evaluate(() => window.__ghostband!.releaseAll());
  // Let F pass without playing it: the band keeps going and the chord is marked missed.
  await expect.poll(async () => (await gb(page)).position, { timeout: 10_000 }).toBeGreaterThan(5.9);
  const s = await gb(page);
  expect(s.status).toBe('PLAYING');
  expect(s.outcomes[0]).toBe('onTime');
  expect(s.outcomes[1]).toBe('missed');
  await expect(page.getByTestId('accuracy')).toContainText('chords landed');
  expect(errors).toEqual([]);
});

test('end of song: playback completes, and play again restarts from the top', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  await page.evaluate(() => window.__ghostband!.seek(78.6));
  await page.getByTestId('play').click();
  await expect.poll(async () => (await gb(page)).status, { timeout: 5000 }).toBe('COMPLETED');
  await page.getByTestId('play').click();
  await expect.poll(async () => (await gb(page)).status).toBe('PLAYING');
  await expect.poll(async () => (await gb(page)).position, { timeout: 3000 }).toBeGreaterThan(0.1);
  expect((await gb(page)).position).toBeLessThan(5);
  expect(errors).toEqual([]);
});
test('loop a phrase: playback wraps back to the loop start and keeps playing', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  await page.evaluate(() => window.__ghostband!.seek(10));
  await page.getByTestId('loop').click();
  const loop = (await gb(page)).loop!;
  expect(loop.start).toBeLessThan(10);
  expect(loop.end).toBeGreaterThan(10);
  await page.evaluate((t) => window.__ghostband!.seek(t), loop.end - 0.4);
  await page.getByTestId('play').click();
  await expect.poll(async () => (await gb(page)).position, { timeout: 4000 }).toBeLessThan(loop.start + 1);
  const s = await gb(page);
  expect(s.status).toBe('PLAYING');
  expect(s.position).toBeGreaterThanOrEqual(loop.start - 0.01);
  await page.getByTestId('loop').click();
  expect((await gb(page)).loop).toBeNull();
  expect(errors).toEqual([]);
});
test('settings: switch to the electric piano and keep playing without errors', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  await page.getByTestId('settings').click();
  await page.getByTestId('instrument-sound').selectOption('electric');
  await expect(page.locator('.statusbar')).toContainText('Electric piano');
  await page.evaluate(() => window.__ghostband!.chord([60, 64, 67]));
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__ghostband!.releaseAll());
  await page.getByTestId('instrument-sound').selectOption('grand');
  await expect(page.locator('.statusbar')).toContainText('Salamander Grand Piano', { timeout: 20_000 });
  expect(errors).toEqual([]);
});