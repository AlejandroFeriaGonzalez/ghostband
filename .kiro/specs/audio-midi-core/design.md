# Design Document

## Overview

The audio and input layer is plain TypeScript classes and factories outside React. The band engine (`WebAudioEngine`) owns the only song clock: position is pure arithmetic over `AudioContext.currentTime` in `transport.ts`. The piano (`createPiano`) runs on the same context through Tone.js, but on its own bus, so the band can be paused while the player keeps sounding. All note input (Web MIDI, computer keyboard, on-screen keys, `window.__ghostband` test injection) produces one `NoteEvent` type and flows through one `NoteBus`, so the conductor cannot tell sources apart. Every browser API sits behind an injectable shape (`FetchLike`, `NavigatorLike`, `MidiAccessLike`, `EventTargetLike`, an injectable `AudioContext` factory), which is what lets the unit tests run in Node with fakes.

## Architecture

```mermaid
flowchart LR
  subgraph inputs[Note sources]
    midi["createWebMidiService()\nWeb MIDI adapter"]
    kb["createKeyboardInput()\nhome-row layout"]
    scr["Piano.tsx\non-screen keys"]
    test["window.__ghostband\n(dev/test builds)"]
  end
  midi --> bus["NoteBus\nper-source holds"]
  kb --> bus
  scr --> bus
  test --> bus
  blur["attachBlurRelease(window)"] --> bus
  bus --> cond["Conductor"]
  cond --> piano["TonePiano\nTone.Context(lookAhead 0)"]
  cond --> eng["WebAudioEngine"]
  subgraph ctx[One shared AudioContext]
    eng --> tg["track GainNodes"] --> bb["band bus GainNode"] --> dest["destination"]
    piano --> pb["piano bus: Gain -> Compressor -> Limiter"] --> dest
  end
```

## Components and Interfaces

### `engine/audio/transport.ts` (pure)

`initialTransport(duration)`, `positionAt(state, ctxTime)`, `hasEnded(state, ctxTime)`, `startAt(state, ctxTime, from, lookahead)`, `pauseAt(state, ctxTime)`, `seekTo(state, ctxTime, t, lookahead)`, `stopAt(state)`, `clamp`. Before the scheduled start (inside the lookahead) elapsed time is treated as 0, so the position holds at `offset` instead of jumping back, which would re-cross a checkpoint the band just resumed from.

### `engine/audio/mixing.ts` (pure)

`volumeToGain(v) = clamp(v)^2`, `isAudible(track, anySolo)`, `effectiveGains(tracks)`. Solo beats mute, chosen so a player can solo the muted ghost track to hear the original part (recorded in `docs/DECISIONS.md`).

### `engine/audio/engine.ts`: `WebAudioEngine implements BandEngine`

- Constants: `LOOKAHEAD_SEC = 0.03`, `PAUSE_FADE_SEC = 0.03`, `SHORT_FADE_SEC = 0.015`, minimum ramp 5 ms, mixer time constant 15 ms.
- `loadTracks` fetches and decodes in parallel, checks equal length and sample rate, keeps mixer settings for ids that still exist, and supersedes older loads with a token.
- `startSources(from, fadeIn)` computes one `when = max(now + LOOKAHEAD, pendingStopAt + 1 ms)` and starts a fresh source per track at `(when, offset)`.
- `retireSources(fadeOut)` uses `cancelAndHoldAtTime` (or a manual hold) then a linear ramp to 0, and stops the sources at the ramp end.
- `opToken` cancels a `play()` waiting on `context.resume()` when pause, stop, seek or dispose happens first.
- `playFrom(from, fadeIn)` and `pauseWithFade(fadeOut)` are the conductor's hooks for the adaptive engine's effects.
- Disconnection waits for every live source's `ended` event (`afterSourcesEnd`), so nothing is cut mid-fade.

### `engine/instrument/`

- `context.ts`: `getSharedAudioContext({latencyHint, create})`, `getSharedLatencyHint`, `closeSharedAudioContext`, `reportLatency(ctx)` returning `{hint, baseLatency, outputLatency, sampleRate}` with `null` for values the browser does not give.
- `pianoMath.ts` (pure): `midiToNoteName`, `velocityToGain(v) = 0.08 + 0.92 (v/127)^2`, `volumeToGain`, `SALAMANDER_FILES` (22 files, A1 to C7 every minor third), `salamanderUrls`, `samplesBaseUrl(appBase)`.
- `piano.ts`: `createPiano(ctx)` and `createSynthPiano(ctx)`. A `Tone.Context` wraps the shared raw context with `lookAhead = 0`. Voices: an FM synth plus a detuned triangle layer (the fallback) and a `Tone.Sampler` loaded with a 20 s timeout. `held` maps each key to the voice that started it, so note-off reaches the right voice after the sampler takes over.

### `services/midi/webmidi.ts`

