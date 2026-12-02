// Contract for note input. Every source (Web MIDI, computer keyboard, on-screen keys, test
// injection via window.__ghostband) produces the same events, so the conductor cannot tell them apart.

export type NoteSourceKind = 'midi' | 'keyboard' | 'screen' | 'test';

export type NoteEvent =
  | { type: 'noteOn'; midi: number; velocity: number; source: NoteSourceKind; at: number }
  | { type: 'noteOff'; midi: number; source: NoteSourceKind; at: number }
  /** Release every held note (device disconnected, window blur). */
  | { type: 'releaseAll'; source: NoteSourceKind; at: number; reason: 'disconnect' | 'blur' | 'manual' };

export type NoteListener = (e: NoteEvent) => void;

export interface MidiDevice {
  id: string;
  name: string;
  manufacturer: string;
  state: 'connected' | 'disconnected';
}

export type MidiStatus =
  | { kind: 'unsupported' }
  | { kind: 'idle' }
  | { kind: 'requesting' }
  | { kind: 'denied'; message: string }
  | {
      kind: 'ready';
      devices: MidiDevice[];
      connectedId: string | null;
      /** 'all' after connect(null), 'one' after connect(id), 'none' before connect or after disconnect(). */
      listening?: 'none' | 'all' | 'one';
    };

export interface MidiService {
  /** Requests Web MIDI access. Never throws; the result is reflected in getStatus(). */
  initialize(): Promise<MidiStatus>;
  getDevices(): MidiDevice[];
  /** Listen to one input (or all inputs when id is null). */
  connect(id: string | null): void;
  disconnect(): void;
  /** Note events from the connected device(s). Returns an unsubscribe function. */
  subscribe(listener: NoteListener): () => void;
  /** Status changes (permission, hot-plug, connection). Returns an unsubscribe function. */
  onStatus(listener: (s: MidiStatus) => void): () => void;
  getStatus(): MidiStatus;
  dispose(): void;
}
