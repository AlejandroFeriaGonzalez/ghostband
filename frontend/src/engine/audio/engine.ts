// WebAudioEngine: the synced multitrack band (brief section 7, real-time rules 1-4).
//
// Graph:   AudioBufferSourceNode (fresh per play) -> track GainNode -> band bus GainNode -> destination
// Clock:   song position = transport.positionAt(state, context.currentTime). No timers, no Date.
// Starts:  every play/resume/seek creates fresh source nodes for ALL tracks, started with one `when`
//          and one `offset`. Source nodes are never reused or restarted.
// Clicks:  pause/seek ramp the band bus to 0 before sources stop; starts ramp it up from 0.

import type { AudioTrack, BandEngine } from './types';
import { effectiveGains, type MixTrack } from './mixing';
import { hasEnded, initialTransport, pauseAt, positionAt, seekTo, startAt, stopAt, type TransportState } from './transport';

/** Minimal fetch shape so tests can inject a fake. */
export type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

export type TrackLoadErrorCode = 'fetch' | 'decode' | 'mismatch';

export class TrackLoadError extends Error {
  readonly code: TrackLoadErrorCode;
  readonly trackId: string;
  constructor(code: TrackLoadErrorCode, trackId: string, message: string) {
    super(message);
    this.name = 'TrackLoadError';
    this.code = code;
    this.trackId = trackId;
  }
}

/** Scheduling lookahead: all sources start together at currentTime + LOOKAHEAD. */
export const LOOKAHEAD_SEC = 0.03;
/** Default pause fade-out (real-time rule 4: about 30 ms). */
export const PAUSE_FADE_SEC = 0.03;
/** Fade used for seeks and for the default play() fade-in. */
export const SHORT_FADE_SEC = 0.015;
/** Never ramp faster than this, so a 0 fade still does not click. */
const MIN_FADE_SEC = 0.005;
/** Time constant for mixer gain changes (setTargetAtTime). */
const MIX_TIME_CONSTANT = 0.015;

interface LoadedTrack {
  id: string;
  buffer: AudioBuffer;
  gain: GainNode;
}

export class WebAudioEngine implements BandEngine {
  readonly context: AudioContext;
  private readonly fetchFn: FetchLike;
  private readonly bus: GainNode;
  private tracks: LoadedTrack[] = [];
  private readonly mix = new Map<string, MixTrack>();
  private state: TransportState = initialTransport(0);
  /** Sources of the current run; replaced (never restarted) on every start. */
  private sources: AudioBufferSourceNode[] = [];
  /** Context time at which the most recently retired sources stop; new starts are scheduled after it. */
  private pendingStopAt = Number.NEGATIVE_INFINITY;
  /** Bumped by pause/stop/dispose so a play() waiting on context.resume() can be cancelled. */
  private opToken = 0;
  private loadToken = 0;
  private disposed = false;
  /** Sources (current and retired) whose 'ended' event has not fired yet. */
  private readonly live = new Set<AudioBufferSourceNode>();
  private endWaiters: { pending: Set<AudioBufferSourceNode>; fn: () => void }[] = [];

  constructor(context: AudioContext, fetchFn?: FetchLike) {
    this.context = context;
    this.fetchFn = fetchFn ?? ((url) => fetch(url));
    this.bus = context.createGain();
    this.bus.gain.value = 0;
    this.bus.connect(context.destination);
  }

  get duration(): number {
    return this.state.duration;
  }

  get isRunning(): boolean {
    return this.state.playing;
  }

  get isPlaying(): boolean {
    return this.state.playing && !hasEnded(this.state, this.context.currentTime);
  }

  getCurrentTime(): number {
    return positionAt(this.state, this.context.currentTime);
  }

  // ---------------------------------------------------------------- loading

