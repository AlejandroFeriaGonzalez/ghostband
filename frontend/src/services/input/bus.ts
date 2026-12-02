// NoteBus: one stream of NoteEvents from every input source (MIDI, computer keyboard, on-screen
// keys, test injection). It tracks which notes each source holds, so that:
// - a releaseAll from a source is expanded into one noteOff per held note (sent first, with the
//   same `at`), followed by the releaseAll itself. The instrument only needs noteOn/noteOff.
// - a noteOff for a note the source is not holding (e.g. after a releaseAll) is dropped, so
//   downstream never sees unmatched note-offs.
// Notes are tracked per source: the same pitch held on two sources is two holds.

import type { NoteEvent, NoteListener, NoteSourceKind } from '../midi/types';

export type ReleaseReason = Extract<NoteEvent, { type: 'releaseAll' }>['reason'];

export interface NoteBus {
  subscribe(listener: NoteListener): () => void;
  emit(event: NoteEvent): void;
  /** Held MIDI notes for one source, or the union over all sources. Sorted ascending. */
  held(source?: NoteSourceKind): number[];
  /** Release every note held by `source` (or by every source with 'all'). */
  releaseAll(source: NoteSourceKind | 'all', reason: ReleaseReason, at: number): void;
}

export function createNoteBus(): NoteBus {
  const listeners = new Set<NoteListener>();
  const holds = new Map<NoteSourceKind, Set<number>>();

  const heldSet = (s: NoteSourceKind) => {
    let set = holds.get(s);
    if (!set) {
      set = new Set();
      holds.set(s, set);
    }
    return set;
  };

  const forward = (e: NoteEvent) => {
    for (const l of [...listeners]) {
      try {
        l(e);
      } catch (err) {
        // One failing listener must not stop the instrument or the matcher from hearing the note.
        console.error('[note-bus] listener failed', err);
      }
    }
  };

  const emit = (e: NoteEvent) => {
    const set = heldSet(e.source);
    switch (e.type) {
      case 'noteOn':
        set.add(e.midi);
        forward(e);
        return;
      case 'noteOff':
        if (!set.delete(e.midi)) return;
        forward(e);
        return;
      case 'releaseAll': {
        const notes = [...set].sort((a, b) => a - b);
        set.clear();
        for (const midi of notes) forward({ type: 'noteOff', midi, source: e.source, at: e.at });
        forward(e);
        return;
      }
    }
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit,
    held(source) {
      const out = new Set<number>();
      for (const [s, set] of holds) if (source === undefined || s === source) for (const m of set) out.add(m);
      return [...out].sort((a, b) => a - b);
    },
    releaseAll(source, reason, at) {
      const sources = source === 'all' ? [...holds.keys()] : [source];
      for (const s of sources) {
        if (source === 'all' && (holds.get(s)?.size ?? 0) === 0) continue;
        emit({ type: 'releaseAll', source: s, at, reason });
      }
    },
  };
}

export interface BlurTargetLike {
  addEventListener(type: 'blur', listener: () => void): void;
  removeEventListener(type: 'blur', listener: () => void): void;
}

/**
 * Releases every source's held notes when the window loses focus (real-time rule 8: nothing
 * sticks). Returns a function that removes the listener.
 */
export function attachBlurRelease(
  target: BlurTargetLike,
  bus: NoteBus,
  now: () => number = () => performance.now() / 1000,
): () => void {
  const onBlur = () => bus.releaseAll('all', 'blur', now());
  target.addEventListener('blur', onBlur);
  return () => target.removeEventListener('blur', onBlur);
}
