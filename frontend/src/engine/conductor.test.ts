// Conductor wiring with the real reducer and the real WebAudioEngine on a fake AudioContext; the
// piano is replaced by a recorder. This is a structural check of real-time rule 2 (the player keeps
// sounding while the band waits): it shows which nodes and calls each side gets. It cannot hear the
// output, so it does not prove what comes out of the speakers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionManifest } from '../manifest/types';
import type { Instrument } from './instrument/types';

// ------------------------------------------------------------------ fake Web Audio

class FakeParam {
  value = 1;
  calls: string[] = [];
  targets: number[] = [];
  setValueAtTime(v: number) {
    this.calls.push(`set:${v}`);
  }
  linearRampToValueAtTime(v: number) {
    this.calls.push(`ramp:${v}`);
  }
  cancelScheduledValues() {
    this.calls.push('cancel');
  }
  cancelAndHoldAtTime() {
    this.calls.push('hold');
  }
  setTargetAtTime(v: number) {
    this.calls.push(`target:${v}`);
    this.targets.push(v);
  }
}

class FakeNode {
  connections: unknown[] = [];
  disconnected = false;
  connect(n: unknown) {
    this.connections.push(n);
    return n;
  }
  disconnect() {
    this.disconnected = true;
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam();
}

class FakeSource extends FakeNode {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  started = false;
  stopped = false;
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
}

const SR = 48000;
const DURATION = 8;

class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  currentTime = 0;
  state: 'running' | 'suspended' | 'closed' = 'running';
  sampleRate = SR;
  baseLatency = 0.005;
  destination = new FakeNode();
  gains: FakeGain[] = [];
  sources: FakeSource[] = [];
  constructor() {
    FakeAudioContext.last = this;
  }
  createGain() {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createBufferSource() {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  async resume() {
    this.state = 'running';
  }
  async close() {
    this.state = 'closed';
  }
  async decodeAudioData() {
    return { length: DURATION * SR, sampleRate: SR, numberOfChannels: 2, duration: DURATION };
  }
}

// ------------------------------------------------------------------ recording piano

const piano = vi.hoisted(() => ({ calls: [] as { fn: string; args: unknown[] }[], created: [] as { context: unknown; destination: unknown }[] }));

vi.mock('./instrument/piano', () => {
  const make = (context: unknown, destination?: unknown): Instrument => {
    piano.created.push({ context, destination });
    const rec =
      (fn: string) =>
      (...args: unknown[]) => {
        piano.calls.push({ fn, args });
      };
    return {
      load: async () => {},
      noteOn: rec('noteOn'),
      noteOff: rec('noteOff'),
      releaseAll: rec('releaseAll'),
      setVolume: rec('setVolume'),
      dispose: rec('dispose'),
      voice: 'synth',
      name: 'Recorder',
    };
  };
  return { createPiano: make, createElectricPiano: make, createSynthPiano: make, createSynthBass: make, make };
});
vi.mock('./instrument/drums', async () => {
  const p = (await import('./instrument/piano')) as unknown as { make: () => Instrument };
  return { createDrumKit: p.make };
});

const { Conductor } = await import('./conductor');
const { closeSharedAudioContext } = await import('./instrument/context');

// ------------------------------------------------------------------ fixture

const seg = (start: number, end: number, label: string, root: number, quality: 'maj' | 'min', pitchClasses: number[]) => ({
  start,
  end,
  label,
  root,
  quality,
  pitchClasses,
  confidence: 1,
});

const MANIFEST: SessionManifest = {
  schemaVersion: 1,
  id: 'test',
  title: 'Test',
  source: 'demo',
  durationSec: DURATION,
  sampleRate: SR,
  tempoBpm: 120,
  key: null,
  beats: Array.from({ length: 16 }, (_, i) => i * 0.5),
  chords: [seg(0, 2, 'Am', 9, 'min', [9, 0, 4]), seg(2, 4, 'F', 5, 'maj', [5, 9, 0]), seg(4, 6, 'C', 0, 'maj', [0, 4, 7]), seg(6, 8, 'G', 7, 'maj', [7, 11, 2])],
  stems: [
    { id: 'drums', name: 'Drums', kind: 'drums', url: 'drums.flac', peaks: [] },
    { id: 'keys', name: 'Keys', kind: 'keys', url: 'keys.flac', peaks: [] },
  ],
  peaksPerSecond: 50,
  analysisVersion: 'test',
  separationModel: null,
  warnings: [],
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) }));
  piano.calls.length = 0;
  piano.created.length = 0;
});

