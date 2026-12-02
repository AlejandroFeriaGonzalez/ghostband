// Web MIDI adapter (brief section 7, real-time rule 8). A thin layer over the MidiService contract:
// - unsupported browsers -> status 'unsupported'; permission denial -> status 'denied' with a message
// - hot-plugging via access.onstatechange: device list refreshes, listened inputs re-attach on
//   reconnect, and losing a listened device emits releaseAll { reason: 'disconnect' }
// - note-on with velocity 0 is note-off; every channel is accepted; other messages are ignored
//   (no sustain pedal: CC64 would belong in the instrument path, not the matcher)
// - `at` is event.timeStamp / 1000, i.e. seconds in the performance.now() domain

import type { MidiDevice, MidiService, MidiStatus, NoteEvent, NoteListener } from './types';

// ---------------------------------------------------------------- pure parsing

export type ParsedMidi =
  | { type: 'noteOn'; midi: number; velocity: number; channel: number }
  | { type: 'noteOff'; midi: number; channel: number };

/** Parses one complete MIDI message (Web MIDI never uses running status). Non-note messages -> null. */
export function parseMidiMessage(data: Uint8Array | null | undefined): ParsedMidi | null {
  if (!data || data.length < 3) return null;
  const status = data[0] ?? 0;
  const note = data[1] ?? 0xff;
  const vel = data[2] ?? 0xff;
  if (note > 0x7f || vel > 0x7f) return null; // data bytes must have the top bit clear
  const kind = status & 0xf0;
  const channel = status & 0x0f;
  if (kind === 0x90) return vel === 0 ? { type: 'noteOff', midi: note, channel } : { type: 'noteOn', midi: note, velocity: vel, channel };
  if (kind === 0x80) return { type: 'noteOff', midi: note, channel };
  return null;
}

// ---------------------------------------------------------------- minimal Web MIDI shapes (injectable)

export interface MidiMessageEventLike {
  data: Uint8Array | null;
  timeStamp?: number;
}

export interface MidiInputLike {
  id: string;
  name?: string | null;
  manufacturer?: string | null;
  state: string;
  onmidimessage: ((e: MidiMessageEventLike) => void) | null;
}

export interface MidiAccessLike {
  inputs: { forEach(cb: (input: MidiInputLike) => void): void };
  onstatechange: ((e: unknown) => void) | null;
}

export interface NavigatorLike {
  requestMIDIAccess?(options?: { sysex?: boolean }): Promise<MidiAccessLike>;
}

export interface WebMidiOptions {
  /** Fallback clock in seconds (performance.now() domain) when an event has no timeStamp. */
  now?: () => number;
}

function deniedMessage(err: unknown): string {
  const name = err instanceof Error || (typeof err === 'object' && err !== null && 'name' in err) ? String((err as { name: unknown }).name) : '';
  if (name === 'SecurityError' || name === 'NotAllowedError') {
    return 'MIDI access was blocked. Allow MIDI for this site in the browser settings, then try again.';
  }
  const msg = err instanceof Error ? err.message : String(err);
  return `MIDI is not available: ${msg}`;
}

type Listening = 'none' | 'all' | 'one';

