# Design Document

## Overview

The adaptive engine splits into three pure modules and one glue class:

- `matcher.ts`: `collectEvidence` and `matchChord`, pitch-class logic only.
- `checkpoints.ts`: `buildCheckpoints` turns the manifest's chord segments and beat grid into checkpoints.
- `reducer.ts`: `reduce(state, event) -> {state, effects}`, the state machine for all three modes, plus `stateErrors(state)` (the invariants the property tests check).
- `conductor.ts`: subscribes to the `NoteBus`, ticks the reducer from the audio clock, applies effects to `WebAudioEngine`, and publishes a snapshot store for React.

Learn and Adaptive are one feature: the only difference is that `advance()` in the reducer may call `enterWaiting()` when `mode === 'adaptive'`. Timing constants live in `DEFAULT_CONFIG` and `DEFAULT_CHECKPOINT_OPTIONS` and are recorded in `docs/DECISIONS.md`: window one beat early, grace 200 ms, fade out 30 ms, recognition hold 150 ms, fade in 60 ms, evidence 400 ms, minimum confidence 0.5, start epsilon 50 ms.

## Architecture

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> READY: load
  READY --> PLAYING: play
  READY --> WAITING_FOR_CHORD: play at a checkpoint (Adaptive count-in)
  PLAYING --> WAITING_FOR_CHORD: tick past change + 200 ms, unmatched (Adaptive)
  WAITING_FOR_CHORD --> CHORD_RECOGNIZED: correct match
  CHORD_RECOGNIZED --> RESUMING: tick after 150 ms hold
  WAITING_FOR_CHORD --> RESUMING: skip / switch to Learn or Jam
  RESUMING --> PLAYING: tick after 60 ms fade-in
  PLAYING --> PAUSED: pause
  RESUMING --> PAUSED: pause
  WAITING_FOR_CHORD --> PAUSED: pause
  CHORD_RECOGNIZED --> PAUSED: pause
  PAUSED --> PLAYING: play
  PAUSED --> WAITING_FOR_CHORD: play at a checkpoint (Adaptive)
  PLAYING --> COMPLETED: ended
  RESUMING --> COMPLETED: ended
  COMPLETED --> PLAYING: play (new pass from 0)
  PLAYING --> READY: stop
  WAITING_FOR_CHORD --> READY: stop
```

```mermaid
sequenceDiagram
  participant Clock as setInterval 10 ms
  participant C as Conductor
  participant R as reduce()
  participant E as WebAudioEngine
  participant P as Piano
  Clock->>C: tick()
  C->>E: getCurrentTime() (AudioContext clock)
  C->>R: {type: tick, position, at}
  R-->>C: effects [pauseBand 30 ms, seekBand change, feedback waiting]
  C->>E: pauseWithFade(0.03); seek(change)
  Note over P: NoteBus noteOn -> piano first, then reducer
  C->>R: {type: noteOn, ...} (correct chord)
  R-->>C: feedback recognized
  Clock->>C: tick() after 150 ms
  R-->>C: playBand(from = change, fadeIn 0.06)
  C->>E: playFrom(change, 0.06)