`parseMidiMessage(data)` (pure) plus `createWebMidiService(navigatorLike, {now})`. Status machine: `idle → requesting → ready | denied`, or `unsupported`. `connect(null)` listens to all inputs, `connect(id)` to one. `onstatechange` re-syncs handlers on hot-plug and emits `releaseAll {reason: 'disconnect'}` when a listened input goes away. No sustain pedal handling (CC64 is ignored on purpose).

### `services/input/`

- `keyboard.ts`: `KEY_LAYOUT`, `keyToMidi(code, octave)`, `clampOctave`, `isEditableTarget`, `createKeyboardInput(target, emit, opts)`; velocity fixed at 90; octave 2 to 5, default 4 (A = C4).
- `bus.ts`: `createNoteBus()` (`emit`, `subscribe`, `held(source?)`, `releaseAll(source | 'all', reason, at)`) and `attachBlurRelease(window, bus)`.

## Data Models

```ts
interface TransportState { playing: boolean; offset: number; startedAt: number; duration: number }
interface MixTrack { id: string; volume: number; muted: boolean; solo: boolean }
type NoteEvent =
  | { type: 'noteOn'; midi: number; velocity: number; source: NoteSourceKind; at: number }
  | { type: 'noteOff'; midi: number; source: NoteSourceKind; at: number }
  | { type: 'releaseAll'; source: NoteSourceKind; at: number; reason: 'disconnect' | 'blur' | 'manual' };
type MidiStatus =
  | { kind: 'unsupported' } | { kind: 'idle' } | { kind: 'requesting' }
  | { kind: 'denied'; message: string }
  | { kind: 'ready'; devices: MidiDevice[]; connectedId: string | null; listening?: 'none' | 'all' | 'one' };
```

## Correctness Properties

Property 1: Monotonic position
*For any* transport started at any offset, and any increasing sequence of context times, `positionAt` never decreases.
**Validates: Requirements 2.1, 2.2**

Property 2: Pause freezes the position
*For any* playing transport and any later context times, the position after `pauseAt` equals the position read at the pause time.
**Validates: Requirements 2.3**

Property 3: Seek clamps
*For any* seek target, playing or paused, the resulting position lies in [0, duration].
**Validates: Requirements 2.4**

Property 4: Start lands on the requested offset
*For any* start offset, `positionAt(startAt(state, now, from, lookahead), now + lookahead)` equals `clamp(from, 0, duration)`.
**Validates: Requirements 1.2, 2.1**

Property 5: Gains stay in range
*For any* set of tracks with arbitrary volume, mute and solo values, every effective gain lies in [0, 1].
**Validates: Requirements 4.1, 4.4**

Property 6: MIDI parsing is total
*For any* byte array, `parseMidiMessage` never throws and only yields notes in 0..127.
**Validates: Requirements 8.4**

Property 7: Distinct keyboard notes
*For any* octave in range, every mapped key gives a distinct MIDI note (checked by an exhaustive example test, `input.test.ts` 'every mapped key gives a distinct note', not by fast-check).
**Validates: Requirements 9.1**

## Error Handling

- Track loading: `TrackLoadError` with `code` (`fetch`, `decode`, `mismatch`) and `trackId`; the conductor shows it as "Could not load the stems: ..." with a Retry button.
- Superseded loads and operations are dropped by token checks rather than throwing.
- Piano samples: failures and timeouts log one `console.warn` and keep the synth; `load()` never rejects; the status bar shows "(synth)".
- MIDI: `initialize()` never throws; denial maps `SecurityError`/`NotAllowedError` to "MIDI access was blocked. Allow MIDI for this site in the browser settings, then try again."; listener exceptions are caught and logged so one failing listener cannot silence the others.
- Stuck notes: device loss, `disconnect()`, `dispose()`, window blur and Meta release all release held notes.

## Testing Strategy

- `engine/audio/transport.test.ts`: unit tests plus fast-check properties 1 to 5 (the mixing suite is in the same file).
- `engine/audio/engine.test.ts`: `WebAudioEngine` against a fake `AudioContext` that records node creation, `start(when, offset)`, `stop`, and gain automation.
- `engine/instrument/context.test.ts` and `piano.test.ts`: shared-context lifecycle and latency reporting with an injected constructor; piano against a fake Tone.js module (`vi.mock('tone')`).
- `services/midi/webmidi.test.ts`: the adapter against a fake `MIDIAccess` (permission, hot-plug, channels, velocity 0, release on loss).
- `services/input/input.test.ts`: keyboard mapping and adapter against a fake event target; NoteBus behaviour.
- Playwright (`e2e/smoke.spec.ts`, `e2e/hero.spec.ts`): the real engine and piano in Chromium with autoplay allowed; play, pause, seek, mute, and on-screen key clicks with the real mouse.
- Not automated: a real Web MIDI device in a real browser, and the Arturia MiniLab 3 hardware test (human checklist). Audible quality (clicks, piano tone) is judged by ear.
