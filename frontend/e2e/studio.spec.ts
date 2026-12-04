// Studio interactions beyond the hero moment: timeline seek, keyboard shortcuts, the ghost track
// controls and relaxed matching. Runs against the static test build (no backend).
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { gb, openDemo, watchConsole } from './helpers';

const DEMO_MANIFEST = path.resolve(import.meta.dirname, '..', 'public', 'demo', 'manifest.json');
const demoDuration = (): number => (JSON.parse(fs.readFileSync(DEMO_MANIFEST, 'utf8')) as { durationSec: number }).durationSec;

test('timeline: clicking the middle of a waveform seeks to the middle of the song', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  const duration = demoDuration();
  expect((await gb(page)).position).toBe(0);

  const wave = page.locator('.wave').first(); // drums, the first stem row
  const box = (await wave.boundingBox())!;
  await wave.click({ position: { x: box.width * 0.5, y: box.height / 2 } });
  await expect.poll(async () => (await gb(page)).position).toBeGreaterThan(duration / 2 - 1.5);
  const s = await gb(page);
  expect(Math.abs(s.position - duration / 2)).toBeLessThan(1.5);
  expect(s.status).not.toMatch(/PLAYING|RESUMING/); // seeking while paused does not start playback

  await wave.click({ position: { x: box.width * 0.25, y: box.height / 2 } });
  await expect.poll(async () => Math.abs((await gb(page)).position - duration / 4)).toBeLessThan(1.5);
  expect(errors).toEqual([]);
});

test('keyboard shortcuts: Space plays and pauses, 1 2 3 switch modes, right arrow skips while waiting', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);

  await page.keyboard.press('Space');
  await expect.poll(async () => (await gb(page)).status).toBe('PLAYING');
  await expect.poll(async () => (await gb(page)).position, { timeout: 5000 }).toBeGreaterThan(0.3);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await gb(page)).status).toBe('PAUSED');

  await page.keyboard.press('Digit2');
  await expect.poll(async () => (await gb(page)).mode).toBe('learn');
  await page.keyboard.press('Digit1');
  await expect.poll(async () => (await gb(page)).mode).toBe('jam');
  await page.keyboard.press('Digit3');
  await expect.poll(async () => (await gb(page)).mode).toBe('adaptive');
  await expect(page.getByTestId('mode-adaptive')).toHaveClass(/\bon\b/);

  // From the top, Adaptive waits for the first chord at once; the right arrow skips it.
  await page.evaluate(() => window.__ghostband!.seek(0));
  await page.keyboard.press('Space');
  await expect.poll(async () => (await gb(page)).status).toBe('WAITING_FOR_CHORD');
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await gb(page)).status).toMatch(/PLAYING|RESUMING/);
  expect((await gb(page)).outcomes[0]).toBe('skipped');
  expect(errors).toEqual([]);
});

// The ghost track's audio gain (guide x volume) cannot be read from the DOM, so this checks the UI
// state only: which stem is "your part" and the guide slider's value.
test('ghost track: keys is your part with the guide at 0; "I\'ll play this" moves it to bass; "Give back" clears it', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  await expect(page.getByTestId('strip-keys')).toContainText('your part');
  const guide = page.getByTestId('ghost-guide');
  await expect(guide).toHaveCount(1);
  await expect(guide).toHaveValue('0');
  await expect(page.getByTestId('strip-keys').getByTestId('ghost-guide')).toHaveCount(1);

  await guide.fill('0.5');
  await expect(guide).toHaveValue('0.5');

  await page.getByTestId('part-bass').click();
  await expect(page.getByTestId('strip-bass')).toContainText('your part');
  await expect(page.getByTestId('strip-keys')).not.toContainText('your part');
  await expect(page.getByTestId('strip-bass').getByTestId('ghost-guide')).toHaveCount(1);
  await expect(page.getByTestId('strip-keys').getByTestId('ghost-guide')).toHaveCount(0);
  await expect(page.getByTestId('part-bass')).toHaveText('Give back');

  await page.getByTestId('part-bass').click();
  await expect(page.getByText('your part')).toHaveCount(0);
  await expect(page.getByTestId('ghost-guide')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('relaxed matching: with the setting on, root + third of Am is enough for the band to come in', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  await page.getByTestId('settings').click();
  const relaxed = page.getByTestId('relaxed');
  await expect(relaxed).not.toBeChecked();
  await relaxed.check();
  await expect(relaxed).toBeChecked();
  await page.locator('aside.settings').getByRole('button', { name: 'Close' }).click(); // the panel covers the mode switch

  await page.getByTestId('mode-adaptive').click();
  await page.getByTestId('play').click();
  await expect.poll(async () => (await gb(page)).status).toBe('WAITING_FOR_CHORD');
  expect((await gb(page)).expected?.label).toBe('Am');
  await page.evaluate(() => window.__ghostband!.chord([57, 60])); // A and C only, no E
  await expect.poll(async () => (await gb(page)).status, { timeout: 3000 }).toMatch(/CHORD_RECOGNIZED|RESUMING|PLAYING/);
  expect(errors).toEqual([]);
});

test('taking the bass part switches to the synth bass; giving it back restores the piano', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  const status = page.locator('.statusbar');
  await expect(status).toContainText('Salamander Grand Piano');
  await page.getByTestId('part-bass').click();
  await expect(status).toContainText('Synth bass');
  await expect(page.locator('.guide')).toContainText('on the synth bass');
  await page.evaluate(() => window.__ghostband!.chord([48]));
  await page.waitForTimeout(150);
  await page.evaluate(() => window.__ghostband!.releaseAll());
  await page.getByTestId('part-bass').click(); // "Give back"
  await expect(status).toContainText('Salamander Grand Piano', { timeout: 20_000 });
  expect(errors).toEqual([]);
});
test('drums: taking the drums gives a drum kit, and in Adaptive any hit brings the band back in', async ({ page }) => {
  const errors = watchConsole(page);
  await openDemo(page);
  await page.getByTestId('part-drums').click();
  await expect(page.locator('.statusbar')).toContainText('Drum kit');
  await expect(page.locator('.guide')).toContainText('on the drum kit');
  await expect(page.locator('[data-midi="60"]')).toContainText('Kick');
  await page.getByTestId('mode-adaptive').click();
  await page.getByTestId('play').click();
  await expect.poll(async () => (await gb(page)).status).toBe('WAITING_FOR_CHORD');
  await expect(page.getByTestId('waiting-chord')).toHaveText('Hit any drum');
  await page.evaluate(() => window.__ghostband!.chord([38])); // a snare hit, not an Am chord
  await expect.poll(async () => (await gb(page)).status, { timeout: 3000 }).toMatch(/CHORD_RECOGNIZED|RESUMING|PLAYING/);
  await page.evaluate(() => window.__ghostband!.releaseAll());
  // Several drums on the same synth in one go (rim + snare + snare 2, two hats) must not throw.
  await page.evaluate(() => window.__ghostband!.chord([61, 62, 64, 66, 70, 74]));
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__ghostband!.releaseAll());
  // Give the drums back: the piano and chord guidance return.
  await page.getByTestId('part-drums').click();
  await expect(page.locator('.statusbar')).toContainText('Salamander Grand Piano', { timeout: 20_000 });
  expect(errors).toEqual([]);
});