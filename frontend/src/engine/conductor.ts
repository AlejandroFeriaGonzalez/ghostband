// The conductor: the only glue between input, the pure adaptive reducer, the audio engine and the UI.
//
//   NoteBus (MIDI, computer keyboard, on-screen keys, test injection)
//       -> piano (sounds immediately, own bus)
//       -> reducer events (noteOn/noteOff/releaseAll)
//   10 ms clock loop: position from AudioEngine (AudioContext clock) -> reducer `tick`
//   reducer effects -> AudioEngine (playFrom / pauseWithFade / seek / stop) and UI feedback
//
// The UI reads a coarse snapshot via subscribe/getSnapshot (changes only on discrete events) and
// reads the playhead position itself in requestAnimationFrame via getPosition(). React never sits
// in a timing path.
import { buildCheckpoints, DEFAULT_CHECKPOINT_OPTIONS, type Checkpoint } from './adaptive/checkpoints';
import { initialState, reduce, type AdaptiveEffect, type AdaptiveEvent, type AdaptiveState, type FeedbackKind, type Mode, type Outcome, type Stats, type Status } from './adaptive/reducer';
import type { MatchResult } from './adaptive/matcher';
import { WebAudioEngine } from './audio/engine';
import type { BandEngine } from './audio/types';
import { getSharedAudioContext, reportLatency, type LatencyHint, type LatencyReport } from './instrument/context';
import { createElectricPiano, createPiano, createSynthBass, type InstrumentSound } from './instrument/piano';
import { createDrumKit, DRUM_LABELS, drumFor } from './instrument/drums';

/** Drum name shown on a key while the player has the drums (pure data, for the UI). */
export function drumLabel(midi: number): string {
  return DRUM_LABELS[drumFor(midi)];
}

/** What the player hears: a keyboard sound, or the drum kit when they take the drums. */
export type PlayerSound = InstrumentSound | 'drums';
import type { Instrument } from './instrument/types';
import { createNoteBus, attachBlurRelease, type NoteBus } from '../services/input/bus';
import { createKeyboardInput, type KeyboardInput } from '../services/input/keyboard';
import { createWebMidiService } from '../services/midi/webmidi';
import type { MidiService, MidiStatus, NoteEvent, NoteSourceKind } from '../services/midi/types';
import type { SessionManifest } from '../manifest/types';

export interface TrackView {
  id: string;
  name: string;
  kind: string;
  volume: number;
  muted: boolean;
  solo: boolean;
  ghost: boolean;
}

export interface FeedbackView {
  kind: FeedbackKind;
  checkpointIndex: number;
  /** Increments on every feedback so the UI can retrigger animations. */
  seq: number;
}

export type LoadState = { kind: 'idle' } | { kind: 'loading' } | { kind: 'ready' } | { kind: 'error'; message: string };

export interface ConductorSnapshot {
  load: LoadState;
  status: Status;
  mode: Mode;
  relaxed: boolean;
  checkpoints: readonly Checkpoint[];
  cpIndex: number;
  /** The active checkpoint's window is open (or the band is waiting for it). */
  windowOpen: boolean;
  liveMatch: MatchResult;
  outcomes: readonly (Outcome | null)[];
  stats: Stats;
  inputHint: string | null;
  held: readonly number[];
  tracks: readonly TrackView[];
  ghostId: string | null;
  ghostGuide: number;
  feedback: FeedbackView | null;
  midi: MidiStatus;
  instrument: { name: string; voice: 'sampled' | 'synth' } | null;
  latency: LatencyReport | null;
  octave: number;
  decodedMB: number | null;
  loop: { start: number; end: number } | null;
  /** The player's current sound. */
  sound: PlayerSound;
  /** 'anyHit' while the player has the drums: any hit counts at a checkpoint. */
  matchMode: 'chord' | 'anyHit';
}

export interface ConductorOptions {
  /** URL the stem `url`s are relative to (demo: the manifest URL; uploads: the API base). */
  resolveUrl: (stemUrl: string) => string;
  latencyHint?: LatencyHint;
  /** For tests: skip Web MIDI and the computer keyboard listener. */
  attachInputs?: boolean;
}

