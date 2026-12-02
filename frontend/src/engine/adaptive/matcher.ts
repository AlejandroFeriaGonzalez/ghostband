// Pure chord matcher. Works in pitch classes, so octave and inversion never matter.

export type MatchResult = 'none' | 'incomplete' | 'correct' | 'incorrect';

export interface ChordTarget {
  root: number; // pitch class 0..11
  third: number; // pitch class
  fifth: number; // pitch class
}

export interface EvidenceNote {
  midi: number;
  /** Wall-clock seconds when the key was struck. */
  struckAt: number;
}

export interface MatchOptions {
  /** Wall-clock seconds when this checkpoint's window opened. Notes struck before it are stale. */
  windowOpenedAt: number;
  /** Accept root + third (fifth optional). */
  relaxed: boolean;
}

const pc = (midi: number) => ((midi % 12) + 12) % 12;

/**
 * Evidence = notes currently held plus notes struck within `evidenceSec` before `now`,
 * so a slightly rolled chord counts. Each midi note appears once (latest strike wins).
 */
export function collectEvidence(
  held: Readonly<Record<number, number>>,
  recent: readonly EvidenceNote[],
  now: number,
  evidenceSec: number,
): EvidenceNote[] {
  const byNote = new Map<number, number>();
  for (const [k, at] of Object.entries(held)) byNote.set(Number(k), at);
  for (const n of recent) {
    if (now - n.struckAt <= evidenceSec + 1e-9 && n.struckAt <= now + 1e-9) {
      const prev = byNote.get(n.midi);
      if (prev === undefined || n.struckAt > prev) byNote.set(n.midi, n.struckAt);
    }
  }
  return [...byNote.entries()].map(([midi, struckAt]) => ({ midi, struckAt }));
}

export function matchChord(target: ChordTarget, evidence: readonly EvidenceNote[], opts: MatchOptions): MatchResult {
  if (evidence.length === 0) return 'none';
  // Leftover notes from the previous chord must not walk the player through the song:
  // with nothing struck since the window opened there is nothing to judge.
  const fresh = evidence.some((n) => n.struckAt >= opts.windowOpenedAt);
  if (!fresh) return 'none';

  const allowed = new Set([target.root, target.third, target.fifth]);
  const played = new Set(evidence.map((n) => pc(n.midi)));
  for (const p of played) if (!allowed.has(p)) return 'incorrect';

  const required = opts.relaxed ? [target.root, target.third] : [target.root, target.third, target.fifth];
  return required.every((p) => played.has(p)) ? 'correct' : 'incomplete';
}
