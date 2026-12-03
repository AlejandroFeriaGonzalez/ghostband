import { expect, type Page } from '@playwright/test';

declare global {
  interface Window {
    __ghostband?: {
      state(): GbState;
      chord(midis: number[]): void;
      releaseAll(): void;
      seek(t: number): void;
      skip(): void;
      simulateDisconnect(): void;
    };
  }
}

export type GbState = {
  status: string;
  mode: string;
  position: number;
  load: string;
  cpIndex: number;
  expected: { label: string; time: number } | null;
  liveMatch: string;
  outcomes: (string | null)[];
  held: number[];
  contextState: string | null;
  loop: { start: number; end: number } | null;
};

export const NOTES: Record<string, number[]> = {
  Am: [57, 60, 64],
  F: [53, 57, 60],
  Dm: [50, 53, 57],
  E: [52, 56, 59],
  C: [48, 52, 55],
  G: [55, 59, 62],
};

/** Collect console errors and page errors; an error there is a failing check. */
export function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

export async function gb(page: Page): Promise<GbState> {
  return page.evaluate(() => window.__ghostband!.state());
}

export async function openDemo(page: Page) {
  await page.goto('/#/demo');
  await expect(page.getByTestId('studio')).toBeVisible();
  await expect.poll(async () => (await page.evaluate(() => window.__ghostband?.state().load)) ?? 'none', { timeout: 30_000 }).toBe('ready');
}

export async function playChord(page: Page, label: string) {
  const notes = NOTES[label];
  if (!notes) throw new Error(`no voicing for ${label}`);
  await page.evaluate((ns) => window.__ghostband!.chord(ns), notes);
}

export async function releaseAll(page: Page) {
  await page.evaluate(() => window.__ghostband!.releaseAll());
}
