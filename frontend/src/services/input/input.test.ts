import { describe, expect, it } from 'vitest';
import {
  createKeyboardInput,
  keyToMidi,
  isEditableTarget,
  KEY_LAYOUT,
  MAX_OCTAVE,
  MIN_OCTAVE,
  type EventTargetLike,
  type KeyboardEventLike,
} from './keyboard';
import { attachBlurRelease, createNoteBus, type BlurTargetLike } from './bus';
import type { NoteEvent } from '../midi/types';

// Type-level check (tsc): a real Window is an acceptable target for both helpers.
export function windowIsATarget(w: Window): [EventTargetLike, BlurTargetLike] {
  return [w, w];
}

class FakeWindow {
  handlers = new Map<string, Set<(e: unknown) => void>>();
  addEventListener(type: string, l: (e: Event) => void) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)!.add(l as (e: unknown) => void);
  }
  removeEventListener(type: string, l: (e: Event) => void) {
    this.handlers.get(type)?.delete(l as (e: unknown) => void);
  }
  fire(type: string, e: unknown = {}) {
    for (const l of this.handlers.get(type) ?? []) l(e as Event);
  }
  count() {
    let n = 0;
    for (const s of this.handlers.values()) n += s.size;
    return n;
  }
}

const key = (code: string, extra: Partial<KeyboardEventLike> = {}): KeyboardEventLike => ({ code, timeStamp: 2000, ...extra });

describe('keyToMidi', () => {
  it('maps the home row from C of the chosen octave', () => {
    expect(keyToMidi('KeyA', 4)).toBe(60);
    expect(keyToMidi('KeyW', 4)).toBe(61);
    expect(keyToMidi('KeyJ', 4)).toBe(71);
    expect(keyToMidi('KeyK', 4)).toBe(72);
    expect(keyToMidi('Quote', 4)).toBe(77);
    expect(keyToMidi('KeyQ', 4)).toBeNull();
    expect(keyToMidi('KeyZ', 4)).toBeNull();
  });

  it('covers C2..C6 within the octave range and clamps out-of-range octaves', () => {
    expect(keyToMidi('KeyA', MIN_OCTAVE)).toBe(36);
    expect(keyToMidi('KeyK', MAX_OCTAVE)).toBe(84);
    expect(keyToMidi('KeyA', 0)).toBe(36);
    expect(keyToMidi('KeyA', 9)).toBe(12 * (MAX_OCTAVE + 1));
  });

  it('every mapped key gives a distinct note', () => {
    const notes = Object.keys(KEY_LAYOUT).map((c) => keyToMidi(c, 4));
    expect(new Set(notes).size).toBe(notes.length);
  });
});

describe('createKeyboardInput', () => {
  const setup = () => {
    const win = new FakeWindow();
    const events: NoteEvent[] = [];
    const octaves: number[] = [];
    const kb = createKeyboardInput(win, (e) => events.push(e), { now: () => 7, onOctaveChange: (o) => octaves.push(o) });
    return { win, events, kb, octaves };
  };

  it('plays and releases notes with fixed velocity, ignoring key repeat', () => {
    const { win, events } = setup();
    win.fire('keydown', key('KeyA'));
    win.fire('keydown', key('KeyA', { repeat: true }));
    win.fire('keydown', key('KeyA')); // already held (no keyup yet)
    win.fire('keyup', key('KeyA', { timeStamp: 2500 }));
    expect(events).toEqual([
      { type: 'noteOn', midi: 60, velocity: 90, source: 'keyboard', at: 2 },
      { type: 'noteOff', midi: 60, source: 'keyboard', at: 2.5 },
    ]);
  });

  it('ignores typing in form fields and modifier shortcuts', () => {
    const { win, events } = setup();
    win.fire('keydown', key('KeyA', { target: { tagName: 'INPUT' } }));
    win.fire('keydown', key('KeyS', { target: { tagName: 'textarea' } }));
    win.fire('keydown', key('KeyD', { target: { tagName: 'SELECT' } }));
    win.fire('keydown', key('KeyF', { target: { isContentEditable: true } }));
    win.fire('keydown', key('KeyG', { ctrlKey: true }));
    expect(events).toHaveLength(0);
    expect(isEditableTarget({ tagName: 'DIV' })).toBe(false);
  });

  it('Z/X shift the octave within range; held notes release at their original pitch', () => {
    const { win, events, kb, octaves } = setup();
    win.fire('keydown', key('KeyA'));
    win.fire('keydown', key('KeyX'));
    win.fire('keyup', key('KeyA'));
    expect(events.at(-1)).toMatchObject({ type: 'noteOff', midi: 60 });
    expect(kb.getOctave()).toBe(5);
    win.fire('keydown', key('KeyX'));
    expect(kb.getOctave()).toBe(MAX_OCTAVE);
    for (let i = 0; i < 6; i++) win.fire('keydown', key('KeyZ'));
    expect(kb.getOctave()).toBe(MIN_OCTAVE);
    expect(octaves).toEqual([5, 4, 3, 2]);
    kb.setOctave(3);
    win.fire('keydown', key('KeyA'));
    expect(events.at(-1)).toMatchObject({ type: 'noteOn', midi: 48 });
  });

  it('releasing Cmd (Meta) releases every held note (macOS swallows those keyups)', () => {
    const { win, events } = setup();
    win.fire('keydown', key('KeyA'));
    win.fire('keyup', key('MetaLeft'));
    expect(events.at(-1)).toMatchObject({ type: 'releaseAll', source: 'keyboard', reason: 'manual' });
  });

  it('window blur releases every held note; dispose removes listeners', () => {
    const { win, events, kb } = setup();
    win.fire('keydown', key('KeyA'));
    win.fire('keydown', key('KeyD'));
    win.fire('blur');
    expect(events.at(-1)).toEqual({ type: 'releaseAll', source: 'keyboard', at: 7, reason: 'blur' });
    win.fire('keyup', key('KeyA')); // already released: nothing more
    expect(events).toHaveLength(3);
    kb.dispose();
    expect(win.count()).toBe(0);
  });
});

