// Computer-keyboard note input (fallback when there is no MIDI keyboard).
//
// Uses KeyboardEvent.code, which names the PHYSICAL key position (QWERTY names: KeyA, KeyW, ...),
// so the piano layout stays on the home row on AZERTY, QWERTZ, Dvorak etc.
//
//   W E   T Y U   O P          black keys   (C# D#  F# G# A#  C# D#)
//  A S D F G H J K L ; '       white keys   (C D E F G A B C D E F)
//  Z = octave down, X = octave up. Default: A = C4 (MIDI 60). Octave 2..5, so C2..C6 are reachable.
//
// Key repeat is ignored, keys typed into inputs/textareas/selects/contenteditable are ignored,
// shortcuts with Ctrl/Meta/Alt are left alone, and window blur releases every held note.

import type { NoteListener } from '../midi/types';

/** Semitones above the C played by KeyA. */
export const KEY_LAYOUT: Readonly<Record<string, number>> = {
  KeyA: 0,
  KeyW: 1,
  KeyS: 2,
  KeyE: 3,
  KeyD: 4,
  KeyF: 5,
  KeyT: 6,
  KeyG: 7,
  KeyY: 8,
  KeyH: 9,
  KeyU: 10,
  KeyJ: 11,
  KeyK: 12,
  KeyO: 13,
  KeyL: 14,
  KeyP: 15,
  Semicolon: 16,
  Quote: 17,
};

export const OCTAVE_DOWN_CODE = 'KeyZ';
export const OCTAVE_UP_CODE = 'KeyX';
export const MIN_OCTAVE = 2;
export const MAX_OCTAVE = 5;
export const DEFAULT_OCTAVE = 4;
export const KEYBOARD_VELOCITY = 90;

export function clampOctave(octave: number): number {
  if (!Number.isFinite(octave)) return DEFAULT_OCTAVE;
  return Math.min(MAX_OCTAVE, Math.max(MIN_OCTAVE, Math.round(octave)));
}

/** Pure mapping: physical key code + octave -> MIDI note, or null for unmapped keys. */
export function keyToMidi(code: string, octave: number): number | null {
  const semis = KEY_LAYOUT[code];
  if (semis === undefined) return null;
  return 12 * (clampOctave(octave) + 1) + semis;
}

// ---------------------------------------------------------------- DOM adapter

export interface KeyboardEventLike {
  code: string;
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  timeStamp?: number;
  target?: unknown;
  preventDefault?(): void;
}

export interface EventTargetLike {
  addEventListener(type: string, listener: (e: Event) => void): void;
  removeEventListener(type: string, listener: (e: Event) => void): void;
}

export interface KeyboardInputOptions {
  octave?: number;
  velocity?: number;
  /** Fallback clock in seconds (performance.now() domain) when an event has no timeStamp. */
  now?: () => number;
  onOctaveChange?: (octave: number) => void;
}

export interface KeyboardInput {
  dispose(): void;
  getOctave(): number;
  setOctave(octave: number): void;
}

/** True when the event target is a text field or other editable element (typing must not play notes). */
export function isEditableTarget(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  if (t.isContentEditable === true) return true;
  const tag = typeof t.tagName === 'string' ? t.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function createKeyboardInput(target: EventTargetLike, emit: NoteListener, opts: KeyboardInputOptions = {}): KeyboardInput {
  const now = opts.now ?? (() => performance.now() / 1000);
  const velocity = opts.velocity ?? KEYBOARD_VELOCITY;
  let octave = clampOctave(opts.octave ?? DEFAULT_OCTAVE);
  /** code -> MIDI note it started, so keyup releases the right note after an octave change. */
  const held = new Map<string, number>();
  let disposed = false;

  const timeOf = (e: KeyboardEventLike) => (typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp / 1000 : now());

  const setOctave = (o: number) => {
    const next = clampOctave(o);
    if (next === octave) return;
    octave = next;
    opts.onOctaveChange?.(octave);
  };

  // DOM boundary: keydown/keyup deliver KeyboardEvents; only the fields in KeyboardEventLike are read.
  const onKeyDown = (ev: Event) => {
    const e = ev as unknown as KeyboardEventLike;
    if (disposed || e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
    const isNote = e.code in KEY_LAYOUT;
    const isOctave = e.code === OCTAVE_DOWN_CODE || e.code === OCTAVE_UP_CODE;
    if (!isNote && !isOctave) return;
    e.preventDefault?.();
    if (e.repeat) return;
    if (isOctave) {
      setOctave(octave + (e.code === OCTAVE_UP_CODE ? 1 : -1));
      return;
    }
    if (held.has(e.code)) return;
    const midi = keyToMidi(e.code, octave);
    if (midi === null) return;
    held.set(e.code, midi);
    emit({ type: 'noteOn', midi, velocity, source: 'keyboard', at: timeOf(e) });
  };

  const onKeyUp = (ev: Event) => {
    const e = ev as unknown as KeyboardEventLike;
    if (disposed) return;
    // macOS fires no keyup for other keys while Cmd is held, so releasing Cmd releases everything.
    if (e.code === 'MetaLeft' || e.code === 'MetaRight') {
      releaseHeld('manual');
      return;
    }
    const midi = held.get(e.code);
    if (midi === undefined) return; // released even if focus moved into a text field meanwhile
    held.delete(e.code);
    emit({ type: 'noteOff', midi, source: 'keyboard', at: timeOf(e) });
  };

  const releaseHeld = (reason: 'blur' | 'manual') => {
    if (held.size === 0) return;
    held.clear();
    emit({ type: 'releaseAll', source: 'keyboard', at: now(), reason });
  };

  const onBlur = () => releaseHeld('blur');

  target.addEventListener('keydown', onKeyDown);
  target.addEventListener('keyup', onKeyUp);
  target.addEventListener('blur', onBlur);

  return {
    getOctave: () => octave,
    setOctave,
    dispose() {
      if (disposed) return;
      releaseHeld('manual');
      disposed = true;
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('blur', onBlur);
    },
  };
}
