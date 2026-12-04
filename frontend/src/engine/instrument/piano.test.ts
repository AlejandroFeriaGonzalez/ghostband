import { beforeEach, describe, expect, it, vi } from 'vitest';
import { midiToNoteName, salamanderUrls, samplesBaseUrl, velocityToGain, SALAMANDER_FILES } from './pianoMath';

// ------------------------------------------------------------------ fake Tone.js (hoisted for vi.mock)

const fake = vi.hoisted(() => {
  type Call = [string, ...unknown[]];
  class Node {
    calls: Call[] = [];
    volume = { value: 0 };
    disposed = false;
    connect() {
      return this;
    }
    chain() {
      return this;
    }
    dispose() {
      this.disposed = true;
    }
  }
  class Playable extends Node {
    triggerAttack(note: string, time: number, vel: number) {
      this.calls.push(['attack', note, time, vel]);
    }
    triggerRelease(note: string, time: number) {
      this.calls.push(['release', note, time]);
    }
    releaseAll(time: number) {
      this.calls.push(['releaseAll', time]);
    }
  }
  const state = {
    polys: [] as Playable[],
    samplers: [] as (Playable & { opts: { onload: () => void; onerror: (e: unknown) => void; baseUrl: string } })[],
    gains: [] as { gain: { rampTo: (v: number, t: number) => void; last?: number } }[],
    setContextCalls: 0,
  };
  class Gain extends Node {
    gain = {
      last: undefined as number | undefined,
      rampTo(v: number) {
        this.last = v;
      },
    };
    constructor() {
      super();
      state.gains.push(this);
    }
  }
  class PolySynth extends Playable {
    constructor() {
      super();
      state.polys.push(this);
    }
  }
  class Sampler extends Playable {
    constructor(public opts: { onload: () => void; onerror: (e: unknown) => void; baseUrl: string }) {
      super();
      state.samplers.push(this);
    }
  }
  class Context {
    lookAhead = 0.1;
    constructor(public rawContext: { currentTime: number }) {}
  }
  return {
    state,
    module: {
      Context,
      setContext: () => {
        state.setContextCalls++;
      },
      Gain,
      Compressor: Node,
      Limiter: Node,
      Filter: Node,
      PolySynth,
      Sampler,
      Synth: class {},
      FMSynth: class {},
      MonoSynth: class {},
    },
  };
});

vi.mock('tone', () => fake.module);

const { createPiano, createSynthPiano, createSynthBass } = await import('./piano');

const raw = { currentTime: 1.5, destination: {} } as unknown as AudioContext;

beforeEach(() => {
  fake.state.polys.length = 0;
  fake.state.samplers.length = 0;
  fake.state.gains.length = 0;
});

describe('pianoMath', () => {
  it('names MIDI notes as Tone parses them', () => {
    expect(midiToNoteName(60)).toBe('C4');
    expect(midiToNoteName(61)).toBe('C#4');
    expect(midiToNoteName(21)).toBe('A0');
    expect(midiToNoteName(36)).toBe('C2');
    expect(midiToNoteName(84)).toBe('C6');
  });

  it('maps velocity on a squared curve with a floor', () => {
    expect(velocityToGain(0)).toBe(0);
    expect(velocityToGain(127)).toBe(1);
    expect(velocityToGain(200)).toBe(1);
    expect(velocityToGain(1)).toBeGreaterThan(0.07);
    expect(velocityToGain(64)).toBeLessThan(velocityToGain(100));
  });

  it('builds the sample URL map for the downloaded files', () => {
    const urls = salamanderUrls();
    expect(Object.keys(urls)).toHaveLength(SALAMANDER_FILES.length);
    expect(urls['D#2']).toBe('Ds2.mp3');
    expect(urls['F#4']).toBe('Fs4.mp3');
    expect(urls['A1']).toBe('A1.mp3');
    expect(samplesBaseUrl('/ghostband/')).toBe('/ghostband/samples/salamander/');
    expect(samplesBaseUrl('/ghostband')).toBe('/ghostband/samples/salamander/');
  });
});

