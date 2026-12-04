// The adaptive conductor's brain: a pure, deterministic reducer (state, event) -> (state, effects).
// No audio, DOM, timers or React here. Wall-clock time arrives as `at` (seconds, monotonic) on every
// event; song position arrives on `tick` events and is owned by the audio engine.
import type { Checkpoint } from './checkpoints';
import { collectEvidence, matchChord, type EvidenceNote, type MatchResult } from './matcher';

export type Mode = 'jam' | 'learn' | 'adaptive';

export type MatchMode = 'chord' | 'anyHit';

export type Status =
  | 'IDLE'
  | 'READY'
  | 'PLAYING'
  | 'WAITING_FOR_CHORD'
  | 'CHORD_RECOGNIZED'
  | 'RESUMING'
  | 'PAUSED'
  | 'COMPLETED';

export const STATUSES: readonly Status[] = [
  'IDLE',
  'READY',
  'PLAYING',
  'WAITING_FOR_CHORD',
  'CHORD_RECOGNIZED',
  'RESUMING',
  'PAUSED',
  'COMPLETED',
];

/** Per-checkpoint result of the current pass. */
export type Outcome = 'onTime' | 'afterWait' | 'skipped' | 'incomplete' | 'wrong' | 'missed';

export interface AdaptiveConfig {
  /** Unmatched this long after the change -> the band waits. */
  graceSec: number;
  fadeOutSec: number;
  fadeInSec: number;
  /** Success feedback shown this long before the band resumes. */
  recognizeHoldSec: number;
  /** Notes struck this recently still count as evidence (rolled chords). */
  evidenceSec: number;
  /** Accept root + third. */
  relaxed: boolean;
  /** 'chord' = play the target triad; 'anyHit' = any freshly struck note counts (drums: no chords to play). */
  matchMode: MatchMode;
  /** Starting playback this close before a checkpoint waits immediately (count-in by playing). */
  startEpsSec: number;
}

export const DEFAULT_CONFIG: AdaptiveConfig = {
  graceSec: 0.2,
  fadeOutSec: 0.03,
  fadeInSec: 0.06,
  recognizeHoldSec: 0.15,
  evidenceSec: 0.4,
  relaxed: false,
  matchMode: 'chord',
  startEpsSec: 0.05,
};

export interface Stats {
  onTime: number;
  afterWait: number;
  skipped: number;
  incomplete: number;
  wrong: number;
  missed: number;
}

export interface AdaptiveState {
  status: Status;
  mode: Mode;
  config: AdaptiveConfig;
  checkpoints: readonly Checkpoint[];
  duration: number;
  /** Last known song position (seconds). Frozen at the checkpoint while waiting. */
  position: number;
  /** Last wall-clock time seen. */
  now: number;
  /** Index of the active (next unresolved) checkpoint; === checkpoints.length when none left. */
  cpIndex: number;
  /** Wall time the active checkpoint's window opened, or null if not open yet. */
  windowOpenedAt: number | null;
  /** Latest matcher result for the active checkpoint. */
  liveMatch: MatchResult;
  /** Last non-"none" matcher result for the active checkpoint (Learn feedback). */
  lastJudged: MatchResult;
  recognizedAt: number | null;
  resumeStartedAt: number | null;
  /** Song time the band resumes from after recognition. */
  resumeFrom: number | null;
  /** midi -> wall time struck, for keys currently held. */
  held: Readonly<Record<number, number>>;
  recent: readonly EvidenceNote[];
  outcomes: readonly (Outcome | null)[];
  stats: Stats;
  /** Shown while waiting if the MIDI device went away. */
  inputHint: string | null;
  /** Practice loop in song time; reaching `end` while playing jumps back to `start` (a new pass). */
  loop: { start: number; end: number } | null;
}

