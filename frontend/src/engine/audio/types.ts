// Contract for the multitrack band engine (brief §7). Implemented by WebAudioEngine in engine.ts.

export interface AudioTrack {
  id: string;
  /** URL to fetch and decode (FLAC/WAV). */
  url: string;
}

export interface AudioEngine {
  loadTracks(tracks: AudioTrack[]): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  stop(): void;
  seek(seconds: number): void;
  getCurrentTime(): number;
  setTrackVolume(id: string, volume: number): void;
  setTrackMuted(id: string, muted: boolean): void;
  setTrackSolo(id: string, solo: boolean): void;
  dispose(): void;
}

/** Extra controls the conductor needs on top of the brief's interface. */
export interface BandEngine extends AudioEngine {
  readonly context: AudioContext;
  readonly duration: number;
  readonly isPlaying: boolean;
  /** Raw transport flag: true from play until pause/stop, even after the position reaches the end. */
  readonly isRunning: boolean;
  /** Start at `from` (seconds) with a band-bus fade-in. */
  playFrom(from: number, fadeInSec: number): Promise<void>;
  /** Fade the band bus out over `fadeOutSec`, then stop sources. Position freezes at call time. */
  pauseWithFade(fadeOutSec: number): void;
  /** Sum of decoded buffer bytes (float32), for the memory note in the docs. */
  decodedBytes(): number;
}
