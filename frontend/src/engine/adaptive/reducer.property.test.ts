// Property-based tests for the adaptive state machine (spec: .kiro/specs/adaptive-engine, R3/R6).
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { collectEvidence, matchChord } from './matcher';
import { stateErrors, type AdaptiveEvent, type AdaptiveState, type Mode } from './reducer';
import { BEATS, Harness, PROGRESSION, seg } from './testkit';

type Action =
  | { k: 'advance'; sec: number }
  | { k: 'noteOn'; midi: number }
  | { k: 'noteOff'; midi: number }
  | { k: 'releaseAll' }
  | { k: 'playTarget' }
  | { k: 'play' }
  | { k: 'pause' }
  | { k: 'stop' }
  | { k: 'seek'; pos: number }
  | { k: 'skip' }
  | { k: 'mode'; mode: Mode }
  | { k: 'disconnect' }
  | { k: 'loop'; start: number; len: number }
  | { k: 'noLoop' }
  | { k: 'matchMode'; matchMode: 'chord' | 'anyHit' };

const actionArb: fc.Arbitrary<Action> = fc.oneof(
  { weight: 6, arbitrary: fc.double({ min: 0.01, max: 1.5, noNaN: true }).map((sec) => ({ k: 'advance', sec }) as Action) },
  { weight: 1, arbitrary: fc.double({ min: 3, max: 9, noNaN: true }).map((sec) => ({ k: 'advance', sec }) as Action) },
  { weight: 3, arbitrary: fc.integer({ min: 48, max: 72 }).map((midi) => ({ k: 'noteOn', midi }) as Action) },
  { weight: 2, arbitrary: fc.integer({ min: 48, max: 72 }).map((midi) => ({ k: 'noteOff', midi }) as Action) },
  { weight: 2, arbitrary: fc.constant({ k: 'releaseAll' } as Action) },
  { weight: 3, arbitrary: fc.constant({ k: 'playTarget' } as Action) },
  { weight: 2, arbitrary: fc.constant({ k: 'play' } as Action) },
  { weight: 1, arbitrary: fc.constant({ k: 'pause' } as Action) },
  { weight: 1, arbitrary: fc.constant({ k: 'stop' } as Action) },
  { weight: 1, arbitrary: fc.double({ min: 0, max: 8, noNaN: true }).map((pos) => ({ k: 'seek', pos }) as Action) },
  { weight: 1, arbitrary: fc.constant({ k: 'skip' } as Action) },
  { weight: 1, arbitrary: fc.constantFrom<Mode>('jam', 'learn', 'adaptive').map((mode) => ({ k: 'mode', mode }) as Action) },
  { weight: 1, arbitrary: fc.constant({ k: 'disconnect' } as Action) },
  { weight: 1, arbitrary: fc.tuple(fc.double({ min: 0, max: 6, noNaN: true }), fc.double({ min: 0.3, max: 4, noNaN: true })).map(([start, len]) => ({ k: 'loop', start, len }) as Action) },
  { weight: 1, arbitrary: fc.constant({ k: 'noLoop' } as Action) },
  { weight: 1, arbitrary: fc.constantFrom<'chord' | 'anyHit'>('chord', 'anyHit').map((matchMode) => ({ k: 'matchMode', matchMode }) as Action) },
);

const SESSIONS = [
  PROGRESSION,
  [seg(0, 2, 'C', 0, 'maj'), seg(2, 4, 'Am', 9, 'min'), seg(4, 5, 'N', null, null), seg(5, 7, 'Am', 9, 'min'), seg(7, 8, 'E', 4, 'maj', 0.3)],
];

interface Transition {
  before: AdaptiveState;
  event: AdaptiveEvent;
  after: AdaptiveState;
  effects: ReturnType<Harness['send']>;
}

/** Runs actions through the harness and records every reducer transition. */
function run(actions: Action[], sessionIdx: number, mode: Mode) {
  const h = new Harness(SESSIONS[sessionIdx]!, BEATS, mode);
  const log: Transition[] = [];
  const origSend = h.send.bind(h);
  h.send = (e: AdaptiveEvent) => {
    const before = h.state;
    const effects = origSend(e);
    log.push({ before, event: e, after: h.state, effects });
    return effects;
  };
  for (const a of actions) {
    const at = h.now;
    switch (a.k) {
      case 'advance':
        h.advance(Math.round(a.sec * 100) / 100);
        break;
      case 'noteOn':
        h.send({ type: 'noteOn', midi: a.midi, velocity: 90, at });
        break;
      case 'noteOff':
        h.send({ type: 'noteOff', midi: a.midi, at });
        break;
      case 'releaseAll':
        h.releaseAll();
        break;
      case 'playTarget': {
        const cp = h.state.checkpoints[h.state.cpIndex];
        if (cp) h.chord([48 + cp.target.root, 60 + cp.target.third, 72 + cp.target.fifth]);
        break;
      }
      case 'play':
        h.play();
        break;
      case 'pause':
        h.send({ type: 'pause', at });
        break;
      case 'stop':
        h.send({ type: 'stop', at });
        break;
      case 'seek':
        h.send({ type: 'seek', position: a.pos, at });
        break;
      case 'skip':
        h.send({ type: 'skip', at });
        break;
      case 'mode':
        h.send({ type: 'setMode', mode: a.mode, at });
        break;
      case 'disconnect':
        h.send({ type: 'inputDisconnected', at });
        break;
      case 'loop':
        h.send({ type: 'setLoop', loop: { start: a.start, end: a.start + a.len }, at });
        break;
      case 'noLoop':
        h.send({ type: 'setLoop', loop: null, at });
        break;
      case 'matchMode':
        h.send({ type: 'setMatchMode', matchMode: a.matchMode, at });
        break;
    }
  }
  return { h, log };
}

