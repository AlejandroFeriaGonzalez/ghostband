// Test helper: drives the pure reducer against a minimal model of the audio engine,
// so scenario and property tests see realistic tick positions. Used only by tests.
import { buildCheckpoints, type ChordSegmentLike } from './checkpoints';
import { initialState, reduce, type AdaptiveConfig, type AdaptiveEffect, type AdaptiveEvent, type AdaptiveState, type Mode } from './reducer';

export interface FakeBand {
  playing: boolean;
  position: number;
}

export class Harness {
  state: AdaptiveState;
  band: FakeBand = { playing: false, position: 0 };
  effects: AdaptiveEffect[] = [];
  now = 100;
  readonly duration: number;

  constructor(chords: ChordSegmentLike[], beats: number[], mode: Mode = 'adaptive', config: Partial<AdaptiveConfig> = {}) {
    this.duration = chords.length ? chords[chords.length - 1]!.end : 10;
    this.state = initialState(config, mode);
    this.send({ type: 'load', checkpoints: buildCheckpoints(chords, beats), duration: this.duration, at: this.now });
  }

  send(e: AdaptiveEvent): AdaptiveEffect[] {
    const step = reduce(this.state, e);
    this.state = step.state;
    this.effects.push(...step.effects);
    for (const fx of step.effects) this.apply(fx);
    return step.effects;
  }

  private apply(fx: AdaptiveEffect) {
    switch (fx.type) {
      case 'playBand':
        this.band = { playing: true, position: fx.from };
        break;
      case 'pauseBand':
        this.band = { ...this.band, playing: false };
        break;
      case 'seekBand':
        this.band = { ...this.band, position: fx.to };
        break;
      case 'stopBand':
        this.band = { playing: false, position: 0 };
        break;
      default:
        break;
    }
  }

  /** Advance wall time by `sec` in 10 ms ticks, moving the band if it plays. */
  advance(sec: number, step = 0.01) {
    const n = Math.round(sec / step);
    for (let i = 0; i < n; i++) {
      this.now = +(this.now + step).toFixed(6);
      if (this.band.playing) this.band.position = +(this.band.position + step).toFixed(6);
      if (this.band.playing && this.band.position >= this.duration) {
        this.band.position = this.duration;
        this.send({ type: 'ended', at: this.now });
        continue;
      }
      this.send({ type: 'tick', position: this.band.position, at: this.now });
    }
  }

  /** Advance until the band position reaches `t`, or until the band stops (e.g. it waits). */
  advanceTo(t: number) {
    let guard = 100000;
    while (this.band.position < t - 1e-9 && guard-- > 0) {
      if (!this.band.playing && this.state.status !== 'CHORD_RECOGNIZED') return;
      this.advance(0.01);
    }
  }

  play() {
    return this.send({ type: 'play', at: this.now });
  }
  /** Press play, play the first chord (Am), let the band come in, release. */
  countIn() {
    this.play();
    this.chord(AM);
    this.advance(0.25);
    this.releaseAll();
  }
  chord(midis: number[]) {
    for (const m of midis) this.send({ type: 'noteOn', midi: m, velocity: 100, at: this.now });
  }
  release(midis: number[]) {
    for (const m of midis) this.send({ type: 'noteOff', midi: m, at: this.now });
  }
  releaseAll() {
    this.send({ type: 'releaseAll', at: this.now });
  }
}

export const seg = (start: number, end: number, label: string, root: number | null, quality: 'maj' | 'min' | null, confidence = 1) => ({
  start,
  end,
  label,
  root,
  quality,
  confidence,
});

/** Am | F | C | G, two seconds each at 120 BPM, starting on beat 0. */
export const PROGRESSION = [seg(0, 2, 'Am', 9, 'min'), seg(2, 4, 'F', 5, 'maj'), seg(4, 6, 'C', 0, 'maj'), seg(6, 8, 'G', 7, 'maj')];
export const BEATS = Array.from({ length: 17 }, (_, i) => i * 0.5);

export const AM = [57, 60, 64];
export const F = [53, 57, 60];
export const C = [48, 52, 55];
export const G = [55, 59, 62];