export type AdaptiveEvent =
  | { type: 'load'; checkpoints: readonly Checkpoint[]; duration: number; at: number }
  | { type: 'play'; at: number }
  | { type: 'pause'; at: number }
  | { type: 'stop'; at: number }
  | { type: 'tick'; position: number; at: number }
  | { type: 'noteOn'; midi: number; velocity: number; at: number }
  | { type: 'noteOff'; midi: number; at: number }
  | { type: 'releaseAll'; at: number }
  | { type: 'seek'; position: number; at: number }
  | { type: 'skip'; at: number }
  | { type: 'setMode'; mode: Mode; at: number }
  | { type: 'setRelaxed'; relaxed: boolean; at: number }
  | { type: 'setMatchMode'; matchMode: MatchMode; at: number }
  | { type: 'setLoop'; loop: { start: number; end: number } | null; at: number }
  | { type: 'inputDisconnected'; at: number }
  | { type: 'inputConnected'; at: number }
  | { type: 'ended'; at: number };

export type FeedbackKind = 'waiting' | 'recognized' | 'resumed' | 'hit' | 'incomplete' | 'wrong' | 'missed' | 'skipped';

export type AdaptiveEffect =
  | { type: 'playBand'; from: number; fadeInSec: number }
  /** checkpointIndex is set when the band pauses to wait for a chord, null for a user pause. */
  | { type: 'pauseBand'; fadeOutSec: number; checkpointIndex: number | null }
  | { type: 'seekBand'; to: number }
  | { type: 'stopBand' }
  | { type: 'feedback'; kind: FeedbackKind; checkpointIndex: number };

export interface Step {
  state: AdaptiveState;
  effects: AdaptiveEffect[];
}

const EPS = 0.02;
/** Loop wraps cross-fade quickly so the phrase stays in time. */
const SHORT_FADE_SEC = 0.015;
const RECENT_MAX = 32;

const ZERO_STATS: Stats = { onTime: 0, afterWait: 0, skipped: 0, incomplete: 0, wrong: 0, missed: 0 };

export function initialState(config: Partial<AdaptiveConfig> = {}, mode: Mode = 'jam'): AdaptiveState {
  return {
    status: 'IDLE',
    mode,
    config: { ...DEFAULT_CONFIG, ...config },
    checkpoints: [],
    duration: 0,
    position: 0,
    now: 0,
    cpIndex: 0,
    windowOpenedAt: null,
    liveMatch: 'none',
    lastJudged: 'none',
    recognizedAt: null,
    resumeStartedAt: null,
    resumeFrom: null,
    held: {},
    recent: [],
    outcomes: [],
    stats: ZERO_STATS,
    inputHint: null,
    loop: null,
  };
}

/** Mutable working copy used inside one reduce() call; the input state is never mutated. */
type Draft = { -readonly [K in keyof AdaptiveState]: AdaptiveState[K] };

const guided = (s: Draft) => s.mode !== 'jam';
const isRunning = (s: Draft) => s.status === 'PLAYING' || s.status === 'RESUMING';

function clearActive(s: Draft) {
  s.windowOpenedAt = null;
  s.liveMatch = 'none';
  s.lastJudged = 'none';
}

/** First unresolved checkpoint at or after `position`. */
function indexFrom(s: Draft, position: number): number {
  const cps = s.checkpoints;
  for (let k = 0; k < cps.length; k++) {
    if (cps[k]!.time >= position - EPS && s.outcomes[k] == null) return k;
  }
  return cps.length;
}

/** Seeking re-arms every checkpoint at or after the new position and drops evidence. */
function rearmFrom(s: Draft, position: number) {
  const outcomes = s.outcomes.slice();
  for (let k = 0; k < s.checkpoints.length; k++) if (s.checkpoints[k]!.time >= position - EPS) outcomes[k] = null;
  s.outcomes = outcomes;
  s.recent = [];
  s.recognizedAt = null;
  s.resumeStartedAt = null;
  s.resumeFrom = null;
}