describe('NoteBus', () => {
  it('forwards notes and tracks holds per source', () => {
    const bus = createNoteBus();
    const out: NoteEvent[] = [];
    bus.subscribe((e) => out.push(e));
    bus.emit({ type: 'noteOn', midi: 60, velocity: 100, source: 'midi', at: 1 });
    bus.emit({ type: 'noteOn', midi: 64, velocity: 100, source: 'keyboard', at: 1 });
    expect(bus.held()).toEqual([60, 64]);
    expect(bus.held('midi')).toEqual([60]);
    expect(out).toHaveLength(2);
  });

  it('expands releaseAll into noteOffs for that source only, then forwards releaseAll', () => {
    const bus = createNoteBus();
    const out: NoteEvent[] = [];
    bus.subscribe((e) => out.push(e));
    bus.emit({ type: 'noteOn', midi: 67, velocity: 90, source: 'midi', at: 1 });
    bus.emit({ type: 'noteOn', midi: 60, velocity: 90, source: 'midi', at: 1 });
    bus.emit({ type: 'noteOn', midi: 72, velocity: 90, source: 'screen', at: 1 });
    out.length = 0;
    bus.emit({ type: 'releaseAll', source: 'midi', at: 3, reason: 'disconnect' });
    expect(out).toEqual([
      { type: 'noteOff', midi: 60, source: 'midi', at: 3 },
      { type: 'noteOff', midi: 67, source: 'midi', at: 3 },
      { type: 'releaseAll', source: 'midi', at: 3, reason: 'disconnect' },
    ]);
    expect(bus.held()).toEqual([72]);
    // A late noteOff from the released source is dropped.
    bus.emit({ type: 'noteOff', midi: 60, source: 'midi', at: 4 });
    expect(out).toHaveLength(3);
  });

  it('attachBlurRelease releases every source on blur; a throwing listener does not block others', () => {
    const bus = createNoteBus();
    const out: NoteEvent[] = [];
    const errors = console.error;
    console.error = () => {};
    bus.subscribe(() => {
      throw new Error('boom');
    });
    bus.subscribe((e) => out.push(e));
    const win = new FakeWindow();
    const detach = attachBlurRelease(win, bus, () => 9);
    bus.emit({ type: 'noteOn', midi: 60, velocity: 90, source: 'midi', at: 1 });
    bus.emit({ type: 'noteOn', midi: 62, velocity: 90, source: 'screen', at: 1 });
    win.fire('blur');
    console.error = errors;
    expect(out.filter((e) => e.type === 'noteOff').map((e) => e.midi)).toEqual([60, 62]);
    expect(out.filter((e) => e.type === 'releaseAll').map((e) => e.source)).toEqual(['midi', 'screen']);
    expect(bus.held()).toEqual([]);
    detach();
    expect(win.count()).toBe(0);
  });
});