describe('piano (with a fake Tone.js)', () => {
  it('plays the synth until samples load, then switches to the sampler', async () => {
    const piano = createPiano(raw, undefined, { baseUrl: '/x/' });
    expect(piano.voice).toBe('synth');
    piano.noteOn(60, 127);
    const [body] = fake.state.polys;
    expect(body!.calls).toContainEqual(['attack', 'C4', 1.5, 1]);

    const loading = piano.load();
    const sampler = fake.state.samplers[0]!;
    expect(sampler.opts.baseUrl).toBe('/x/');
    sampler.opts.onload();
    await loading;
    expect(piano.voice).toBe('sampled');
    expect(piano.name).toBe('Salamander Grand Piano');

    // The note started on the synth is released on the synth, even after the switch.
    piano.noteOff(60);
    expect(body!.calls).toContainEqual(['release', 'C4', 1.5]);
    piano.noteOn(64, 90);
    expect(sampler.calls[0]?.[0]).toBe('attack');
    expect(sampler.calls[0]?.[1]).toBe('E4');
  });

  it('falls back to the synth when samples fail, and load() still resolves', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const piano = createPiano(raw, undefined, { baseUrl: '/x/' });
    const loading = piano.load();
    fake.state.samplers[0]!.opts.onerror(new Error('404'));
    await expect(loading).resolves.toBeUndefined();
    expect(piano.voice).toBe('synth');
    expect(fake.state.samplers[0]!.disposed).toBe(true);
    warn.mockRestore();
  });

  it('releaseAll releases every voice', async () => {
    const piano = createPiano(raw, undefined, { baseUrl: '/x/' });
    const loading = piano.load();
    fake.state.samplers[0]!.opts.onload();
    await loading;
    piano.noteOn(60, 100);
    piano.noteOn(64, 100);
    piano.releaseAll();
    for (const p of fake.state.polys) expect(p.calls).toContainEqual(['releaseAll', 1.5]);
    expect(fake.state.samplers[0]!.calls).toContainEqual(['releaseAll', 1.5]);
    // Released keys do not get a second release.
    const before = fake.state.samplers[0]!.calls.length;
    piano.noteOff(60);
    expect(fake.state.samplers[0]!.calls.length).toBe(before);
  });

  it('synth releaseAll releases each sounding note individually (PolySynth.releaseAll alone does not mark voices released)', () => {
    const piano = createSynthPiano(raw);
    const body = fake.state.polys[0]!;
    piano.noteOn(60, 100);
    piano.noteOn(64, 100);
    piano.releaseAll();
    const kinds = body.calls.map((c) => `${c[0]}:${c[1] ?? ''}`);
    expect(kinds).toEqual(['attack:C4', 'attack:E4', 'release:C4', 'release:E4', 'releaseAll:1.5']);
    // A re-strike after releaseAll does not need (or send) an extra release.
    piano.noteOn(60, 100);
    expect(body.calls.at(-1)?.[0]).toBe('attack');
  });

  it('re-striking a held key damps the previous strike; velocity 0 is a note-off', () => {
    const piano = createSynthPiano(raw);
    const body = fake.state.polys[0]!;
    piano.noteOn(48, 80);
    piano.noteOn(48, 80);
    expect(body.calls.map((c) => c[0])).toEqual(['attack', 'release', 'attack']);
    piano.noteOn(48, 0);
    expect(body.calls.at(-1)).toEqual(['release', 'C3', 1.5]);
  });

  it('synth piano never loads samples; setVolume ramps its own bus', async () => {
    const piano = createSynthPiano(raw);
    await piano.load();
    expect(fake.state.samplers).toHaveLength(0);
    expect(piano.voice).toBe('synth');
    piano.setVolume(0.5);
    expect(fake.state.gains[0]!.gain.last).toBeCloseTo(0.25, 9);
  });
});

describe('synth bass', () => {
  it('sounds two octaves below the key played, is named honestly, and releases what it started', async () => {
    const bass = createSynthBass(raw);
    await bass.load();
    expect(bass.name).toBe('Synth bass');
    expect(bass.voice).toBe('synth');
    const poly = fake.state.polys.at(-1)!;
    bass.noteOn(60, 100); // C4 on the keyboard
    bass.noteOff(60);
    expect(JSON.stringify(poly.calls)).toContain('C2');
    expect(JSON.stringify(poly.calls)).not.toContain('C4');
    bass.dispose();
  });
});