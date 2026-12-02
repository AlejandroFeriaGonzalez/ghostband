// Pure transport arithmetic for the band engine. The only clock is AudioContext.currentTime,
// passed in as `ctxTime`; nothing here reads timers, Date or React state (real-time rule 1).

export interface TransportState {
  /** True between a start and the next pause/stop (also true after the end is reached). */
  readonly playing: boolean;
  /** Song position (seconds) at `startedAt` when playing, or the frozen position when paused. */
  readonly offset: number;
  /** Context time (seconds) at which the sources start (or started) playing `offset`. */
  readonly startedAt: number;
  /** Song length in seconds. */
  readonly duration: number;
}

export function clamp(x: number, lo: number, hi: number): number {
  if (Number.isNaN(x)) return lo;
  // `<=` so that -0 normalises to `lo` (+0).
  return x <= lo ? lo : x >= hi ? hi : x;
}

export function initialTransport(duration = 0): TransportState {
  return { playing: false, offset: 0, startedAt: 0, duration: Math.max(0, duration) };
}

/**
 * Song position at context time `ctxTime`.
 * While playing: offset + elapsed, clamped to [0, duration]. Before the scheduled start (inside the
 * lookahead window) elapsed is treated as 0, so the position holds at `offset` instead of briefly
 * jumping backwards (that would re-cross a checkpoint the band just resumed from).
 */
export function positionAt(state: TransportState, ctxTime: number): number {
  if (!state.playing) return state.offset;
  const elapsed = Math.max(0, ctxTime - state.startedAt);
  return clamp(state.offset + elapsed, 0, state.duration);
}

/** True when playing and the position has reached the end of the song. */
export function hasEnded(state: TransportState, ctxTime: number): boolean {
  return state.playing && state.duration > 0 && positionAt(state, ctxTime) >= state.duration;
}

/** Start playing `from` (clamped) at context time `ctxTime + lookahead`. */
export function startAt(state: TransportState, ctxTime: number, from: number, lookahead: number): TransportState {
  return {
    ...state,
    playing: true,
    offset: clamp(from, 0, state.duration),
    startedAt: ctxTime + Math.max(0, lookahead),
  };
}

/** Freeze the position read at `ctxTime`. Pausing while paused is a no-op. */
export function pauseAt(state: TransportState, ctxTime: number): TransportState {
  if (!state.playing) return state;
  return { ...state, playing: false, offset: positionAt(state, ctxTime), startedAt: 0 };
}

/**
 * Move to `t` (clamped to [0, duration]). While playing, the new sources start at
 * `ctxTime + lookahead`; while paused only the frozen offset changes.
 */
export function seekTo(state: TransportState, ctxTime: number, t: number, lookahead = 0): TransportState {
  const offset = clamp(t, 0, state.duration);
  if (!state.playing) return { ...state, offset };
  return { ...state, offset, startedAt: ctxTime + Math.max(0, lookahead) };
}

/** Pause and rewind to 0. */
export function stopAt(state: TransportState): TransportState {
  return { ...state, playing: false, offset: 0, startedAt: 0 };
}
