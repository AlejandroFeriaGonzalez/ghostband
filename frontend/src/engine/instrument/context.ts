// The ONE AudioContext shared by the band engine and the instrument (real-time rule 2).
// Created lazily on first use. The latency hint can only be set at construction, so changing it
// means: closeSharedAudioContext(), then getSharedAudioContext({ latencyHint }) and rebuild the
// engine + instrument on the new context (the conductor owns that).

export type LatencyHint = 'interactive' | 'balanced' | 'playback';

export interface SharedContextOptions {
  latencyHint?: LatencyHint;
  /** Injectable constructor for tests; defaults to globalThis.AudioContext. */
  create?: (opts: AudioContextOptions) => AudioContext;
}

export interface LatencyReport {
  /** The hint the context was created with. */
  hint: LatencyHint;
  /** ctx.baseLatency in seconds, or null if the browser does not report it. */
  baseLatency: number | null;
  /** ctx.outputLatency in seconds, or null if the browser does not report it. */
  outputLatency: number | null;
  sampleRate: number;
}

let shared: { ctx: AudioContext; hint: LatencyHint } | null = null;

/**
 * Returns the shared context, creating it on first call. If it already exists, the existing one is
 * returned even when a different hint is requested (see getSharedLatencyHint()).
 */
export function getSharedAudioContext(opts: SharedContextOptions = {}): AudioContext {
  if (shared && shared.ctx.state !== 'closed') return shared.ctx;
  const hint = opts.latencyHint ?? 'interactive';
  const create = opts.create ?? ((o: AudioContextOptions) => new AudioContext(o));
  shared = { ctx: create({ latencyHint: hint }), hint };
  return shared.ctx;
}

/** Latency hint of the live shared context, or null if none has been created. */
export function getSharedLatencyHint(): LatencyHint | null {
  return shared && shared.ctx.state !== 'closed' ? shared.hint : null;
}

export function hasSharedAudioContext(): boolean {
  return shared !== null && shared.ctx.state !== 'closed';
}

/** Close the shared context so the next getSharedAudioContext() creates a new one. */
export async function closeSharedAudioContext(): Promise<void> {
  const cur = shared;
  shared = null;
  if (cur && cur.ctx.state !== 'closed') await cur.ctx.close();
}

/** Reads the latencies the browser reports. Never invents numbers: missing values are null. */
export function reportLatency(ctx: AudioContext, hint: LatencyHint = getSharedLatencyHint() ?? 'interactive'): LatencyReport {
  return {
    hint,
    baseLatency: finiteOrNull((ctx as Partial<Pick<AudioContext, 'baseLatency'>>).baseLatency),
    outputLatency: finiteOrNull((ctx as Partial<Pick<AudioContext, 'outputLatency'>>).outputLatency),
    sampleRate: ctx.sampleRate,
  };
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