const now = () => performance.now() / 1000;
const TICK_MS = 10;
const END_EPS = 0.01;

export class Conductor {
  private static nextId = 1;
  readonly instanceId = Conductor.nextId++;
  readonly manifest: SessionManifest;
  readonly bus: NoteBus;
  private readonly opts: ConductorOptions;
  private engine: BandEngine | null = null;
  private piano: Instrument | null = null;
  private midi: MidiService | null = null;
  private keyboard: KeyboardInput | null = null;
  private adaptive: AdaptiveState;
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<() => void>();
  private snapshot: ConductorSnapshot;
  private feedbackSeq = 0;
  private cleanups: (() => void)[] = [];
  private disposed = false;
  private trackState: TrackView[];
  private ghostId: string | null;
  private ghostGuide = 0;
  private instrumentVolume = 0.85;
  private sound: PlayerSound = 'grand';
  /** The sound the player chose, restored when they give a bass part back. */
  private chosenSound: InstrumentSound = 'grand';

  constructor(manifest: SessionManifest, opts: ConductorOptions) {
    this.manifest = manifest;
    this.opts = opts;
    this.bus = createNoteBus();
    const checkpoints = buildCheckpoints(manifest.chords, manifest.beats, {
      ...DEFAULT_CHECKPOINT_OPTIONS,
      fallbackBeatSec: manifest.tempoBpm ? 60 / manifest.tempoBpm : DEFAULT_CHECKPOINT_OPTIONS.fallbackBeatSec,
    });
    this.adaptive = reduce(initialState({}, 'jam'), { type: 'load', checkpoints, duration: manifest.durationSec, at: now() }).state;
    // The part the player usually replaces: keys in the demo, "other" (keys live there) for 4-stem uploads.
    const preferred = manifest.stems.find((s) => s.kind === 'keys' || s.kind === 'piano') ?? manifest.stems.find((s) => s.kind === 'other');
    this.ghostId = preferred?.id ?? null;
    this.trackState = manifest.stems.map((s) => ({ id: s.id, name: s.name, kind: s.kind, volume: 0.85, muted: false, solo: false, ghost: s.id === this.ghostId }));
    this.snapshot = this.buildSnapshot({ kind: 'idle' }, { kind: 'idle' }, null, null, 4, null);
  }

  // ------------------------------------------------------------------ lifecycle

