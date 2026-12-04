// The player's piano (brief section 7). Tone.js lives behind this file only.
//
// - Runs on the SAME AudioContext as the band (real-time rule 2): the raw context is wrapped in a
//   Tone.Context with lookAhead 0 (Tone's default 0.1 s lookahead would add 100 ms of latency) and
//   made Tone's global context, so Tone never creates a second AudioContext for decoding.
// - Own bus: voice -> Tone.Gain (volume) -> Compressor -> Limiter -> destination. The band bus is
//   separate, so pausing the band never silences the player.
// - Sampled voice: Salamander Grand Piano V3 by Alexander Holm, CC BY 3.0, self-hosted subset in
//   public/samples/salamander/ (see ATTRIBUTION.txt there). Until the samples are loaded, or if
//   they fail to load, the synth voice plays instead and `voice` reports 'synth'.

import * as Tone from 'tone';
import type { Instrument } from './types';
import { midiToNoteName, salamanderUrls, samplesBaseUrl, velocityToGain, volumeToGain } from './pianoMath';

/** One playable sound source connected to the piano bus. Times are raw context seconds. */
interface Voice {
  attack(note: string, time: number, gain: number): void;
  release(note: string, time: number): void;
  releaseAll(time: number): void;
  dispose(): void;
}

export interface PianoOptions {
  /** Override the sample folder URL (default: BASE_URL + "samples/salamander/"). */
  baseUrl?: string;
  /** Give up on samples after this long and keep the synth (default 20 s). */
  loadTimeoutMs?: number;
  /** 'grand' (sampled, synth fallback), 'electric' (FM electric piano) or 'bass' (synth bass, sounds two octaves down). */
  sound?: InstrumentSound;
}

export type InstrumentSound = 'grand' | 'electric' | 'bass';

/** The bass sounds two octaves below the key played, so the middle of the keyboard lands in the bass register. */
export const BASS_TRANSPOSE = -24;

const toneContexts = new WeakMap<AudioContext, Tone.Context>();

/** Wrap the shared raw context once and make it Tone's global context. */
export function toneContextFor(raw: AudioContext): Tone.Context {
  let ctx = toneContexts.get(raw);
  if (!ctx) {
    // Note: Tone.Context assigns raw.onstatechange; listen with addEventListener('statechange') elsewhere.
    ctx = new Tone.Context(raw);
    ctx.lookAhead = 0;
    toneContexts.set(raw, ctx);
  }
  Tone.setContext(ctx);
  return ctx;
}

export interface PianoBus {
  input: Tone.Gain;
  dispose(): void;
}

export function createBus(context: Tone.Context, destination: AudioNode): PianoBus {
  const input = new Tone.Gain({ context, gain: 1 });
  // Gentle glue for chords, then a limiter so a loud chord never clips.
  const comp = new Tone.Compressor({ context, threshold: -18, ratio: 3, attack: 0.003, release: 0.25, knee: 6 });
  const limiter = new Tone.Limiter({ context, threshold: -1 });
  input.chain(comp, limiter);
  limiter.connect(destination);
  return {
    input,
    dispose() {
      input.dispose();
      comp.dispose();
      limiter.dispose();
    },
  };
}

/** Carefully voiced FM piano: fast attack, exponential decay, short release, slight detune, gentle low-pass. */
function createSynthVoice(context: Tone.Context, out: Tone.Gain): Voice {
  const filter = new Tone.Filter({ context, type: 'lowpass', frequency: 5200, rolloff: -12, Q: 0.4 });
  filter.connect(out);
  const envelope = {
    attack: 0.003,
    decay: 3.0,
    sustain: 0.06,
    release: 0.35,
    attackCurve: 'linear' as const,
    decayCurve: 'exponential' as const,
    releaseCurve: 'exponential' as const,
  };
  // Body: FM with a decaying modulation envelope, so notes start bright and mellow out like strings.
  const body = new Tone.PolySynth({
    context,
    voice: Tone.FMSynth,
    maxPolyphony: 32,
    options: {
      harmonicity: 2,
      modulationIndex: 1.4,
      oscillator: { type: 'sine' },
      modulation: { type: 'triangle' },
      envelope,
      modulationEnvelope: { attack: 0.002, decay: 0.6, sustain: 0.12, release: 0.3 },
    },
  });
  // Shimmer: a quieter triangle layer detuned by +6 cents for a little chorus between "strings".
  const shimmer = new Tone.PolySynth({
    context,
    voice: Tone.Synth,
    maxPolyphony: 32,
    options: { oscillator: { type: 'triangle' }, detune: 6, envelope: { ...envelope, decay: 1.6, sustain: 0.03 } },
  });
  body.volume.value = -6;
  shimmer.volume.value = -16;
  body.connect(filter);
  shimmer.connect(filter);
  // PolySynth.releaseAll() does not mark voices as released, so a later triggerRelease of the same
  // pitch could hit the fading voice and leave a new one droning. Track sounding notes ourselves
  // and release them one by one (which marks them), then call releaseAll as a safety net.
  const sounding = new Set<string>();
  const releaseNote = (note: string, time: number) => {
    body.triggerRelease(note, time);
    shimmer.triggerRelease(note, time);
    sounding.delete(note);
  };
  return {
    attack(note, time, gain) {
      if (sounding.has(note)) releaseNote(note, time);
      body.triggerAttack(note, time, gain);
      shimmer.triggerAttack(note, time, gain);
      sounding.add(note);
    },
    release: releaseNote,
    releaseAll(time) {
      for (const note of [...sounding]) releaseNote(note, time);
      body.releaseAll(time);
      shimmer.releaseAll(time);
    },
    dispose() {
      body.dispose();
      shimmer.dispose();
      filter.dispose();
    },
  };
}