```

## Components and Interfaces

### `matcher.ts`

```ts
type MatchResult = 'none' | 'incomplete' | 'correct' | 'incorrect';
interface ChordTarget { root: number; third: number; fifth: number }
interface EvidenceNote { midi: number; struckAt: number }
collectEvidence(held: Record<number, number>, recent: EvidenceNote[], now: number, evidenceSec: number): EvidenceNote[]
matchChord(target: ChordTarget, evidence: EvidenceNote[], opts: { windowOpenedAt: number; relaxed: boolean }): MatchResult
```

Order of checks: empty → `none`; no fresh note → `none`; any foreign pitch class → `incorrect`; all required pitch classes present → `correct`; otherwise `incomplete`.

### `checkpoints.ts`

`isSupported(seg, minConfidence)`, `beatLengthAt(beats, t, fallback)` (beat lengths outside 0.15 to 3 s fall back to the tempo), `toTarget(root, quality)`, `buildCheckpoints(chords, beats, opts)`. The conductor passes `fallbackBeatSec = 60 / tempoBpm`.

### `reducer.ts`

- Events: `load`, `play`, `pause`, `stop`, `tick`, `noteOn`, `noteOff`, `releaseAll`, `seek`, `skip`, `setMode`, `setRelaxed`, `inputDisconnected`, `inputConnected`, `ended`; every event carries `at` (wall seconds).
- Effects: `playBand {from, fadeInSec}`, `pauseBand {fadeOutSec, checkpointIndex | null}` (`null` for a user pause), `seekBand {to}`, `stopBand`, `feedback {kind, checkpointIndex}` with kinds `waiting`, `recognized`, `resumed`, `hit`, `incomplete`, `wrong`, `missed`, `skipped`.
- Internal steps: `startPlayback`, `advance` (checkpoint bookkeeping while moving), `enterWaiting`, `recognize`, `startResume`, `resolve`, `rearmFrom` (seek), `resetPass`.
- `stateErrors(state): string[]` lists invariant violations; empty means valid.

### `conductor.ts`

- Builds checkpoints from the manifest, starts the reducer in Jam, picks the default ghost stem.
- `load()`: shared context, `WebAudioEngine`, `createPiano`, input attachment (keyboard, blur release, Web MIDI connected to all inputs), parallel stem and sample loading, then the 10 ms tick loop.
- `onNote`: piano first, then the reducer. A note-off for a pitch still held on another source is not forwarded. A `releaseAll` with reason `disconnect` becomes `inputDisconnected`.
- `tick()`: dispatches `tick` with `engine.getCurrentTime()`, then `ended` if the raw transport is running and the position is within 10 ms of the end (fix for an engine-reviewer finding, recorded in `docs/DECISIONS.md`).
- Store: `subscribe` / `getSnapshot` (changes only on discrete events) and `getPosition()` for `requestAnimationFrame` readers.

### `ui/debugHandle.ts`

`installDebugHandle(conductor)` sets `window.__ghostband` (`state`, `noteOn`, `noteOff`, `chord`, `releaseAll`, `play`, `pause`, `seek`, `skip`, `setMode`, `simulateDisconnect`, `checkpoints`) unless `import.meta.env.PROD && MODE === 'production'`. The Playwright build uses `vite build --mode test`, so the handle is present there.

## Data Models

```ts
interface Checkpoint { chordIndex: number; label: string; time: number; windowStart: number; judgeEnd: number; target: ChordTarget }
interface AdaptiveState {
  status: Status; mode: 'jam' | 'learn' | 'adaptive'; config: AdaptiveConfig;
  checkpoints: readonly Checkpoint[]; duration: number; position: number; now: number;
  cpIndex: number; windowOpenedAt: number | null; liveMatch: MatchResult; lastJudged: MatchResult;
  recognizedAt: number | null; resumeStartedAt: number | null; resumeFrom: number | null;
  held: Record<number, number>; recent: EvidenceNote[];
  outcomes: (Outcome | null)[]; stats: Stats; inputHint: string | null;
}
```

## Correctness Properties

Property 1: Octave invariance
*For any* target triad and any evidence, shifting any note by whole octaves does not change the match result.
**Validates: Requirements 1.1**

Property 2: Order and duplicate invariance
*For any* target and evidence, reordering the notes (inversions) or duplicating notes does not change the match result.
**Validates: Requirements 1.1**

Property 3: Foreign pitch classes are never correct
*For any* target and any evidence containing a pitch class outside the target, the result is not `correct`.
**Validates: Requirements 1.4**

Property 4: Any full voicing is correct
*For any* target and any octaves for its root, third and fifth, freshly struck, the result is `correct`.
**Validates: Requirements 1.3**

Property 5: Stale evidence is none
*For any* target and any evidence struck entirely before the window opened, the result is `none`.
**Validates: Requirements 1.6**

Property 6: No invalid states
*For any* random sequence of up to 80 events (time advances, notes, releases, target chords, play, pause, stop, seek, skip, mode changes, disconnects) in any starting mode on either test session, every reached state passes `stateErrors`.
**Validates: Requirements 6.1, 6.3**

Property 7: Waiting ends only for a reason
*For any* random event sequence, every transition out of `WAITING_FOR_CHORD` is caused by skip, seek, pause, stop or a mode change, or goes to `CHORD_RECOGNIZED` with an independent matcher check returning `correct` and without a `playBand` effect.
**Validates: Requirements 3.4, 3.5**

Property 8: At most one pause per checkpoint per pass
*For any* random event sequence, no checkpoint index appears in more than one chord-wait `pauseBand` effect between passes (load, stop, seek or restart from the end).
**Validates: Requirements 3.6**

Property 9: Resume at the checkpoint time
*For any* random event sequence, every `playBand` emitted from `CHORD_RECOGNIZED` or from `WAITING_FOR_CHORD` (other than by seek) starts exactly at the checkpoint time.
**Validates: Requirements 3.4, 7.7, 7.8**

Property 10: Jam and Learn never wait
*For any* random event sequence without mode changes, starting in Jam or Learn, every `pauseBand` effect has `checkpointIndex === null` (user pauses only).
**Validates: Requirements 4.1, 5.1**

## Error Handling

- Invalid input is absorbed rather than thrown: note-offs for notes not held are ignored, velocity 0 becomes note-off, seeks clamp to [0, duration], `play` in `IDLE` and `skip` with no active checkpoint are no-ops.
- MIDI loss while waiting keeps the band waiting and sets `inputHint` ("MIDI device disconnected. The on-screen keys and computer keyboard still work."); the next note-on clears it.
- Skip is always available while a checkpoint is active, in case detection is wrong or the player is stuck.
- Conductor load failures become `load: {kind: 'error', message}` in the snapshot and are shown by the studio.

## Testing Strategy

- `matcher.test.ts`: examples plus fast-check properties P1 to P5.
- `checkpoints.test.ts`: checkpoint creation rules, window placement, uncertain segments, targets, Learn judging windows.
- `reducer.test.ts`: scenario tests through `testkit.ts`'s `Harness` (the reducer driven against a minimal model of the band) for the hero flow and every brief §6 edge case.
- `reducer.property.test.ts`: fast-check properties P6 to P10 over random event sequences (300 runs; 200 for P10) plus a generator sanity check that random runs reach waiting, recognition, resume, pause and completion.
- ESLint `no-restricted-imports` / `no-restricted-globals` on `src/engine/adaptive/**` enforces purity (part of `npm run lint`).
- `e2e/hero.spec.ts`: the hero moment in Chromium against the static test build, through `window.__ghostband`.
- The conductor has no unit test; it is covered only through the e2e tests.