  async loadTracks(tracks: AudioTrack[]): Promise<void> {
    if (this.disposed) throw new Error('WebAudioEngine is disposed');
    const token = ++this.loadToken;
    this.teardownTracks();

    const decoded = await Promise.all(tracks.map((t) => this.fetchAndDecode(t)));
    if (token !== this.loadToken || this.disposed) return; // superseded by a newer load

    const first = decoded[0];
    if (first) {
      for (const d of decoded) {
        if (d.buffer.length !== first.buffer.length || d.buffer.sampleRate !== first.buffer.sampleRate) {
          throw new TrackLoadError(
            'mismatch',
            d.id,
            `Track "${d.id}" does not match track "${first.id}": ${d.buffer.length} samples at ${d.buffer.sampleRate} Hz ` +
              `vs ${first.buffer.length} samples at ${first.buffer.sampleRate} Hz. All stems must have the same length and sample rate.`,
          );
        }
      }
    }

    // Keep mixer settings made before/while loading for ids that still exist; drop the rest.
    const ids = new Set(decoded.map((d) => d.id));
    for (const id of [...this.mix.keys()]) if (!ids.has(id)) this.mix.delete(id);
    for (const d of decoded) if (!this.mix.has(d.id)) this.mix.set(d.id, { id: d.id, volume: 1, muted: false, solo: false });

    const gains = effectiveGains([...this.mix.values()]);
    this.tracks = decoded.map((d) => {
      const gain = this.context.createGain();
      gain.gain.value = gains[d.id] ?? 0;
      gain.connect(this.bus);
      return { id: d.id, buffer: d.buffer, gain };
    });
    this.state = initialTransport(first ? first.buffer.duration : 0);
  }

