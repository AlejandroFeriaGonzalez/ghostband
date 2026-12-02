// Pure checkpoint builder: which chord changes the band may wait at.
import type { ChordTarget } from './matcher';

export interface ChordSegmentLike {
  start: number;
  end: number;
  label: string;
  root: number | null;
  quality: 'maj' | 'min' | null;
  confidence: number;
}

export interface Checkpoint {
  /** Index into the session's chord list. */
  chordIndex: number;
  label: string;
  /** Exact chord change (seconds, song time). The band resumes from here. */
  time: number;
  /** One beat before the change: matches from here on count, and the band never stops. */
  windowStart: number;
  /** End of the judging window (Learn mode finalises the outcome here). */
  judgeEnd: number;
  target: ChordTarget;
}

export interface CheckpointOptions {
  minConfidence: number;
  /** Fallback beat length when beats are missing (seconds). */
  fallbackBeatSec: number;
}

export const DEFAULT_CHECKPOINT_OPTIONS: CheckpointOptions = { minConfidence: 0.5, fallbackBeatSec: 0.6 };

const GAP_EPS = 0.05;

export function isSupported(seg: ChordSegmentLike, minConfidence: number): boolean {
  return seg.label !== 'N' && seg.root !== null && seg.quality !== null && seg.confidence >= minConfidence;
}

/** Beat length near `t`, from the beat grid when available. */
export function beatLengthAt(beats: readonly number[], t: number, fallback: number): number {
  if (beats.length < 2) return fallback;
  let i = 0;
  while (i < beats.length - 2 && beats[i + 1]! <= t) i++;
  const len = beats[i + 1]! - beats[i]!;
  return len > 0.15 && len < 3 ? len : fallback;
}

export function toTarget(root: number, quality: 'maj' | 'min'): ChordTarget {
  return { root, third: (root + (quality === 'maj' ? 4 : 3)) % 12, fifth: (root + 7) % 12 };
}

/**
 * A checkpoint is the start of a chord segment whose label is a supported triad, whose confidence
 * clears the threshold, and which differs from the chord before it or follows an unsupported gap.
 * Uncertain segments are never checkpoints.
 */
export function buildCheckpoints(
  chords: readonly ChordSegmentLike[],
  beats: readonly number[],
  opts: CheckpointOptions = DEFAULT_CHECKPOINT_OPTIONS,
): Checkpoint[] {
  const out: Checkpoint[] = [];
  for (let i = 0; i < chords.length; i++) {
    const seg = chords[i]!;
    if (!isSupported(seg, opts.minConfidence)) continue;
    const prev = i > 0 ? chords[i - 1]! : null;
    const followsGap = prev === null || !isSupported(prev, opts.minConfidence) || seg.start - prev.end > GAP_EPS;
    const differs = prev === null || prev.label !== seg.label;
    if (!differs && !followsGap) continue;
    const beat = beatLengthAt(beats, seg.start, opts.fallbackBeatSec);
    const prevCp = out[out.length - 1];
    const windowStart = Math.max(seg.start - beat, prevCp ? prevCp.time + 0.05 : -Infinity);
    out.push({
      chordIndex: i,
      label: seg.label,
      time: seg.start,
      windowStart,
      judgeEnd: seg.end,
      target: toTarget(seg.root!, seg.quality!),
    });
  }
  // Learn mode: judging stops when the next checkpoint's window opens.
  for (let k = 0; k < out.length - 1; k++) {
    out[k] = { ...out[k]!, judgeEnd: Math.min(out[k]!.judgeEnd, out[k + 1]!.windowStart) };
  }
  // A merged run of the same chord extends the judging window until the next checkpoint.
  for (let k = 0; k < out.length; k++) {
    const cp = out[k]!;
    let end = cp.judgeEnd;
    for (let j = cp.chordIndex + 1; j < chords.length; j++) {
      const c = chords[j]!;
      if (k + 1 < out.length && j >= out[k + 1]!.chordIndex) break;
      if (c.label !== cp.label || !isSupported(c, opts.minConfidence)) break;
      end = c.end;
    }
    const limit = k + 1 < out.length ? out[k + 1]!.windowStart : Infinity;
    out[k] = { ...cp, judgeEnd: Math.min(end, limit) };
  }
  return out;
}