/** Second instrument sound: a tine-style FM electric piano (bell attack, round sustain, tremolo-free). */
function createElectricVoice(context: Tone.Context, out: Tone.Gain): Voice {
  const filter = new Tone.Filter({ context, type: 'lowpass', frequency: 4200, rolloff: -12, Q: 0.3 });
  filter.connect(out);
  const tine = new Tone.PolySynth({
    context,
    voice: Tone.FMSynth,
    maxPolyphony: 32,
    options: {
      harmonicity: 1,
      modulationIndex: 3.2,
      oscillator: { type: 'sine' },
      modulation: { type: 'sine' },
      envelope: { attack: 0.002, decay: 2.2, sustain: 0.18, release: 0.5, decayCurve: 'exponential', releaseCurve: 'exponential' },
      modulationEnvelope: { attack: 0.002, decay: 0.35, sustain: 0.05, release: 0.3 },
    },
  });
  const bell = new Tone.PolySynth({
    context,
    voice: Tone.FMSynth,
    maxPolyphony: 32,
    options: {
      harmonicity: 7,
      modulationIndex: 1.2,
      envelope: { attack: 0.001, decay: 0.25, sustain: 0, release: 0.1 },
      modulationEnvelope: { attack: 0.001, decay: 0.15, sustain: 0, release: 0.1 },
    },
  });
  tine.volume.value = -7;
  bell.volume.value = -24;
  tine.connect(filter);
  bell.connect(filter);
  const sounding = new Set<string>();
  const releaseNote = (note: string, time: number) => {
    tine.triggerRelease(note, time);
    bell.triggerRelease(note, time);
    sounding.delete(note);
  };
  return {
    attack(note, time, gain) {
      if (sounding.has(note)) releaseNote(note, time);
      tine.triggerAttack(note, time, gain);
      bell.triggerAttack(note, time, gain);
      sounding.add(note);
    },
    release: releaseNote,
    releaseAll(time) {
      for (const note of [...sounding]) releaseNote(note, time);
      tine.releaseAll(time);
      bell.releaseAll(time);
    },
    dispose() {
      tine.dispose();
      bell.dispose();
      filter.dispose();
    },
  };
}

/** Synth bass for when the player takes over the bass stem: saw + square through a plucky low-pass. */
function createBassVoice(context: Tone.Context, out: Tone.Gain): Voice {
  const synth = new Tone.PolySynth({
    context,
    voice: Tone.MonoSynth,
    maxPolyphony: 8,
    options: {
      oscillator: { type: 'fatsawtooth', count: 2, spread: 12 },
      envelope: { attack: 0.004, decay: 0.35, sustain: 0.55, release: 0.12 },
      filter: { type: 'lowpass', rolloff: -24, Q: 1.2 },
      filterEnvelope: { attack: 0.002, decay: 0.22, sustain: 0.25, release: 0.15, baseFrequency: 90, octaves: 3.2 },
    },
  });
  synth.volume.value = -8;
  synth.connect(out);
  const sounding = new Set<string>();
  const releaseNote = (note: string, time: number) => {
    synth.triggerRelease(note, time);
    sounding.delete(note);
  };
  return {
    attack(note, time, gain) {
      if (sounding.has(note)) releaseNote(note, time);
      synth.triggerAttack(note, time, gain);
      sounding.add(note);
    },
    release: releaseNote,
    releaseAll(time) {
      for (const note of [...sounding]) releaseNote(note, time);
      synth.releaseAll(time);
    },
    dispose: () => synth.dispose(),
  };
}

/** Loads the Salamander subset into a Tone.Sampler. Rejects on any load error or timeout. */
function createSamplerVoice(context: Tone.Context, out: Tone.Gain, baseUrl: string, timeoutMs: number): Promise<Voice> {
  return new Promise<Voice>((resolve, reject) => {
    let settled = false;
    // Load guard only (not a timing path): a stalled network keeps the synth.
    const timer = setTimeout(() => fail(new Error(`Piano samples did not load within ${timeoutMs} ms`)), timeoutMs);
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sampler.dispose();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const sampler = new Tone.Sampler({
      context,
      urls: salamanderUrls(),
      baseUrl,
      attack: 0,
      release: 1.0,
      curve: 'exponential',
      onload: () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          attack: (note, time, gain) => sampler.triggerAttack(note, time, gain),
          release: (note, time) => sampler.triggerRelease(note, time),
          releaseAll: (time) => sampler.releaseAll(time),
          dispose: () => sampler.dispose(),
        });
      },
      onerror: fail,
    });
    sampler.volume.value = -4;
    sampler.connect(out);
  });
}

