// Small pure music helpers shared by the engine and UI.

export const PITCH_CLASS_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

export type ChordQuality = 'maj' | 'min';

export function pitchClass(midi: number): number {
  return ((midi % 12) + 12) % 12;
}

export function noteName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  return `${PITCH_CLASS_NAMES[pitchClass(midi)]}${octave}`;
}

/** Pitch classes of a major or minor triad: root, third, fifth. */
export function triadPitchClasses(root: number, quality: ChordQuality): [number, number, number] {
  const r = pitchClass(root);
  const third = quality === 'maj' ? 4 : 3;
  return [r, pitchClass(r + third), pitchClass(r + 7)];
}

export function chordLabel(root: number, quality: ChordQuality): string {
  return `${PITCH_CLASS_NAMES[pitchClass(root)]}${quality === 'min' ? 'm' : ''}`;
}

/**
 * Closest voicing of the chord's pitch classes in root position around a centre note,
 * used to highlight target keys on the piano.
 */
export function voiceTriad(root: number, quality: ChordQuality, around = 60): number[] {
  const r = pitchClass(root);
  // Root in the octave starting at C4-ish so the triad sits in the middle of the keyboard.
  let base = around - pitchClass(around) + r;
  if (base > around + 5) base -= 12;
  const [, t, f] = triadPitchClasses(r, quality);
  const third = base + ((t - r + 12) % 12);
  const fifth = base + ((f - r + 12) % 12);
  return [base, third, fifth];
}