export function createWebMidiService(
  // The DOM's Navigator/MIDIAccess types are structurally richer than these shapes; the cast is
  // the trust boundary between the browser API and the injectable adapter.
  navigatorLike: NavigatorLike | undefined = globalThis.navigator as unknown as NavigatorLike | undefined,
  opts: WebMidiOptions = {},
): MidiService {
  const now = opts.now ?? (() => performance.now() / 1000);
  const supported = typeof navigatorLike?.requestMIDIAccess === 'function';

  let status: MidiStatus = supported ? { kind: 'idle' } : { kind: 'unsupported' };
  let access: MidiAccessLike | null = null;
  let pending: Promise<MidiStatus> | null = null;
  let listening: Listening = 'none';
  let targetId: string | null = null;
  let disposed = false;
  /** Inputs whose onmidimessage handler we installed. */
  const attached = new Map<string, MidiInputLike>();
  /** Notes currently held on any listened input. */
  const held = new Set<number>();
  const noteListeners = new Set<NoteListener>();
  const statusListeners = new Set<(s: MidiStatus) => void>();

  const listInputs = (): MidiInputLike[] => {
    const out: MidiInputLike[] = [];
    access?.inputs.forEach((i) => out.push(i));
    return out;
  };

  const devices = (): MidiDevice[] =>
    listInputs().map((i) => ({
      id: i.id,
      name: i.name || 'MIDI input',
      manufacturer: i.manufacturer ?? '',
      state: i.state === 'connected' ? 'connected' : 'disconnected',
    }));

  const readyStatus = (): MidiStatus => ({
    kind: 'ready',
    devices: devices(),
    connectedId: listening === 'one' ? targetId : null,
    listening,
  });

  const setStatus = (s: MidiStatus) => {
    status = s;
    for (const l of [...statusListeners]) {
      try {
        l(s);
      } catch (err) {
        console.error('[midi] status listener failed', err);
      }
    }
  };

  const emit = (e: NoteEvent) => {
    for (const l of [...noteListeners]) {
      try {
        l(e);
      } catch (err) {
        console.error('[midi] note listener failed', err);
      }
    }
  };

  const releaseAll = (reason: 'disconnect' | 'manual', force: boolean) => {
    if (!force && held.size === 0) return;
    held.clear();
    emit({ type: 'releaseAll', source: 'midi', at: now(), reason });
  };

  const onMessage = (e: MidiMessageEventLike) => {
    if (disposed) return;
    const msg = parseMidiMessage(e.data);
    if (!msg) return;
    const at = typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp / 1000 : now();
    if (msg.type === 'noteOn') {
      held.add(msg.midi);
      emit({ type: 'noteOn', midi: msg.midi, velocity: msg.velocity, source: 'midi', at });
    } else {
      held.delete(msg.midi);
      emit({ type: 'noteOff', midi: msg.midi, source: 'midi', at });
    }
  };

  const wanted = (i: MidiInputLike) =>
    i.state === 'connected' && (listening === 'all' || (listening === 'one' && i.id === targetId));

  const detach = (i: MidiInputLike) => {
    if (i.onmidimessage === onMessage) i.onmidimessage = null;
  };

  const detachAll = () => {
    for (const i of attached.values()) detach(i);
    attached.clear();
  };

  /** Re-attach handlers to match `listening`. Returns true if a listened input went away. */
  const sync = (): boolean => {
    const current = new Map(listInputs().map((i) => [i.id, i] as const));
    let lost = false;
    for (const [id, inp] of [...attached]) {
      const cur = current.get(id);
      if (cur === inp && wanted(cur)) continue;
      detach(inp);
      attached.delete(id);
      if (!cur || cur.state !== 'connected') lost = true;
    }
    for (const inp of current.values()) {
      if (wanted(inp) && !attached.has(inp.id)) {
        inp.onmidimessage = onMessage;
        attached.set(inp.id, inp);
      }
    }
    return lost;
  };

  const onStateChange = () => {
    if (disposed || !access) return;
    if (sync()) releaseAll('disconnect', true);
    setStatus(readyStatus());
  };

  return {
    initialize(): Promise<MidiStatus> {
      if (disposed || status.kind === 'unsupported' || access) return Promise.resolve(status);
      if (pending) return pending;
      setStatus({ kind: 'requesting' });
      pending = (async () => {
        try {
          const a = await navigatorLike!.requestMIDIAccess!({ sysex: false });
          if (disposed) return status;
          access = a;
          a.onstatechange = onStateChange;
          sync();
          setStatus(readyStatus());
        } catch (err) {
          if (!disposed) setStatus({ kind: 'denied', message: deniedMessage(err) });
        } finally {
          pending = null;
        }
        return status;
      })();
      return pending;
    },

    getDevices: () => (access ? devices() : []),

    connect(id: string | null) {
      if (disposed) return;
      detachAll();
      releaseAll('manual', false);
      listening = id === null ? 'all' : 'one';
      targetId = id;
      if (access) {
        sync();
        setStatus(readyStatus());
      }
    },

    disconnect() {
      if (disposed) return;
      detachAll();
      releaseAll('manual', false);
      listening = 'none';
      targetId = null;
      if (access) setStatus(readyStatus());
    },

    subscribe(listener: NoteListener) {
      noteListeners.add(listener);
      return () => noteListeners.delete(listener);
    },

    onStatus(listener: (s: MidiStatus) => void) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },

    getStatus: () => status,

    dispose() {
      if (disposed) return;
      detachAll();
      releaseAll('manual', false);
      if (access && access.onstatechange === onStateChange) access.onstatechange = null;
      disposed = true;
      noteListeners.clear();
      statusListeners.clear();
    },
  };
}
