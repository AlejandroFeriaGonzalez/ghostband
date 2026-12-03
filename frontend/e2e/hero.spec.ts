// The hero moment (brief §4/§6): the band stops and waits at a chord change, and comes back by
// itself, from the chord change, when the right chord is played.
import { expect, test } from '@playwright/test';
import { gb, openDemo, playChord, releaseAll, watchConsole } from './helpers';

test('Adaptive: the band waits for the right chord and resumes from the checkpoint', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);

  await page.getByTestId('mode-adaptive').click();
  await page.getByTestId('play').click();

  // First chord counts the band in: waiting immediately at 0.
  await expect.poll(async () => (await gb(page)).status).toBe('WAITING_FOR_CHORD');
  let s = await gb(page);
  expect(s.expected?.label).toBe('Am');
  await expect(page.getByTestId('waiting-banner')).toContainText('Your band is waiting for you.');
  await playChord(page, 'Am');
  await expect.poll(async () => (await gb(page)).status).toMatch(/PLAYING|RESUMING/);
  await releaseAll(page);

  // Do not play the next chord: the band must stop at the change and hold there.
  const next = (await gb(page)).expected!;
  expect(next.label).toBe('F');
  await expect.poll(async () => (await gb(page)).status, { timeout: 10_000 }).toBe('WAITING_FOR_CHORD');
  s = await gb(page);
  expect(s.expected).toEqual(next);
  const held1 = s.position;
  expect(Math.abs(held1 - next.time)).toBeLessThan(0.005);

  // The transport position stops advancing.
  await page.waitForTimeout(1000);
  s = await gb(page);
  expect(s.status).toBe('WAITING_FOR_CHORD');
  expect(Math.abs(s.position - held1)).toBeLessThan(0.001);
  await expect(page.getByTestId('waiting-chord')).toHaveText('F');
  await page.screenshot({ path: 'test-results/hero-waiting.png' });

  // A wrong chord keeps it waiting.
  await playChord(page, 'G');
  await expect.poll(async () => (await gb(page)).liveMatch).toBe('incorrect');
  await page.waitForTimeout(600);
  s = await gb(page);
  expect(s.status).toBe('WAITING_FOR_CHORD');
  expect(Math.abs(s.position - held1)).toBeLessThan(0.001);
  await releaseAll(page);
  await page.waitForTimeout(450); // let the wrong notes leave the 400 ms evidence window

  // The right chord resumes playback from the checkpoint by itself.
  await playChord(page, 'F');
  await expect.poll(async () => (await gb(page)).status, { timeout: 3000 }).toMatch(/PLAYING|RESUMING/);
  s = await gb(page);
  expect(s.position).toBeGreaterThanOrEqual(next.time - 0.001);
  expect(s.position).toBeLessThan(next.time + 0.5);
  expect(s.outcomes[1]).toBe('afterWait');
  await page.waitForTimeout(500);
  const after = await gb(page);
  expect(after.position).toBeGreaterThan(s.position + 0.2); // moving again
  await releaseAll(page);

  expect(errors).toEqual([]);
});

test('Adaptive: playing in time never stops the band; skip always works', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  await page.getByTestId('mode-adaptive').click();
  await page.getByTestId('play').click();
  await expect.poll(async () => (await gb(page)).status).toBe('WAITING_FOR_CHORD');

  // Skip the first checkpoint with the on-screen button: the band starts from 0 without a match.
  await page.getByTestId('skip').click();
  await expect.poll(async () => (await gb(page)).status).toMatch(/PLAYING|RESUMING/);

  // Play F inside its window (one beat before the change): no pause at all.
  const f = (await gb(page)).expected!;
  await expect.poll(async () => (await gb(page)).position, { timeout: 10_000 }).toBeGreaterThan(f.time - 0.45);
  await playChord(page, 'F');
  await page.waitForTimeout(150);
  await releaseAll(page);
  await expect.poll(async () => (await gb(page)).position, { timeout: 5000 }).toBeGreaterThan(f.time + 0.5);
  const s = await gb(page);
  expect(s.status).toMatch(/PLAYING|RESUMING/);
  expect(s.outcomes.slice(0, 2)).toEqual(['skipped', 'onTime']);
  expect(errors).toEqual([]);
});

test('Adaptive: MIDI disconnect while waiting keeps waiting and shows a hint; on-screen keys still work', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  await page.getByTestId('mode-adaptive').click();
  await page.getByTestId('play').click();
  await expect.poll(async () => (await gb(page)).status).toBe('WAITING_FOR_CHORD');
  await page.evaluate(() => window.__ghostband!.simulateDisconnect());
  await expect(page.getByTestId('waiting-banner')).toContainText('disconnected');
  expect((await gb(page)).status).toBe('WAITING_FOR_CHORD');

  // Click A, C, E on the on-screen piano with the real mouse. One pointer can't hold three keys,
  // so the 400 ms evidence window has to carry the roll.
  for (const midi of [57, 60, 64]) {
    const key = page.locator(`[data-midi="${midi}"]`);
    const box = (await key.boundingBox())!;
    await key.click({ position: { x: box.width / 2, y: box.height - 12 } }); // below the black keys
  }
  await expect.poll(async () => (await gb(page)).status, { timeout: 3000 }).toMatch(/CHORD_RECOGNIZED|RESUMING|PLAYING/);
  expect(errors).toEqual([]);
});
