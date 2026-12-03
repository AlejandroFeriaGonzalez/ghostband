import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Conductor, ConductorSnapshot } from '../../engine/conductor';
import type { ChordSegment } from '../../manifest/types';

export function useSnapshot(c: Conductor): ConductorSnapshot {
  return useSyncExternalStore(c.subscribe, c.getSnapshot);
}

/** Calls `draw(position)` every animation frame. The position comes from the audio clock. */
export function useAnimationFrame(c: Conductor, draw: (position: number) => void) {
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      draw(c.getPosition());
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [c, draw]);
}

export function chordIndexAt(chords: readonly ChordSegment[], t: number): number {
  let lo = 0;
  let hi = chords.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (chords[mid]!.start <= t + 1e-6) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Index of the chord segment under the playhead; re-renders only when it changes. */
export function useCurrentChordIndex(c: Conductor): number {
  const [idx, setIdx] = useState(() => chordIndexAt(c.manifest.chords, c.getPosition()));
  useEffect(() => {
    let raf = 0;
    let last = idx;
    const loop = () => {
      const i = chordIndexAt(c.manifest.chords, c.getPosition());
      if (i !== last) {
        last = i;
        setIdx(i);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idx only seeds the loop
  }, [c]);
  return idx;
}

export const STEM_COLORS: Record<string, string> = {
  drums: 'var(--stem-drums)',
  bass: 'var(--stem-bass)',
  keys: 'var(--stem-keys)',
  piano: 'var(--stem-piano)',
  other: 'var(--stem-other)',
  lead: 'var(--stem-lead)',
  vocals: 'var(--stem-lead)', // the demo's lead and Demucs' vocals never appear together; both carry the melody
  guitar: 'var(--stem-guitar)',
};

export function cssVar(name: string): string {
  const m = /^var\((--[^)]+)\)$/.exec(name);
  if (!m) return name;
  return getComputedStyle(document.documentElement).getPropertyValue(m[1]!).trim() || '#888';
}