  async load(): Promise<void> {
    if (this.disposed) return;
    this.setLoad({ kind: 'loading' });
    try {
      const ctx = getSharedAudioContext({ latencyHint: this.opts.latencyHint ?? 'interactive' });
      const engine = new WebAudioEngine(ctx);
      this.engine = engine;
      const piano = createPiano(ctx);
      piano.setVolume(this.instrumentVolume);
      this.piano = piano;
      this.cleanups.push(this.bus.subscribe((e) => this.onNote(e)));
      if (this.opts.attachInputs !== false) this.attachInputs();
      await Promise.all([
        engine.loadTracks(this.manifest.stems.map((s) => ({ id: s.id, url: this.opts.resolveUrl(s.url) }))),
        piano.load(),
      ]);
      if (this.disposed) return;
      this.applyMix();
      this.timer = setInterval(() => this.tick(), TICK_MS);
      this.update({
        load: { kind: 'ready' },
        instrument: { name: this.piano?.name ?? piano.name, voice: this.piano?.voice ?? piano.voice },
        latency: reportLatency(ctx),
        decodedMB: Math.round(engine.decodedBytes() / 1e5) / 10,
      });
    } catch (err) {
      this.setLoad({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }

  private attachInputs() {
    this.keyboard = createKeyboardInput(window, (e) => this.bus.emit(e), {
      onOctaveChange: (octave) => this.update({ octave }),
    });
    this.cleanups.push(() => this.keyboard?.dispose());
    this.cleanups.push(attachBlurRelease(window, this.bus));
    const midi = createWebMidiService();
    this.midi = midi;
    this.cleanups.push(midi.subscribe((e) => this.bus.emit(e)));
    this.cleanups.push(midi.onStatus((s) => this.update({ midi: s })));
    void midi.initialize().then((s) => {
      if (s.kind === 'ready') midi.connect(null);
      this.update({ midi: midi.getStatus() });
    });
    // Browsers may suspend audio until a gesture; resume on the first one so the piano sounds.
    const resume = () => {
      const ctx = this.engine?.context;
      if (ctx && ctx.state === 'suspended') void ctx.resume();
    };
    window.addEventListener('pointerdown', resume);
    window.addEventListener('keydown', resume);
    this.cleanups.push(() => {
      window.removeEventListener('pointerdown', resume);
      window.removeEventListener('keydown', resume);
    });
  }

  dispose() {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    for (const c of this.cleanups.splice(0)) c();
    this.midi?.dispose();
    this.engine?.dispose();
    this.piano?.dispose();
    this.listeners.clear();
  }

  // ------------------------------------------------------------------ store for React

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ConductorSnapshot => this.snapshot;

  /** Song position in seconds, from the audio clock. Read this in requestAnimationFrame. */
  getPosition(): number {
    return this.engine?.getCurrentTime() ?? 0;
  }

  get duration(): number {
    return this.manifest.durationSec;
  }

  get rawState(): AdaptiveState {
    return this.adaptive;
  }

  // ------------------------------------------------------------------ transport and modes

  play() {
    if (this.snapshot.load.kind !== 'ready') return;
    const ctx = this.engine?.context;
    if (ctx && ctx.state === 'suspended') void ctx.resume();
    this.dispatch({ type: 'play', at: now() });
  }
  pause() {
    this.dispatch({ type: 'pause', at: now() });
  }
  togglePlay() {
    const s = this.adaptive.status;
    if (s === 'PLAYING' || s === 'RESUMING' || s === 'WAITING_FOR_CHORD' || s === 'CHORD_RECOGNIZED') this.pause();
    else this.play();
  }
  stop() {
    this.dispatch({ type: 'stop', at: now() });
  }
  seek(seconds: number) {
    this.dispatch({ type: 'seek', position: seconds, at: now() });
  }
  skip() {
    this.dispatch({ type: 'skip', at: now() });
  }
  setMode(mode: Mode) {
    this.dispatch({ type: 'setMode', mode, at: now() });
  }
  setRelaxed(relaxed: boolean) {
    this.dispatch({ type: 'setRelaxed', relaxed, at: now() });
  }
  /** Practice loop (song seconds), or null to clear. */
  setLoop(loop: { start: number; end: number } | null) {
    this.dispatch({ type: 'setLoop', loop, at: now() });
  }

  // ------------------------------------------------------------------ mixer

  setVolume(id: string, volume: number) {
    this.patchTrack(id, { volume });
  }
  setMuted(id: string, muted: boolean) {
    this.patchTrack(id, { muted });
  }
  setSolo(id: string, solo: boolean) {
    this.patchTrack(id, { solo });
  }
  /** Turn a stem into the ghost track (the part the player plays), or clear it with null. */
  setGhost(id: string | null) {
    this.ghostId = id;
    this.trackState = this.trackState.map((t) => ({ ...t, ghost: t.id === id }));
    this.applyMix();
    this.update({});
    // Match the sound to the part: taking the bass gives you a bass; giving it back restores your choice.
    const kind = this.manifest.stems.find((s) => s.id === id)?.kind;
    const want: PlayerSound = kind === 'bass' ? 'bass' : kind === 'drums' ? 'drums' : this.chosenSound;
    if (want !== this.sound) void this.swapInstrument(want);
    // Drum parts have no chords: at each change, any hit brings the band back in.
    const matchMode = kind === 'drums' ? 'anyHit' : 'chord';
    if (matchMode !== this.adaptive.config.matchMode) this.dispatch({ type: 'setMatchMode', matchMode, at: now() });
  }
  /** Ghost guide: how much of the original player stays faintly audible (0 = silent). */
  setGhostGuide(v: number) {
    this.ghostGuide = Math.max(0, Math.min(1, v));
    this.applyMix();
    this.update({});
  }
  setInstrumentVolume(v: number) {
    this.instrumentVolume = v;
    this.piano?.setVolume(v);
  }
  /** Swap the player's sound. The old instrument releases its notes first, so nothing sticks. */
  async setInstrumentSound(sound: PlayerSound) {
    if (sound === 'grand' || sound === 'electric') this.chosenSound = sound;
    return this.swapInstrument(sound);
  }

  private async swapInstrument(sound: PlayerSound) {
    const ctx = this.engine?.context;
    if (!ctx || this.disposed) return;
    const old = this.piano;
    this.bus.releaseAll('all', 'manual', now());
    const next = sound === 'electric' ? createElectricPiano(ctx) : sound === 'bass' ? createSynthBass(ctx) : sound === 'drums' ? createDrumKit(ctx) : createPiano(ctx);
    next.setVolume(this.instrumentVolume);
    this.piano = next;
    this.sound = sound;
    this.update({ instrument: { name: next.name, voice: next.voice } });
    // Fade the old instrument out (its bus ramps over 20 ms) before freeing it, so ringing notes don't click.
    // The timer only does cleanup; it is not a timing path.
    if (old) {
      old.setVolume(0);
      setTimeout(() => old.dispose(), 60);
    }
    await next.load();
    if (this.disposed || this.piano !== next) return;
    this.update({ instrument: { name: next.name, voice: next.voice } });
  }

  private patchTrack(id: string, patch: Partial<TrackView>) {
    this.trackState = this.trackState.map((t) => (t.id === id ? { ...t, ...patch } : t));
    this.applyMix();
    this.update({});
  }

  private applyMix() {
    const e = this.engine;
    if (!e) return;
    for (const t of this.trackState) {
      e.setTrackVolume(t.id, t.ghost ? this.ghostGuide * t.volume : t.volume);
      e.setTrackMuted(t.id, t.muted);
      e.setTrackSolo(t.id, t.solo);
    }
  }

  // ------------------------------------------------------------------ MIDI

  connectMidi(id: string | null) {
    this.midi?.connect(id);
    if (this.midi) this.update({ midi: this.midi.getStatus() });
  }
  async requestMidi() {
    if (!this.midi) return;
    const s = await this.midi.initialize();
    if (s.kind === 'ready') this.midi.connect(null);
    this.update({ midi: this.midi.getStatus() });
  }
  setOctave(octave: number) {
    this.keyboard?.setOctave(octave);
  }

  // ------------------------------------------------------------------ notes

  /** On-screen keys and test injection go through the same bus as MIDI. */
  noteOn(midi: number, velocity = 96, source: NoteSourceKind = 'screen') {
    this.bus.emit({ type: 'noteOn', midi, velocity, source, at: now() });
  }
  noteOff(midi: number, source: NoteSourceKind = 'screen') {
    this.bus.emit({ type: 'noteOff', midi, source, at: now() });
  }
  releaseAll(source: NoteSourceKind | 'all' = 'all') {
    this.bus.releaseAll(source, 'manual', now());
  }

  private onNote(e: NoteEvent) {
    switch (e.type) {
      case 'noteOn':
        try {
          this.piano?.noteOn(e.midi, e.velocity);
        } finally {
          // An instrument error must never stop the band from hearing the note.
          this.dispatch({ type: 'noteOn', midi: e.midi, velocity: e.velocity, at: e.at });
        }
        break;
      case 'noteOff':
        // The same pitch may still be held on another source (e.g. MIDI and on-screen keys).
        if (this.bus.held().includes(e.midi)) break;
        this.piano?.noteOff(e.midi);
        this.dispatch({ type: 'noteOff', midi: e.midi, at: e.at });
        break;
      case 'releaseAll':
        // The bus already sent one noteOff per held note of this source, so only a device
        // disconnect needs to reach the reducer (it shows the "use the on-screen keys" hint).
        if (e.reason === 'disconnect') this.dispatch({ type: 'inputDisconnected', at: e.at });
        break;
    }
  }

  // ------------------------------------------------------------------ clock loop and effects

  private tick() {
    const e = this.engine;
    if (!e) return;
    const pos = e.getCurrentTime();
    // Tick first so a checkpoint in the last few ms is still handled, then detect the end.
    // The position clamps at the duration, so compare against it with the raw transport flag
    // (isPlaying turns false at the end, which would make the end easy to miss).
    this.dispatch({ type: 'tick', position: pos, at: now() });
    const s = this.adaptive.status;
    const after = e.getCurrentTime(); // the tick may have restarted the band (loop wrap)
    if ((s === 'PLAYING' || s === 'RESUMING') && e.isRunning && e.duration > 0 && after >= e.duration - END_EPS) {
      this.dispatch({ type: 'ended', at: now() });
    }
  }

  private dispatch(event: AdaptiveEvent) {
    const step = reduce(this.adaptive, event);
    this.adaptive = step.state;
    for (const fx of step.effects) this.apply(fx);
    this.update({});
  }

  private apply(fx: AdaptiveEffect) {
    const e = this.engine;
    switch (fx.type) {
      case 'playBand':
        void e?.playFrom(fx.from, fx.fadeInSec);
        break;
      case 'pauseBand':
        e?.pauseWithFade(fx.fadeOutSec);
        break;
      case 'seekBand':
        e?.seek(fx.to);
        break;
      case 'stopBand':
        e?.stop();
        break;
      case 'feedback':
        this.feedbackSeq++;
        this.update({ feedback: { kind: fx.kind, checkpointIndex: fx.checkpointIndex, seq: this.feedbackSeq } });
        break;
    }
  }

  // ------------------------------------------------------------------ snapshot

  private setLoad(load: LoadState) {
    this.update({ load });
  }

  private buildSnapshot(
    load: LoadState,
    midi: MidiStatus,
    instrument: ConductorSnapshot['instrument'],
    latency: LatencyReport | null,
    octave: number,
    decodedMB: number | null,
  ): ConductorSnapshot {
    const a = this.adaptive;
    return {
      load,
      status: a.status,
      mode: a.mode,
      relaxed: a.config.relaxed,
      checkpoints: a.checkpoints,
      cpIndex: a.cpIndex,
      windowOpen: a.windowOpenedAt !== null,
      liveMatch: a.liveMatch,
      outcomes: a.outcomes,
      stats: a.stats,
      inputHint: a.inputHint,
      held: this.bus.held(),
      tracks: this.trackState,
      ghostId: this.ghostId,
      ghostGuide: this.ghostGuide,
      feedback: this.snapshot?.feedback ?? null,
      midi,
      instrument,
      latency,
      octave,
      decodedMB,
      loop: a.loop,
      sound: this.sound,
      matchMode: a.config.matchMode,
    };
  }

  /** Rebuild the snapshot; notify only when something the UI shows actually changed. */
  private update(patch: Partial<ConductorSnapshot>) {
    const prev = this.snapshot;
    const next: ConductorSnapshot = {
      ...this.buildSnapshot(prev.load, prev.midi, prev.instrument, prev.latency, prev.octave, prev.decodedMB),
      feedback: prev.feedback,
      ...patch,
    };
    if (shallowEqual(prev, next)) return;
    this.snapshot = next;
    for (const l of [...this.listeners]) l();
  }
}

function shallowEqual(a: ConductorSnapshot, b: ConductorSnapshot): boolean {
  for (const k of Object.keys(b) as (keyof ConductorSnapshot)[]) {
    const x = a[k];
    const y = b[k];
    if (x === y) continue;
    if (k === 'held' && arrEq(x as number[], y as number[])) continue;
    return false;
  }
  return true;
}

function arrEq(a: readonly number[], b: readonly number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