function resolve(s: Draft, outcome: Outcome) {
  const k = s.cpIndex;
  const outcomes = s.outcomes.slice();
  outcomes[k] = outcome;
  s.outcomes = outcomes;
  s.stats = { ...s.stats, [outcome]: s.stats[outcome] + 1 };
  s.cpIndex = k + 1;
  clearActive(s);
}

function evaluate(s: Draft): MatchResult {
  const cp = s.checkpoints[s.cpIndex];
  if (!cp || s.windowOpenedAt === null || !guided(s)) {
    s.liveMatch = 'none';
    return 'none';
  }
  const evidence = collectEvidence(s.held, s.recent, s.now, s.config.evidenceSec);
  const r =
    s.config.matchMode === 'anyHit'
      ? evidence.some((n) => n.struckAt >= s.windowOpenedAt!)
        ? 'correct'
        : 'none'
      : matchChord(cp.target, evidence, { windowOpenedAt: s.windowOpenedAt, relaxed: s.config.relaxed });
  s.liveMatch = r;
  if (r !== 'none') s.lastJudged = r;
  return r;
}

function enterWaiting(s: Draft, fx: AdaptiveEffect[], bandWasPlaying: boolean) {
  const cp = s.checkpoints[s.cpIndex]!;
  if (bandWasPlaying) fx.push({ type: 'pauseBand', fadeOutSec: s.config.fadeOutSec, checkpointIndex: s.cpIndex });
  fx.push({ type: 'seekBand', to: cp.time });
  fx.push({ type: 'feedback', kind: 'waiting', checkpointIndex: s.cpIndex });
  s.status = 'WAITING_FOR_CHORD';
  s.position = cp.time;
  if (s.windowOpenedAt === null) s.windowOpenedAt = s.now;
}

function recognize(s: Draft, fx: AdaptiveEffect[]) {
  const k = s.cpIndex;
  const cp = s.checkpoints[k]!;
  resolve(s, 'afterWait');
  s.status = 'CHORD_RECOGNIZED';
  s.recognizedAt = s.now;
  s.resumeFrom = cp.time;
  s.liveMatch = 'correct';
  fx.push({ type: 'feedback', kind: 'recognized', checkpointIndex: k });
}

function startResume(s: Draft, fx: AdaptiveEffect[], from: number) {
  s.status = 'RESUMING';
  s.resumeStartedAt = s.now;
  s.position = from;
  s.recognizedAt = null;
  s.resumeFrom = null;
  fx.push({ type: 'playBand', from, fadeInSec: s.config.fadeInSec });
}

/** Begin (or continue) playback at `position`. In Adaptive, starting right at a checkpoint waits at once. */
function startPlayback(s: Draft, fx: AdaptiveEffect[], position: number) {
  s.position = position;
  clearActive(s);
  s.cpIndex = indexFrom(s, position);
  const cp = s.checkpoints[s.cpIndex];
  if (guided(s) && cp && position >= cp.windowStart - EPS) s.windowOpenedAt = s.now;
  if (s.mode === 'adaptive' && cp && cp.time - position <= s.config.startEpsSec) {
    enterWaiting(s, fx, false);
    return;
  }
  s.status = 'PLAYING';
  fx.push({ type: 'playBand', from: position, fadeInSec: s.config.fadeInSec });
}

function learnOutcome(s: Draft): 'wrong' | 'incomplete' | 'missed' {
  return s.lastJudged === 'incorrect' ? 'wrong' : s.lastJudged === 'incomplete' ? 'incomplete' : 'missed';
}

