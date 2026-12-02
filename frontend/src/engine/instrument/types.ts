// Contract for the player's instrument. It shares the band's AudioContext but has its own bus,
// so pausing the band never silences the player.

export interface Instrument {
  /** Resolves when samples (if any) are loaded. */
  load(): Promise<void>;
  noteOn(midi: number, velocity: number): void;
  noteOff(midi: number): void;
  releaseAll(): void;
  setVolume(volume: number): void;
  /** "sampled" (licensed piano samples) or "synth" fallback; shown in the status bar. */
  readonly voice: 'sampled' | 'synth';
  readonly name: string;
  dispose(): void;
}
