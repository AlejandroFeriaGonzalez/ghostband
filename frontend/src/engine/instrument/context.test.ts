import { afterEach, describe, expect, it } from 'vitest';
import { closeSharedAudioContext, getSharedAudioContext, getSharedLatencyHint, reportLatency } from './context';

class FakeCtx {
  state: 'running' | 'closed' = 'running';
  sampleRate = 48000;
  baseLatency?: number;
  outputLatency?: number;
  constructor(public opts: AudioContextOptions) {}
  async close() {
    this.state = 'closed';
  }
}

let created: FakeCtx[] = [];
const create = (o: AudioContextOptions) => {
  const c = new FakeCtx(o);
  created.push(c);
  return c as unknown as AudioContext;
};

afterEach(async () => {
  await closeSharedAudioContext();
  created = [];
});

describe('shared AudioContext', () => {
  it('creates one context lazily with the interactive hint by default', () => {
    expect(getSharedLatencyHint()).toBeNull();
    const a = getSharedAudioContext({ create });
    const b = getSharedAudioContext({ create, latencyHint: 'playback' });
    expect(a).toBe(b);
    expect(created).toHaveLength(1);
    expect(created[0]!.opts.latencyHint).toBe('interactive');
    expect(getSharedLatencyHint()).toBe('interactive');
  });

  it('a new hint takes effect only after closing the context', async () => {
    getSharedAudioContext({ create });
    await closeSharedAudioContext();
    expect(created[0]!.state).toBe('closed');
    getSharedAudioContext({ create, latencyHint: 'balanced' });
    expect(created).toHaveLength(2);
    expect(getSharedLatencyHint()).toBe('balanced');
  });

  it('reports measured latencies and null when the browser gives none', () => {
    const c = new FakeCtx({});
    expect(reportLatency(c as unknown as AudioContext, 'interactive')).toEqual({
      hint: 'interactive',
      baseLatency: null,
      outputLatency: null,
      sampleRate: 48000,
    });
    c.baseLatency = 0.0053;
    c.outputLatency = 0.021;
    const r = reportLatency(c as unknown as AudioContext, 'balanced');
    expect(r.baseLatency).toBe(0.0053);
    expect(r.outputLatency).toBe(0.021);
  });
});