/** Checkpoint bookkeeping while the band is moving. */
function advance(s: Draft, fx: AdaptiveEffect[]) {
  if (!guided(s)) return;
  for (;;) {
    const k = s.cpIndex;
    const cp = s.checkpoints[k];
    if (!cp) return;
    // A checkpoint at (or right at) the loop end belongs to the next pass's continuation, not this one.
    if (s.loop && s.position < s.loop.end && cp.time >= s.loop.end - EPS) return;
    if (s.windowOpenedAt === null) {
      if (s.position < cp.windowStart) return;
      s.windowOpenedAt = s.now;
    }
    if (evaluate(s) === 'correct') {
      resolve(s, 'onTime');
      fx.push({ type: 'feedback', kind: 'hit', checkpointIndex: k });
      // Stop here: if the next window opened in this same step, the strike that just resolved this
      // checkpoint would count as fresh for the next one too. The next tick opens it at a later now.
      return;
    }
    if (s.mode === 'adaptive') {
      if (s.position >= cp.time + s.config.graceSec) enterWaiting(s, fx, true);
      return;
    }
    // Learn: finalise when the judging window closes; the band never stops.
    if (s.position >= cp.judgeEnd) {
      const outcome: Outcome = s.lastJudged === 'incorrect' ? 'wrong' : s.lastJudged === 'incomplete' ? 'incomplete' : 'missed';
      resolve(s, outcome);
      fx.push({ type: 'feedback', kind: outcome === 'wrong' ? 'wrong' : outcome, checkpointIndex: k });
      continue;
    }
    return;
  }
}

/**
 * Loop wrap: restart the band at the loop start (playBand also works after the transport reached the
 * song end), re-arm the loop's checkpoints and drop evidence. A wrap is a new pass.
 */
function wrapLoop(s: Draft, fx: AdaptiveEffect[], start: number) {
  rearmFrom(s, start);
  clearActive(s);
  s.status = 'PLAYING';
  s.position = start;
  s.cpIndex = indexFrom(s, start);
  fx.push({ type: 'playBand', from: start, fadeInSec: SHORT_FADE_SEC });
  const cp = s.checkpoints[s.cpIndex];
  if (guided(s) && cp && start >= cp.windowStart - EPS) s.windowOpenedAt = s.now;
}

function resetPass(s: Draft) {
  s.outcomes = s.checkpoints.map(() => null);
  s.stats = ZERO_STATS;
  s.cpIndex = 0;
  s.recent = [];
  s.recognizedAt = null;
  s.resumeStartedAt = null;
  s.resumeFrom = null;
  clearActive(s);
}

