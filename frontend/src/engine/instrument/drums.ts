// The player's drum kit, for when they take over the drums stem. Synthesised with Tone.js on the
// shared AudioContext and its own bus (same as the piano), so pausing the band never silences it.
// Keys map to drums by note name, so any octave works (like a General MIDI drum map, folded to one octave).
import * as Tone from 'tone';
import type { Instrument } from './types';
import { createBus, toneContextFor } from './piano';

export type DrumName = 'kick' | 'rim' | 'snare' | 'clap' | 'snare2' | 'tomLow' | 'hatClosed' | 'tomMid' | 'hatPedal' | 'tomHigh' | 'hatOpen' | 'crash';

/** Pitch class -> drum. White keys carry the core kit: C kick, D snare, E snare 2, F/G/A toms, B crash. */
export const DRUM_MAP: readonly DrumName[] = ['kick', 'rim', 'snare', 'clap', 'snare2', 'tomLow', 'hatClosed', 'tomMid', 'hatPedal', 'tomHigh', 'hatOpen', 'crash'];

export const DRUM_LABELS: Record<DrumName, string> = {
  kick: 'Kick',
  rim: 'Rim',
  snare: 'Snare',
  clap: 'Clap',
  snare2: 'Snare',
  tomLow: 'Tom',
  hatClosed: 'Hat',
  tomMid: 'Tom',
  hatPedal: 'Pedal',
  tomHigh: 'Tom',
  hatOpen: 'Open',
  crash: 'Crash',
};

export function drumFor(midi: number): DrumName {
  return DRUM_MAP[((midi % 12) + 12) % 12]!;
}

const TOM_NOTES: Partial<Record<DrumName, string>> = { tomLow: 'G1', tomMid: 'C2', tomHigh: 'F2' };

class DrumKit implements Instrument {
  readonly voice = 'synth' as const;
  readonly name = 'Drum kit';
  private readonly tone: Tone.Context;
  private readonly bus: ReturnType<typeof createBus>;
  private readonly kick: Tone.MembraneSynth;
  private readonly toms: Tone.MembraneSynth;
  private readonly snare: Tone.NoiseSynth;
  private readonly hat: Tone.MetalSynth;
  private readonly openHat: Tone.MetalSynth;
  private readonly crash: Tone.MetalSynth;
  private readonly snareBody: Tone.Synth;
  private disposed = false;
  /** Last start time per synth: Tone throws if one synth starts twice at the same time (two drums in one audio callback). */
  private readonly lastStart = new Map<object, number>();

  constructor(raw: AudioContext, destination: AudioNode) {
    const context = toneContextFor(raw);
    this.tone = context;
    this.bus = createBus(context, destination);
    const out = this.bus.input;
    this.kick = new Tone.MembraneSynth({ context, pitchDecay: 0.04, octaves: 6, envelope: { attack: 0.001, decay: 0.32, sustain: 0, release: 0.05 } }).connect(out);
    this.toms = new Tone.MembraneSynth({ context, pitchDecay: 0.03, octaves: 2.5, envelope: { attack: 0.001, decay: 0.4, sustain: 0, release: 0.1 } }).connect(out);
    this.snare = new Tone.NoiseSynth({ context, noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.16, sustain: 0, release: 0.03 } }).connect(out);
    this.snareBody = new Tone.Synth({ context, oscillator: { type: 'triangle' }, envelope: { attack: 0.001, decay: 0.08, sustain: 0, release: 0.02 } }).connect(out);
    this.hat = new Tone.MetalSynth({ context, envelope: { attack: 0.001, decay: 0.05, release: 0.01 }, harmonicity: 5.1, modulationIndex: 32, resonance: 6000, octaves: 1.2 }).connect(out);
    this.openHat = new Tone.MetalSynth({ context, envelope: { attack: 0.001, decay: 0.3, release: 0.05 }, harmonicity: 5.1, modulationIndex: 32, resonance: 6000, octaves: 1.2 }).connect(out);
    this.crash = new Tone.MetalSynth({ context, envelope: { attack: 0.001, decay: 1.2, release: 0.4 }, harmonicity: 5.1, modulationIndex: 40, resonance: 4200, octaves: 1.5 }).connect(out);
    this.kick.volume.value = -2;
    this.toms.volume.value = -6;
    this.snare.volume.value = -10;
    this.snareBody.volume.value = -12;
    this.hat.volume.value = -22;
    this.openHat.volume.value = -24;
    this.crash.volume.value = -22;
  }

  load(): Promise<void> {
    return Promise.resolve();
  }

  noteOn(midi: number, velocity: number): void {
    if (this.disposed || velocity <= 0) return;
    const v = Math.min(1, velocity / 127);
    const now = this.tone.rawContext.currentTime;
    const at = (synth: object) => {
      const t = Math.max(now, (this.lastStart.get(synth) ?? -1) + 0.004);
      this.lastStart.set(synth, t);
      return t;
    };
    const d = drumFor(midi);
    try {
      this.hit(d, v, at);
    } catch (err) {
      // A drum that can't be scheduled this instant is skipped; the note still reaches the band.
      console.warn('[drums] skipped a hit', d, err);
    }
  }

  private hit(d: DrumName, v: number, at: (synth: object) => number): void {
    switch (d) {
      case 'kick':
        this.kick.triggerAttackRelease('C1', 0.2, at(this.kick), v);
        break;
      case 'tomLow':
      case 'tomMid':
      case 'tomHigh':
        this.toms.triggerAttackRelease(TOM_NOTES[d]!, 0.3, at(this.toms), v);
        break;
      case 'snare':
      case 'snare2':
      case 'clap':
      case 'rim':
        this.snare.triggerAttackRelease(d === 'rim' ? 0.02 : 0.12, at(this.snare), d === 'rim' ? v * 0.5 : v);
        if (d !== 'clap') this.snareBody.triggerAttackRelease(d === 'rim' ? 'E4' : 'G3', 0.06, at(this.snareBody), v * 0.7);
        break;
      case 'hatClosed':
      case 'hatPedal':
        this.hat.triggerAttackRelease('C6', 0.03, at(this.hat), d === 'hatPedal' ? v * 0.5 : v);
        break;
      case 'hatOpen':
        this.openHat.triggerAttackRelease('C6', 0.25, at(this.openHat), v);
        break;
      case 'crash':
        this.crash.triggerAttackRelease('C5', 1.0, at(this.crash), v);
        break;
    }
  }

  /** Drums are one-shots: releasing a key does nothing. */
  noteOff(_midi: number): void {}

  releaseAll(): void {}

  setVolume(volume: number): void {
    if (this.disposed) return;
    this.bus.input.gain.rampTo(volume * volume, 0.02);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const n of [this.kick, this.toms, this.snare, this.snareBody, this.hat, this.openHat, this.crash]) n.dispose();
    this.bus.dispose();
  }
}

export function createDrumKit(context: AudioContext, destination?: AudioNode): Instrument {
  return new DrumKit(context, destination ?? context.destination);
}
