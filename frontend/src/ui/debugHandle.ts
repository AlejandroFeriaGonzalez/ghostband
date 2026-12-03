// window.__ghostband: a small test/dev handle for injecting notes and reading engine state.
// Only installed in dev and test builds (never in the production/hosted build).
import type { Conductor } from '../engine/conductor';
import type { Mode } from '../engine/adaptive/reducer';

export interface GhostbandHandle {
  state(): {
    status: string;
    mode: Mode;
    position: number;
    load: string;
    cpIndex: number;
    expected: { label: string; time: number } | null;
    liveMatch: string;
    outcomes: (string | null)[];
    held: number[];
    contextState: string | null;
    loop: { start: number; end: number } | null;
  };
  noteOn(midi: number, velocity?: number): void;
  noteOff(midi: number): void;
  /** Press several notes at once (source 'test'). */
  chord(midis: number[]): void;
  releaseAll(): void;
  play(): void;
  pause(): void;
  seek(t: number): void;
  skip(): void;
  setMode(m: Mode): void;
  /** Simulate a MIDI device disconnect (releases notes with reason 'disconnect'). */
  simulateDisconnect(): void;
  checkpoints(): { label: string; time: number; windowStart: number }[];
}

declare global {
  interface Window {
    __ghostband?: GhostbandHandle;
  }
}

export function installDebugHandle(c: Conductor): () => void {
  if (import.meta.env.PROD && import.meta.env.MODE === 'production') return () => {};
  const handle: GhostbandHandle = {
    state() {
      const s = c.rawState;
      const cp = s.checkpoints[s.cpIndex];
      const snap = c.getSnapshot();
      return {
        status: s.status,
        mode: s.mode,
        position: c.getPosition(),
        load: snap.load.kind,
        cpIndex: s.cpIndex,
        expected: cp ? { label: cp.label, time: cp.time } : null,
        liveMatch: s.liveMatch,
        outcomes: [...s.outcomes],
        held: [...snap.held],
        loop: s.loop,
        contextState: (c as unknown as { engine?: { context: AudioContext } }).engine?.context.state ?? null,
      };
    },
    noteOn: (m, v = 100) => c.noteOn(m, v, 'test'),
    noteOff: (m) => c.noteOff(m, 'test'),
    chord: (ms) => ms.forEach((m) => c.noteOn(m, 100, 'test')),
    releaseAll: () => c.releaseAll('test'),
    play: () => c.play(),
    pause: () => c.pause(),
    seek: (t) => c.seek(t),
    skip: () => c.skip(),
    setMode: (m) => c.setMode(m),
    simulateDisconnect: () => c.bus.emit({ type: 'releaseAll', source: 'midi', at: performance.now() / 1000, reason: 'disconnect' }),
    checkpoints: () => c.rawState.checkpoints.map((cp) => ({ label: cp.label, time: cp.time, windowStart: cp.windowStart })),
  };
  window.__ghostband = handle;
  return () => {
    if (window.__ghostband === handle) delete window.__ghostband;
  };
}
