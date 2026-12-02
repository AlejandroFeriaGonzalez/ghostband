// Pure helpers for the piano (no Tone.js import, so they are unit-testable in node).

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

/** 60 -> "C4", 61 -> "C#4" (scientific pitch notation, as Tone.js parses it). */
export function midiToNoteName(midi: number): string {
  const m = Math.round(midi);
  const pc = ((m % 12) + 12) % 12;
  return `${NAMES[pc] ?? 'C'}${Math.floor(m / 12) - 1}`;
}

/**
 * MIDI velocity 0..127 -> linear amplitude 0..1 (Tone velocity). Squared curve with a small floor,
 * so soft playing is quieter (about -20 dB at velocity 1) but never inaudible. 0 -> 0.
 */
export function velocityToGain(velocity: number): number {
  if (!Number.isFinite(velocity) || velocity <= 0) return 0;
  const v = Math.min(127, velocity) / 127;
  return 0.08 + 0.92 * v * v;
}

/** Perceptual volume 0..1 -> gain (same curve as the band mixer). */
export function volumeToGain(volume: number): number {
  const v = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0;
  return v * v;
}

/**
 * The self-hosted Salamander subset (frontend/public/samples/salamander/): one sample every minor
 * third from A1 to C7. File names use "s" for sharp (Ds2.mp3 = D#2), as in the Tone.js conversion.
 */
export const SALAMANDER_FILES = [
  'A1', 'C2', 'Ds2', 'Fs2', 'A2', 'C3', 'Ds3', 'Fs3', 'A3', 'C4', 'Ds4',
  'Fs4', 'A4', 'C5', 'Ds5', 'Fs5', 'A5', 'C6', 'Ds6', 'Fs6', 'A6', 'C7',
] as const;

/** Tone.Sampler `urls` map: { "A1": "A1.mp3", "D#2": "Ds2.mp3", ... }. */
export function salamanderUrls(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of SALAMANDER_FILES) out[f.replace('s', '#')] = `${f}.mp3`;
  return out;
}

/** Base URL of the samples, relative to the app's deploy base (works under a GitHub Pages sub-path). */
export function samplesBaseUrl(appBase: string): string {
  const base = appBase.endsWith('/') ? appBase : `${appBase}/`;
  return `${base}samples/salamander/`;
}