export function reduce(state: AdaptiveState, event: AdaptiveEvent): Step {
  const s: Draft = { ...state };
  const fx: AdaptiveEffect[] = [];
  if (event.at > s.now) s.now = event.at;

  switch (event.type) {
    case 'load': {
      s.checkpoints = event.checkpoints;
      s.duration = event.duration;
      s.position = 0;
      s.status = 'READY';
      s.held = {};
      resetPass(s);
      break;
    }

    case 'noteOn': {
      if (event.velocity <= 0) return reduce(state, { type: 'noteOff', midi: event.midi, at: event.at });
      s.held = { ...s.held, [event.midi]: s.now };
      const recent = s.recent.filter((n) => s.now - n.struckAt <= s.config.evidenceSec);
      recent.push({ midi: event.midi, struckAt: s.now });
      s.recent = recent.slice(-RECENT_MAX);
      s.inputHint = null;
      onNotesChanged(s, fx);
      break;
    }

    case 'noteOff': {
      if (!(event.midi in s.held)) break;
      const held = { ...s.held };
      delete held[event.midi];
      s.held = held;
      onNotesChanged(s, fx);
      break;
    }

    case 'releaseAll': {
      s.held = {};
      onNotesChanged(s, fx);
      break;
    }

    case 'inputDisconnected': {
      s.held = {};
      s.inputHint = 'MIDI device disconnected. The on-screen keys and computer keyboard still work.';
      onNotesChanged(s, fx);
      break;
    }

    case 'inputConnected': {
      s.inputHint = null;
      break;
    }

    case 'play': {
      if (s.status === 'IDLE') break;
      if (s.status === 'READY' || s.status === 'PAUSED') startPlayback(s, fx, s.position);
      else if (s.status === 'COMPLETED') {
        resetPass(s);
        startPlayback(s, fx, 0);
      }
      break;
    }

    case 'pause': {
      if (isRunning(s)) {
        fx.push({ type: 'pauseBand', fadeOutSec: s.config.fadeOutSec, checkpointIndex: null });
        s.status = 'PAUSED';
        clearActive(s);
      } else if (s.status === 'WAITING_FOR_CHORD') {
        // The band is already silent; remember we are parked at the checkpoint.
        s.status = 'PAUSED';
        clearActive(s);
      } else if (s.status === 'CHORD_RECOGNIZED') {
        s.status = 'PAUSED';
        s.position = s.resumeFrom ?? s.position;
        s.recognizedAt = null;
        s.resumeFrom = null;
        clearActive(s);
      }
      break;
    }

    case 'stop': {
      if (s.status === 'IDLE') break;
      fx.push({ type: 'stopBand' });
      s.status = 'READY';
      s.position = 0;
      resetPass(s);
      break;
    }

    case 'seek': {
      if (s.status === 'IDLE') break;
      const pos = Math.max(0, Math.min(event.position, s.duration));
      rearmFrom(s, pos);
      clearActive(s);
      if (s.status === 'PLAYING' || s.status === 'RESUMING' || s.status === 'WAITING_FOR_CHORD' || s.status === 'CHORD_RECOGNIZED') {
        const wasPlaying = isRunning(s);
        if (wasPlaying) fx.push({ type: 'pauseBand', fadeOutSec: s.config.fadeOutSec, checkpointIndex: null });
        startPlayback(s, fx, pos);
      } else {
        if (s.status === 'COMPLETED') s.status = 'PAUSED';
        s.position = pos;
        s.cpIndex = indexFrom(s, pos);
        fx.push({ type: 'seekBand', to: pos });
      }
      break;
    }

    case 'skip': {
      const k = s.cpIndex;
      const cp = s.checkpoints[k];
      if (!cp || !guided(s)) break;
      if (s.status === 'WAITING_FOR_CHORD') {
        resolve(s, 'skipped');
        fx.push({ type: 'feedback', kind: 'skipped', checkpointIndex: k });
        startResume(s, fx, cp.time);
      } else if (isRunning(s) || s.status === 'PAUSED' || s.status === 'READY') {
        resolve(s, 'skipped');
        fx.push({ type: 'feedback', kind: 'skipped', checkpointIndex: k });
      }
      break;
    }

    case 'setMode': {
      if (event.mode === s.mode) break;
      const prev = s.mode;
      s.mode = event.mode;
      if (s.status === 'WAITING_FOR_CHORD' && event.mode !== 'adaptive') {
        // Only Adaptive may hold the band. Resume from the change; Learn keeps judging this chord.
        const cp = s.checkpoints[s.cpIndex]!;
        const opened = s.windowOpenedAt;
        startResume(s, fx, cp.time);
        if (event.mode === 'learn') s.windowOpenedAt = opened;
        else clearActive(s);
      } else if (s.status === 'CHORD_RECOGNIZED' && event.mode === 'jam') {
        startResume(s, fx, s.resumeFrom ?? s.position);
      } else if (prev === 'jam' || event.mode === 'jam') {
        clearActive(s);
        s.cpIndex = indexFrom(s, s.position);
        const cp = s.checkpoints[s.cpIndex];
        if (event.mode !== 'jam' && isRunning(s) && cp && s.position >= cp.windowStart) s.windowOpenedAt = s.now;
      }
      break;
    }

    case 'setLoop': {
      const l = event.loop;
      const start = l ? Math.max(0, l.start) : 0;
      const end = l ? Math.min(l.end, s.duration || l.end) : 0;
      s.loop = l && end - start > 0.25 ? { start, end } : null;
      break;
    }

    case 'setMatchMode': {
      s.config = { ...s.config, matchMode: event.matchMode };
      s.lastJudged = 'none'; // a judgement made under the old mode no longer applies
      if (s.status === 'WAITING_FOR_CHORD' && evaluate(s) === 'correct') recognize(s, fx);
      break;
    }

    case 'setRelaxed': {
      s.config = { ...s.config, relaxed: event.relaxed };
      break;
    }

    case 'tick': {
      if (s.status === 'PLAYING' || s.status === 'RESUMING') {
        const prev = s.position;
        s.position = event.position;
        // Wrap only when playback crosses the loop end (a seek past it leaves the loop alone).
        if (s.loop && prev < s.loop.end && s.position >= s.loop.end - 1e-6) {
          wrapLoop(s, fx, s.loop.start);
          break;
        }
        if (s.status === 'RESUMING' && s.resumeStartedAt !== null && s.now - s.resumeStartedAt >= s.config.fadeInSec) {
          s.status = 'PLAYING';
          s.resumeStartedAt = null;
        }
        advance(s, fx);
      } else if (s.status === 'WAITING_FOR_CHORD') {
        // Evidence expires with time (rolled-chord window), so re-check on ticks too.
        if (evaluate(s) === 'correct') recognize(s, fx);
      } else if (s.status === 'CHORD_RECOGNIZED') {
        if (s.recognizedAt !== null && s.now - s.recognizedAt >= s.config.recognizeHoldSec) {
          const k = s.cpIndex - 1;
          fx.push({ type: 'feedback', kind: 'resumed', checkpointIndex: k });
          startResume(s, fx, s.resumeFrom ?? s.position);
        }
      }
      break;
    }

    case 'ended': {
      if (isRunning(s) && s.loop && s.position <= s.loop.end + EPS && s.loop.end >= s.duration - EPS) {
        wrapLoop(s, fx, s.loop.start); // a loop that ends at the song end wraps instead of completing
        break;
      }
      if (isRunning(s)) {
        if (s.mode === 'learn' && s.windowOpenedAt !== null && s.checkpoints[s.cpIndex]) {
          const k = s.cpIndex;
          const outcome = learnOutcome(s);
          resolve(s, outcome);
          fx.push({ type: 'feedback', kind: outcome, checkpointIndex: k });
        }
        fx.push({ type: 'stopBand' });
        s.status = 'COMPLETED';
        s.position = s.duration;
        clearActive(s);
      }
      break;
    }
  }

  return { state: s, effects: fx };
}