  private async fetchAndDecode(track: AudioTrack): Promise<{ id: string; buffer: AudioBuffer }> {
    let data: ArrayBuffer;
    try {
      const res = await this.fetchFn(track.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.arrayBuffer();
    } catch (err) {
      throw new TrackLoadError('fetch', track.id, `Could not load track "${track.id}" from ${track.url}: ${errorText(err)}`);
    }
    try {
      return { id: track.id, buffer: await this.context.decodeAudioData(data) };
    } catch (err) {
      throw new TrackLoadError('decode', track.id, `Could not decode track "${track.id}": ${errorText(err)}`);
    }
  }

  /** Stop playback and disconnect the previous session's nodes. */
  private teardownTracks(): void {
    this.opToken++;
    const old = this.tracks;
    if (this.state.playing) this.retireSources(PAUSE_FADE_SEC);
    this.tracks = [];
    this.state = initialTransport(0);
    // Disconnecting while a fade-out (this one or a pause just before) is still running would
    // click; wait until every source that has not ended yet is done.
    this.afterSourcesEnd(() => {
      for (const t of old) t.gain.disconnect();
    });
  }

  /** Run `fn` once every currently live source has ended (immediately if none, or if the clock is not running). */
  private afterSourcesEnd(fn: () => void): void {
    if (this.live.size === 0 || this.context.state !== 'running') {
      fn();
      return;
    }
    this.endWaiters.push({ pending: new Set(this.live), fn });
  }

  private sourceEnded(src: AudioBufferSourceNode): void {
    this.live.delete(src);
    src.disconnect();
    this.endWaiters = this.endWaiters.filter((w) => {
      w.pending.delete(src);
      if (w.pending.size > 0) return true;
      w.fn();
      return false;
    });
  }

  // ---------------------------------------------------------------- transport

  play(): Promise<void> {
    // Resume from the frozen offset; at (or past) the end, start again from 0.
    return this.begin(() => {
      const ended = this.state.playing ? hasEnded(this.state, this.context.currentTime) : this.state.offset >= this.state.duration;
      return ended ? 0 : this.state.offset;
    }, SHORT_FADE_SEC, true);
  }

  playFrom(from: number, fadeInSec: number): Promise<void> {
    return this.begin(() => from, fadeInSec, false);
  }

  private async begin(from: () => number, fadeInSec: number, skipIfPlaying: boolean): Promise<void> {
    if (this.disposed || this.tracks.length === 0) return;
    const token = ++this.opToken;
    if (this.context.state === 'suspended') await this.context.resume();
    if (token !== this.opToken || this.disposed || this.tracks.length === 0) return; // paused/stopped meanwhile
    if (skipIfPlaying && this.isPlaying) return;
    if (this.state.playing) this.retireSources(SHORT_FADE_SEC);
    this.startSources(from(), fadeInSec);
  }

  pause(): void {
    this.pauseWithFade(PAUSE_FADE_SEC);
  }

  pauseWithFade(fadeOutSec: number): void {
    this.opToken++;
    if (this.disposed || !this.state.playing) return;
    // Position freezes at call time; the audio fades out over the next fadeOutSec.
    this.state = pauseAt(this.state, this.context.currentTime);
    this.retireSources(fadeOutSec);
  }

  stop(): void {
    this.pauseWithFade(PAUSE_FADE_SEC);
    this.state = stopAt(this.state);
  }

  seek(seconds: number): void {
    if (this.disposed) return;
    this.opToken++; // a pending async start must not override this seek
    const now = this.context.currentTime;
    if (this.isPlaying) {
      this.retireSources(SHORT_FADE_SEC);
      this.startSources(seconds, SHORT_FADE_SEC);
    } else {
      // Paused (or ran off the end): just move the frozen offset.
      this.state = seekTo(pauseAt(this.state, now), now, seconds);
    }
  }

  /** Create fresh sources for every track, all with the same `when` and `offset`; fade the bus in. */
  private startSources(from: number, fadeInSec: number): void {
    const now = this.context.currentTime;
    // Start strictly after any pending fade-out so the ramps never overlap.
    const when = Math.max(now + LOOKAHEAD_SEC, this.pendingStopAt + 0.001);
    this.state = startAt(this.state, now, from, when - now);
    const offset = this.state.offset;

    const g = this.bus.gain;
    g.cancelScheduledValues(when);
    g.setValueAtTime(0, when);
    g.linearRampToValueAtTime(1, when + Math.max(MIN_FADE_SEC, fadeInSec));

    this.sources = this.tracks.map((t) => {
      const src = this.context.createBufferSource();
      src.buffer = t.buffer;
      src.connect(t.gain);
      src.onended = () => this.sourceEnded(src);
      this.live.add(src);
      src.start(when, offset);
      return src;
    });
  }

  /** Ramp the bus to 0 from now and stop the current sources when the ramp ends. Returns the stop time. */
  private retireSources(fadeOutSec: number): number {
    const now = this.context.currentTime;
    const end = now + Math.max(MIN_FADE_SEC, fadeOutSec);
    const g = this.bus.gain;
    // Hold the current (possibly mid-ramp) value, then ramp down: no jump, no click.
    if (typeof g.cancelAndHoldAtTime === 'function') {
      g.cancelAndHoldAtTime(now);
    } else {
      const v = g.value;
      g.cancelScheduledValues(now);
      g.setValueAtTime(v, now);
    }
    g.linearRampToValueAtTime(0, end);
    for (const src of this.sources) {
      try {
        src.stop(end);
      } catch {
        // Already stopped; nothing to do.
      }
    }
    this.sources = [];
    this.pendingStopAt = end;
    return end;
  }

  // ---------------------------------------------------------------- mixer

  setTrackVolume(id: string, volume: number): void {
    this.updateMix(id, { volume });
  }

  setTrackMuted(id: string, muted: boolean): void {
    this.updateMix(id, { muted });
  }

  setTrackSolo(id: string, solo: boolean): void {
    this.updateMix(id, { solo });
  }

  private updateMix(id: string, patch: Partial<Omit<MixTrack, 'id'>>): void {
    if (this.disposed) return;
    const cur = this.mix.get(id) ?? { id, volume: 1, muted: false, solo: false };
    this.mix.set(id, { ...cur, ...patch });
    const gains = effectiveGains([...this.mix.values()]);
    const now = this.context.currentTime;
    for (const t of this.tracks) t.gain.gain.setTargetAtTime(gains[t.id] ?? 0, now, MIX_TIME_CONSTANT);
  }

  // ---------------------------------------------------------------- misc

  decodedBytes(): number {
    let sum = 0;
    for (const t of this.tracks) sum += t.buffer.length * t.buffer.numberOfChannels * 4;
    return sum;
  }

  /** Stops everything and disconnects this engine's nodes. The shared context is NOT closed. */
  dispose(): void {
    if (this.disposed) return;
    this.opToken++;
    this.loadToken++;
    const old = this.tracks;
    // Short fade (never a hard stop at full gain), then disconnect once the sources have ended.
    if (this.state.playing) this.retireSources(MIN_FADE_SEC);
    this.disposed = true;
    this.tracks = [];
    this.state = initialTransport(0);
    this.afterSourcesEnd(() => {
      for (const t of old) t.gain.disconnect();
      this.bus.disconnect();
    });
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