const scenarioArb = fc.record({
  actions: fc.array(actionArb, { minLength: 1, maxLength: 80 }),
  session: fc.integer({ min: 0, max: SESSIONS.length - 1 }),
  mode: fc.constantFrom<Mode>('jam', 'learn', 'adaptive'),
});

describe('adaptive reducer (properties)', () => {
  it('P6: random event sequences never produce an invalid state', () => {
    fc.assert(
      fc.property(scenarioArb, ({ actions, session, mode }) => {
        const { log } = run(actions, session, mode);
        for (const t of log) expect(stateErrors(t.after), `after ${t.event.type}`).toEqual([]);
      }),
      { numRuns: 300 },
    );
  });

  it('P7: the band never leaves WAITING_FOR_CHORD without a correct match, a skip, a seek, a pause, a stop or a mode change', () => {
    fc.assert(
      fc.property(scenarioArb, ({ actions, session, mode }) => {
        const { log } = run(actions, session, mode);
        for (const t of log) {
          if (t.before.status !== 'WAITING_FOR_CHORD' || t.after.status === 'WAITING_FOR_CHORD') continue;
          const allowedByUser = ['skip', 'seek', 'pause', 'stop', 'setMode'].includes(t.event.type);
          if (allowedByUser) continue;
          // Otherwise it must be recognition, backed by an independent matcher check.
          expect(t.after.status).toBe('CHORD_RECOGNIZED');
          const cp = t.before.checkpoints[t.before.cpIndex]!;
          const ev = collectEvidence(t.after.held, t.after.recent, t.after.now, t.after.config.evidenceSec);
          if (t.after.config.matchMode === 'anyHit') expect(ev.some((n) => n.struckAt >= t.before.windowOpenedAt!)).toBe(true);
          else expect(matchChord(cp.target, ev, { windowOpenedAt: t.before.windowOpenedAt!, relaxed: false })).toBe('correct');
          expect(t.effects.some((e) => e.type === 'playBand')).toBe(false);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('P8: a checkpoint causes at most one pause per pass', () => {
    fc.assert(
      fc.property(scenarioArb, ({ actions, session, mode }) => {
        const { log } = run(actions, session, mode);
        let pauses = new Map<number, number>();
        for (const t of log) {
          // A new pass starts when the user seeks, stops or restarts from the end.
          const loopWrap = t.event.type === 'tick' && !!t.before.loop && t.before.position < t.before.loop.end && t.event.position >= t.before.loop.end - 1e-6;
          if (loopWrap || t.event.type === 'seek' || t.event.type === 'stop' || t.event.type === 'load' || (t.event.type === 'play' && t.before.status === 'COMPLETED')) pauses = new Map();
          for (const e of t.effects) {
            if (e.type === 'pauseBand' && e.checkpointIndex !== null) {
              const n = (pauses.get(e.checkpointIndex) ?? 0) + 1;
              pauses.set(e.checkpointIndex, n);
              expect(n, `checkpoint ${e.checkpointIndex}`).toBe(1);
            }
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it('P9: after a wait, the band resumes exactly at the checkpoint time', () => {
    fc.assert(
      fc.property(scenarioArb, ({ actions, session, mode }) => {
        const { log } = run(actions, session, mode);
        for (const t of log) {
          // A user seek moves playback elsewhere on purpose, so only automatic resumes are checked.
          const fromWait = t.event.type !== 'seek' && (t.before.status === 'CHORD_RECOGNIZED' || t.before.status === 'WAITING_FOR_CHORD');
          const play = t.effects.find((e) => e.type === 'playBand');
          if (!fromWait || !play || play.type !== 'playBand') continue;
          const expected = t.before.status === 'CHORD_RECOGNIZED' ? t.before.resumeFrom : t.before.checkpoints[t.before.cpIndex]!.time;
          expect(play.from).toBe(expected);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('generator sanity: random scenarios do reach waiting, recognition and resume', () => {
    const seen = new Set<string>();
    fc.assert(
      fc.property(scenarioArb, ({ actions, session, mode }) => {
        // Loops can keep a pass from ever ending, so leave them out of this reachability check.
        for (const t of run(actions.filter((a) => a.k !== 'loop'), session, mode).log) seen.add(t.after.status);
      }),
      { numRuns: 1000, seed: 42 },
    );
    for (const s of ['WAITING_FOR_CHORD', 'CHORD_RECOGNIZED', 'RESUMING', 'PAUSED', 'COMPLETED']) expect(seen).toContain(s);
  });

  it('P10: Jam and Learn never pause the band for a chord', () => {
    fc.assert(
      fc.property(fc.array(actionArb.filter((a) => a.k !== 'mode'), { maxLength: 80 }), fc.constantFrom<Mode>('jam', 'learn'), fc.integer({ min: 0, max: 1 }), (actions, mode, session) => {
        const { log } = run(actions, session, mode);
        for (const t of log) for (const e of t.effects) if (e.type === 'pauseBand') expect(e.checkpointIndex).toBeNull();
      }),
      { numRuns: 200 },
    );
  });
});