function onNotesChanged(s: Draft, fx: AdaptiveEffect[]) {
  if (s.status === 'WAITING_FOR_CHORD') {
    if (evaluate(s) === 'correct') recognize(s, fx);
  } else if (isRunning(s)) {
    advance(s, fx);
  }
}

/** Invariants that must hold for every reachable state (checked by property tests). */
export function stateErrors(s: AdaptiveState): string[] {
  const errs: string[] = [];
  if (!STATUSES.includes(s.status)) errs.push(`unknown status ${s.status}`);
  if (s.cpIndex < 0 || s.cpIndex > s.checkpoints.length) errs.push(`cpIndex ${s.cpIndex} out of range`);
  if (s.outcomes.length !== s.checkpoints.length) errs.push('outcomes length mismatch');
  if (s.status === 'WAITING_FOR_CHORD') {
    const cp = s.checkpoints[s.cpIndex];
    if (!cp) errs.push('waiting without an active checkpoint');
    else if (Math.abs(s.position - cp.time) > 1e-9) errs.push('waiting but position is not the checkpoint time');
    if (s.mode !== 'adaptive') errs.push('waiting outside Adaptive mode');
    if (s.windowOpenedAt === null) errs.push('waiting with a closed window');
  }
  if (s.status === 'CHORD_RECOGNIZED' && (s.resumeFrom === null || s.recognizedAt === null)) errs.push('recognized without resume point');
  if (s.position < -1e-9) errs.push('negative position');
  if (s.loop && !(s.loop.end > s.loop.start)) errs.push('empty loop');
  for (const k of Object.keys(s.held)) if (!Number.isInteger(Number(k))) errs.push('non-integer held note');
  return errs;
}
