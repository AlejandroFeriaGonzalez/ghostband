import { beforeEach, describe, expect, it } from 'vitest';
import { WebAudioEngine, TrackLoadError, LOOKAHEAD_SEC, type FetchLike } from './engine';

// ------------------------------------------------------------------ minimal fake Web Audio

type ParamCall =
  | ['set', number, number]
  | ['ramp', number, number]
  | ['cancel', number]
  | ['hold', number]
  | ['target', number, number, number];

class FakeParam {
  value: number;
  calls: ParamCall[] = [];
  constructor(v: number) {
    this.value = v;
  }
  setValueAtTime(v: number, t: number) {
    this.calls.push(['set', v, t]);
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.calls.push(['ramp', v, t]);
  }
  cancelScheduledValues(t: number) {
    this.calls.push(['cancel', t]);
  }
  cancelAndHoldAtTime(t: number) {
    this.calls.push(['hold', t]);
  }
  setTargetAtTime(v: number, t: number, tc: number) {
    this.calls.push(['target', v, t, tc]);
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
  gain = new FakeParam(1);
}

class FakeSource extends FakeNode {
  buffer: FakeBuffer | null = null;
  starts: [number, number][] = [];
  stops: (number | undefined)[] = [];
  onended: (() => void) | null = null;
  start(when: number, offset: number) {
    if (this.starts.length > 0) throw new Error('InvalidStateError: start called twice');
    this.starts.push([when, offset]);
  }
  stop(when?: number) {
    this.stops.push(when);
  }
}

interface FakeBuffer {
  length: number;
  sampleRate: number;
  numberOfChannels: number;
  duration: number;
}

class FakeContext {
  currentTime = 0;
  state: 'suspended' | 'running' = 'running';
  resumes = 0;
  destination = new FakeNode();
  gains: FakeGain[] = [];
  sources: FakeSource[] = [];
  specs = new Map<ArrayBuffer, FakeBuffer>();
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
    this.resumes++;
    this.state = 'running';
  }
  async decodeAudioData(data: ArrayBuffer) {
    const spec = this.specs.get(data);
    if (!spec) throw new Error('EncodingError');
    return spec;
  }
}

function fakeFetch(ctx: FakeContext, table: Record<string, Partial<FakeBuffer> | 404>): FetchLike {
  return async (url) => {
    const entry = table[url];
    if (entry === undefined || entry === 404) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    const ab = new ArrayBuffer(8);
    const sampleRate = entry.sampleRate ?? 48000;
    const length = entry.length ?? 48000 * 10;
    ctx.specs.set(ab, { sampleRate, length, numberOfChannels: entry.numberOfChannels ?? 2, duration: length / sampleRate });
    return { ok: true, status: 200, arrayBuffer: async () => ab };
  };
}

const TRACKS = [
  { id: 'drums', url: 'd.flac' },
  { id: 'bass', url: 'b.flac' },
  { id: 'keys', url: 'k.flac' },
];

let ctx: FakeContext;
let engine: WebAudioEngine;

async function loaded(): Promise<WebAudioEngine> {
  ctx = new FakeContext();
  engine = new WebAudioEngine(ctx as unknown as AudioContext, fakeFetch(ctx, { 'd.flac': {}, 'b.flac': {}, 'k.flac': {} }));
  await engine.loadTracks(TRACKS);
  return engine;
}

const bus = () => ctx.gains[0]!; // created first, in the constructor
const live = () => ctx.sources.filter((s) => s.stops.length === 0);

// ------------------------------------------------------------------ tests