class TonePiano implements Instrument {
  private readonly tone: Tone.Context;
  private readonly bus: PianoBus;
  private readonly synth: Voice;
  private sampler: Voice | null = null;
  private active: Voice;
  /** Which voice is sounding each held key, so noteOff reaches it even after a voice switch. */
  private readonly held = new Map<number, Voice>();
  private loading: Promise<void> | null = null;
  private disposed = false;
  private readonly baseUrl: string | null;
  private readonly timeoutMs: number;
  private readonly sound: InstrumentSound;
  /** Semitones between the key played and the pitch heard (bass only). */
  private readonly transpose: number;

  constructor(raw: AudioContext, destination: AudioNode, useSamples: boolean, opts: PianoOptions) {
    this.tone = toneContextFor(raw);
    this.bus = createBus(this.tone, destination);
    this.sound = opts.sound ?? 'grand';
    this.transpose = this.sound === 'bass' ? BASS_TRANSPOSE : 0;
    this.synth =
      this.sound === 'electric' ? createElectricVoice(this.tone, this.bus.input) : this.sound === 'bass' ? createBassVoice(this.tone, this.bus.input) : createSynthVoice(this.tone, this.bus.input);
    if (this.sound !== 'grand') useSamples = false;
    this.active = this.synth;
    this.baseUrl = useSamples ? (opts.baseUrl ?? samplesBaseUrl(import.meta.env.BASE_URL)) : null;
    this.timeoutMs = opts.loadTimeoutMs ?? 20_000;
  }

  get voice(): 'sampled' | 'synth' {
    return this.active === this.sampler ? 'sampled' : 'synth';
  }

  get name(): string {
    if (this.sound === 'electric') return 'Electric piano';
    if (this.sound === 'bass') return 'Synth bass';
    return this.voice === 'sampled' ? 'Salamander Grand Piano' : 'Synth piano';
  }

  /** Resolves once samples are loaded, or once the synth fallback is in place. Never rejects. */
  load(): Promise<void> {
    if (this.baseUrl === null) return Promise.resolve();
    this.loading ??= this.loadSamples(this.baseUrl);
    return this.loading;
  }

  private async loadSamples(baseUrl: string): Promise<void> {
    try {
      const voice = await createSamplerVoice(this.tone, this.bus.input, baseUrl, this.timeoutMs);
      if (this.disposed) {
        voice.dispose();
        return;
      }
      this.sampler = voice;
      this.active = voice;
    } catch (err) {
      console.warn('[piano] sample loading failed; using the synth piano instead.', err);
    }
  }

  private now(): number {
    return this.tone.rawContext.currentTime;
  }

  noteOn(midi: number, velocity: number): void {
    if (this.disposed) return;
    const gain = velocityToGain(velocity);
    if (gain === 0) {
      this.noteOff(midi);
      return;
    }
    const note = midiToNoteName(midi + this.transpose);
    const t = this.now();
    const prev = this.held.get(midi);
    if (prev) prev.release(note, t); // re-strike: damp the previous strike first
    this.active.attack(note, t, gain);
    this.held.set(midi, this.active);
  }

  noteOff(midi: number): void {
    const voice = this.held.get(midi);
    if (!voice || this.disposed) return;
    voice.release(midiToNoteName(midi + this.transpose), this.now());
    this.held.delete(midi);
  }

  releaseAll(): void {
    if (this.disposed) return;
    const t = this.now();
    // Release each held key through the voice that started it, then blanket-release both voices.
    for (const [midi, voice] of this.held) voice.release(midiToNoteName(midi + this.transpose), t);
    this.synth.releaseAll(t);
    this.sampler?.releaseAll(t);
    this.held.clear();
  }

  setVolume(volume: number): void {
    if (this.disposed) return;
    this.bus.input.gain.rampTo(volumeToGain(volume), 0.02);
  }

  dispose(): void {
    if (this.disposed) return;
    this.releaseAll();
    this.disposed = true;
    this.synth.dispose();
    this.sampler?.dispose();
    this.bus.dispose();
  }
}

/** Sampled piano (falls back to the synth if samples cannot be loaded; load() still resolves). */
export function createPiano(context: AudioContext, destination?: AudioNode, opts: PianoOptions = {}): Instrument {
  return new TonePiano(context, destination ?? context.destination, true, opts);
}

/** Synth bass, two octaves below the key played (used when the player takes the bass part). */
export function createSynthBass(context: AudioContext, destination?: AudioNode): Instrument {
  return new TonePiano(context, destination ?? context.destination, false, { sound: 'bass' });
}

/** Second sound: FM electric piano (synth, no samples). */
export function createElectricPiano(context: AudioContext, destination?: AudioNode): Instrument {
  return new TonePiano(context, destination ?? context.destination, false, { sound: 'electric' });
}

/** Synth-only piano: no network, voice is always 'synth'. */
export function createSynthPiano(context: AudioContext, destination?: AudioNode): Instrument {
  return new TonePiano(context, destination ?? context.destination, false, {});
}