afterEach(async () => {
  await closeSharedAudioContext(); // each test gets a fresh fake context
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Advance the audio clock and the 10 ms conductor loop together. */
function advance(ctx: FakeAudioContext, sec: number) {
  for (let i = 0; i < Math.round(sec / 0.01); i++) {
    ctx.currentTime += 0.01;
    vi.advanceTimersByTime(10);
  }
}

describe('Conductor: the player keeps sounding while the band waits', () => {
  it('band pauses go to the band bus only; notes still reach the piano, which sits on its own output', async () => {
    const c = new Conductor(MANIFEST, { resolveUrl: (u) => u, attachInputs: false });
    await c.load();
    expect(c.getSnapshot().load.kind).toBe('ready');
    const ctx = FakeAudioContext.last!;

    // One shared context. The band bus (the engine's first gain) and the piano both feed the
    // destination directly, side by side: the piano is not routed through the band bus.
    expect(piano.created).toHaveLength(1);
    expect(piano.created[0]!.context).toBe(ctx);
    expect(piano.created[0]!.destination).toBeUndefined(); // createPiano defaults to context.destination
    const bandBus = ctx.gains[0]!;
    expect(bandBus.connections).toEqual([ctx.destination]);

    c.setMode('adaptive');
    c.play();
    expect(c.rawState.status).toBe('WAITING_FOR_CHORD');
    for (const m of [57, 60, 64]) c.noteOn(m); // Am counts the band in
    advance(ctx, 0.3);
    expect(c.rawState.status).toMatch(/PLAYING|RESUMING/);
    c.releaseAll();

    // Miss the change to F: the band fades out and waits at 2.0 s.
    const before = piano.calls.length;
    bandBus.gain.calls = [];
    advance(ctx, 2.0);
    for (let guard = 0; guard < 200 && c.rawState.status !== 'WAITING_FOR_CHORD'; guard++) advance(ctx, 0.01);
    expect(c.rawState.status).toBe('WAITING_FOR_CHORD');
    expect(c.getPosition()).toBeCloseTo(2, 6);
    expect(bandBus.gain.calls).toContain('ramp:0');
    expect(ctx.sources.filter((s) => s.started && !s.stopped)).toHaveLength(0);
    // Pausing the band made no call on the piano at all.
    expect(piano.calls.slice(before)).toEqual([]);

    // While the band waits, every key the player presses reaches the piano immediately.
    c.noteOn(55, 90);
    c.noteOn(59, 90);
    expect(c.rawState.status).toBe('WAITING_FOR_CHORD');
    expect(piano.calls.slice(before)).toEqual([
      { fn: 'noteOn', args: [55, 90] },
      { fn: 'noteOn', args: [59, 90] },
    ]);
    advance(ctx, 1.0);
    expect(c.rawState.status).toBe('WAITING_FOR_CHORD');
    c.noteOff(55);
    expect(piano.calls.at(-1)).toEqual({ fn: 'noteOff', args: [55] });
    expect(piano.calls.some((p) => p.fn === 'releaseAll' || p.fn === 'dispose')).toBe(false);
    // The only volume call is the initial level set at load, never one from the band pausing.
    expect(piano.calls.filter((p) => p.fn === 'setVolume')).toHaveLength(1);
    c.dispose();
  });
});

describe('Conductor: ghost track gain', () => {
  it('the ghost stem plays at guide x volume (silent by default); mute still applies; giving it back restores it', async () => {
    const c = new Conductor(MANIFEST, { resolveUrl: (u) => u, attachInputs: false });
    await c.load();
    const ctx = FakeAudioContext.last!;
    // Gains: [0] band bus, then one per stem in manifest order.
    const gainOf = (i: number) => ctx.gains[i]!.gain.targets.at(-1);
    const DRUMS = 1;
    const KEYS = 2;
    const vol = 0.85; // default track volume
    expect(c.getSnapshot().ghostId).toBe('keys');
    expect(gainOf(KEYS)).toBe(0);
    expect(gainOf(DRUMS)).toBeCloseTo(vol * vol, 9);

    c.setGhostGuide(0.5);
    expect(gainOf(KEYS)).toBeCloseTo((0.5 * vol) ** 2, 9); // volume^2 curve applied to guide x volume
    expect(gainOf(DRUMS)).toBeCloseTo(vol * vol, 9);

    c.setGhost('drums');
    expect(gainOf(DRUMS)).toBeCloseTo((0.5 * vol) ** 2, 9);
    expect(gainOf(KEYS)).toBeCloseTo(vol * vol, 9);
    c.setMuted('drums', true);
    expect(gainOf(DRUMS)).toBe(0);
    c.setMuted('drums', false);

    c.setGhost(null);
    expect(gainOf(DRUMS)).toBeCloseTo(vol * vol, 9);
    expect(gainOf(KEYS)).toBeCloseTo(vol * vol, 9);
    c.dispose();
  });
});