describe('WebAudioEngine', () => {
  beforeEach(async () => {
    await loaded();
  });

  it('loads tracks into per-track gains on a band bus', () => {
    expect(engine.duration).toBe(10);
    expect(engine.decodedBytes()).toBe(3 * 480000 * 2 * 4);
    expect(bus().connections).toContain(ctx.destination);
    for (const g of ctx.gains.slice(1)) expect(g.connections).toContain(bus());
  });

  it('starts every source with the same when and offset, then follows the context clock', async () => {
    ctx.currentTime = 1;
    await engine.playFrom(2, 0.05);
    expect(ctx.sources).toHaveLength(3);
    const starts = ctx.sources.map((s) => s.starts[0]);
    expect(new Set(starts.map((s) => s![0])).size).toBe(1);
    expect(new Set(starts.map((s) => s![1])).size).toBe(1);
    expect(starts[0]).toEqual([1 + LOOKAHEAD_SEC, 2]);
    // Bus fades in from 0 at `when`.
    expect(bus().gain.calls).toContainEqual(['set', 0, 1 + LOOKAHEAD_SEC]);
    expect(bus().gain.calls).toContainEqual(['ramp', 1, 1 + LOOKAHEAD_SEC + 0.05]);

    expect(engine.isPlaying).toBe(true);
    expect(engine.getCurrentTime()).toBe(2);
    ctx.currentTime = 1 + LOOKAHEAD_SEC + 1.5;
    expect(engine.getCurrentTime()).toBeCloseTo(3.5, 9);
  });

  it('pause ramps the bus to 0, stops sources at the ramp end and freezes position', async () => {
    await engine.play();
    ctx.currentTime = 4;
    const before = engine.getCurrentTime();
    bus().gain.calls = [];
    engine.pause();
    expect(engine.isPlaying).toBe(false);
    expect(bus().gain.calls).toEqual([
      ['hold', 4],
      ['ramp', 0, 4.03],
    ]);
    for (const s of ctx.sources) expect(s.stops).toEqual([4.03]);
    ctx.currentTime = 9;
    expect(engine.getCurrentTime()).toBe(before);
  });

  it('resume creates fresh nodes and never restarts old ones', async () => {
    await engine.play();
    ctx.currentTime = 3;
    engine.pause();
    const old = [...ctx.sources];
    ctx.currentTime = 5;
    await engine.play();
    expect(ctx.sources).toHaveLength(6);
    for (const s of old) expect(s.starts).toHaveLength(1);
    const fresh = ctx.sources.slice(3);
    for (const s of fresh) expect(s.starts[0]).toEqual([5 + LOOKAHEAD_SEC, 3 - LOOKAHEAD_SEC]);
  });

  it('a start right after a pause is scheduled after the fade-out ends', async () => {
    await engine.play();
    ctx.currentTime = 2;
    engine.pauseWithFade(0.2);
    await engine.playFrom(1, 0.01);
    const when = ctx.sources[3]!.starts[0]![0];
    expect(when).toBeGreaterThan(2.2);
  });

  it('seek while playing restarts all tracks at t; seek while paused only moves the offset', async () => {
    await engine.play();
    ctx.currentTime = 1;
    engine.seek(7);
    expect(live()).toHaveLength(3);
    for (const s of live()) expect(s.starts[0]![1]).toBe(7);
    engine.pause();
    const n = ctx.sources.length;
    engine.seek(42);
    expect(ctx.sources).toHaveLength(n);
    expect(engine.getCurrentTime()).toBe(10);
    engine.seek(-1);
    expect(engine.getCurrentTime()).toBe(0);
  });

  it('stop pauses and rewinds to 0', async () => {
    await engine.playFrom(5, 0.01);
    ctx.currentTime = 2;
    engine.stop();
    expect(engine.isPlaying).toBe(false);
    expect(engine.getCurrentTime()).toBe(0);
  });

  it('resumes a suspended context before starting', async () => {
    ctx.state = 'suspended';
    await engine.play();
    expect(ctx.resumes).toBe(1);
    expect(engine.isPlaying).toBe(true);
  });

  it('a pause during context.resume() cancels the pending play', async () => {
    ctx.state = 'suspended';
    const p = engine.play();
    engine.pause();
    await p;
    expect(ctx.sources).toHaveLength(0);
    expect(engine.isPlaying).toBe(false);
  });

  it('reaching the end stops isPlaying; play() starts again from 0', async () => {
    await engine.playFrom(9, 0.01);
    ctx.currentTime = 20;
    expect(engine.isPlaying).toBe(false);
    expect(engine.getCurrentTime()).toBe(10);
    await engine.play();
    expect(ctx.sources[3]!.starts[0]![1]).toBe(0);
  });

  it('applies mute/solo/volume with setTargetAtTime', () => {
    const [, drums, bass, keys] = ctx.gains;
    engine.setTrackMuted('keys', true);
    expect(keys!.gain.calls.at(-1)).toEqual(['target', 0, 0, 0.015]);
    engine.setTrackVolume('bass', 0.5);
    expect(bass!.gain.calls.at(-1)?.[1]).toBeCloseTo(0.25, 9);
    engine.setTrackSolo('keys', true); // solo beats mute
    expect(keys!.gain.calls.at(-1)?.[1]).toBe(1);
    expect(drums!.gain.calls.at(-1)?.[1]).toBe(0);
  });

  it('rejects stems of different length with a specific error', async () => {
    const c = new FakeContext();
    const e = new WebAudioEngine(c as unknown as AudioContext, fakeFetch(c, { a: { length: 100 }, b: { length: 101 } }));
    const err = await e.loadTracks([{ id: 'a', url: 'a' }, { id: 'b', url: 'b' }]).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(TrackLoadError);
    expect((err as TrackLoadError).code).toBe('mismatch');
    expect((err as Error).message).toMatch(/Track "b" does not match track "a": 101 samples at 48000 Hz vs 100 samples/);
  });

  it('reports fetch failures with the track id', async () => {
    const c = new FakeContext();
    const e = new WebAudioEngine(c as unknown as AudioContext, fakeFetch(c, { a: 404 }));
    await expect(e.loadTracks([{ id: 'a', url: 'a' }])).rejects.toThrow(/Could not load track "a" from a: HTTP 404/);
  });

  it('reports decode failures with the track id and the decoder message, and loads nothing', async () => {
    const c = new FakeContext();
    const good = fakeFetch(c, { a: {} });
    // "b" downloads fine, but its bytes are not registered with the fake decoder, which throws EncodingError.
    const fetchFn: FetchLike = async (url) => (url === 'b' ? { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) } : good(url));
    const e = new WebAudioEngine(c as unknown as AudioContext, fetchFn);
    const err = await e.loadTracks([{ id: 'a', url: 'a' }, { id: 'b', url: 'b' }]).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(TrackLoadError);
    expect((err as TrackLoadError).code).toBe('decode');
    expect((err as TrackLoadError).trackId).toBe('b');
    expect((err as Error).message).toBe('Could not decode track "b": EncodingError');
    expect(e.duration).toBe(0);
    expect(e.decodedBytes()).toBe(0);
    await e.play();
    expect(c.sources).toHaveLength(0);
  });

  it('decodedBytes() sums length x channels x 4 bytes (float32) over the loaded tracks', async () => {
    const c = new FakeContext();
    const e = new WebAudioEngine(
      c as unknown as AudioContext,
      fakeFetch(c, { s: { length: 1000, numberOfChannels: 2 }, m: { length: 1000, numberOfChannels: 1 } }),
    );
    expect(e.decodedBytes()).toBe(0);
    await e.loadTracks([{ id: 's', url: 's' }, { id: 'm', url: 'm' }]);
    expect(e.decodedBytes()).toBe(1000 * 2 * 4 + 1000 * 1 * 4);
    await e.loadTracks([{ id: 'm', url: 'm' }]);
    expect(e.decodedBytes()).toBe(4000);
    e.dispose();
    expect(e.decodedBytes()).toBe(0);
  });

  it('a load or dispose right after a pause waits for the fade-out before disconnecting', async () => {
    await engine.play();
    ctx.currentTime = 1;
    engine.pause(); // sources stop at 1.03
    ctx.currentTime = 1.01;
    engine.dispose();
    for (const g of ctx.gains) expect(g.disconnected).toBe(false);
    for (const s of ctx.sources) s.onended?.();
    for (const g of ctx.gains) expect(g.disconnected).toBe(true);
  });

  it('dispose fades, stops and disconnects without closing the context', async () => {
    await engine.play();
    ctx.currentTime = 1;
    engine.dispose();
    for (const s of ctx.sources) expect(s.stops).toHaveLength(1);
    for (const s of ctx.sources) s.onended?.();
    for (const g of ctx.gains) expect(g.disconnected).toBe(true);
    expect(ctx.state).toBe('running');
    await engine.play(); // no-op after dispose
    expect(ctx.sources).toHaveLength(3);
  });
});
