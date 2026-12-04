# GhostBand architecture

> We take a song apart and sew you into it.

GhostBand is a Frankenstein of five technologies that don't normally share a body. Each seam is a small, typed interface, so every part can be tested without the others.

```mermaid
flowchart LR
  subgraph Backend["Backend (Python, local)"]
    U[Upload<br/>FastAPI + Pydantic] --> S[Source separation<br/>PyTorch + Demucs htdemucs]
    S --> A[Chord + beat analysis<br/>librosa chroma, templates, Viterbi]
    A --> M[(SessionManifest<br/>+ FLAC stems)]
  end
  D[(Demo session<br/>synthesised by code)] --> M
  subgraph Browser["Browser"]
    M --> E[Band engine<br/>Web Audio, sample-accurate]
    K[MIDI keyboard<br/>Web MIDI] --> B[Note bus]
    Q[Computer keys / on-screen piano / test handle] --> B
    B --> P[Piano<br/>Tone.js + Salamander samples]
    B --> R[Adaptive reducer<br/>pure state machine]
    E -- position from AudioContext clock --> R
    R -- effects: pause, seek, resume --> E
    R --> UI[React studio]
  end
```

| Stitch | Technology | Lives in |
|---|---|---|
| Take the song apart | PyTorch + Demucs v4 (`htdemucs`, 4 stems; `htdemucs_6s` opt-in) | `backend/app/separation.py` |
| Work out the harmony | Classical DSP: tuning estimate, CQT chroma, beat-synchronous aggregation, 24 triad templates + "no chord", Viterbi smoothing | `backend/app/analysis.py` |
| Play it back in sync | Web Audio: one `AudioContext`, decoded `AudioBuffer`s, fresh source nodes per start | `frontend/src/engine/audio/` |
| Hear the player | Web MIDI (hot-plug, all channels), computer keyboard, on-screen keys, Tone.js sampled piano | `frontend/src/services/`, `frontend/src/engine/instrument/` |
| Decide when the band waits | A deterministic reducer `(state, event) → (state, effects)` | `frontend/src/engine/adaptive/` |

No LLM takes part in any of it.

## Data contract: the session manifest
One shape, defined in `frontend/src/manifest/types.ts` and `backend/app/models.py`, is returned by the backend for uploads and shipped as the demo: duration, sample rate, tempo, key (or `null` when not confident), beat times, chord segments (label, root, quality, pitch classes, confidence), stems (id, truthful name, kind, URL, waveform peaks) and honest `warnings`. Format and rules: `demo/README.md`.

## Audio sync strategy
- **One clock.** Song position is `offset + (ctx.currentTime − startedAt)`, clamped, computed by pure functions in `engine/audio/transport.ts`. Nothing else (timers, `Date`, React state) is allowed to define position.
- **Sample-accurate starts.** Every play/resume creates new `AudioBufferSourceNode`s for all stems and starts them with the same `when` (`currentTime + 30 ms`) and the same `offset`. During those 30 ms the position holds at `offset`, so a resumed band can't re-cross the checkpoint it just left.
- **Two buses.** Stems → per-track gain → band bus → output. The piano has its own bus on the same context, so when the band pauses the player still hears themself.
- **No clicks.** Pause ramps the band bus to 0 over 30 ms and stops the sources after the ramp; resume ramps in over 60 ms; a new start is scheduled after any fade still in progress.
- **Mixing** (`engine/audio/mixing.ts`): gain = volume²; with any solo active only soloed tracks sound, and solo beats mute (so soloing the muted ghost track lets a learner hear the original part).
- **Ghost track** = a gain value: `ghostGuide × volume`, 0 by default.
- **UI** reads position in `requestAnimationFrame` and writes the playhead with a DOM ref; waveforms are drawn once on a canvas from precomputed peaks.
- FLAC everywhere for stems, because MP3 encoder padding would shift audio against the chord timeline.

## Adaptive state machine
`frontend/src/engine/adaptive/reducer.ts`. Time is data: every event carries a wall time `at` (`performance.now()` domain) and `tick` carries the song position from the audio clock. The conductor (`engine/conductor.ts`) ticks it every 10 ms and applies its effects to the engine.

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> READY: load
  READY --> PLAYING: play
  READY --> WAITING_FOR_CHORD: play (Adaptive, at a checkpoint: count-in)
  PLAYING --> WAITING_FOR_CHORD: Adaptive, chord unmatched 200 ms after the change<br/>effects: fade out 30 ms, seek to the change
  PLAYING --> PLAYING: chord matched inside its window (from one beat early)
  WAITING_FOR_CHORD --> CHORD_RECOGNIZED: correct match
  WAITING_FOR_CHORD --> RESUMING: skip / switch to Learn or Jam
  CHORD_RECOGNIZED --> RESUMING: after 150 ms<br/>effect: play from the change, fade in 60 ms
  RESUMING --> PLAYING: fade-in done
  PLAYING --> PAUSED: pause
  WAITING_FOR_CHORD --> PAUSED: pause
  PAUSED --> PLAYING: play
  PAUSED --> WAITING_FOR_CHORD: play (parked at an unresolved checkpoint)
  PLAYING --> COMPLETED: end of song
  COMPLETED --> PLAYING: play (restart from 0)
```

- **Checkpoints** (`checkpoints.ts`): the start of a chord segment that is a supported triad, has confidence ≥ 0.5, and differs from the previous chord or follows a gap. Uncertain segments are never checkpoints. Each checkpoint resolves once per pass; seeking re-arms checkpoints after the new position and drops evidence.
- **Matcher** (`matcher.ts`): pitch classes only; evidence = held notes + notes struck in the last 400 ms; `correct` covers the triad with nothing foreign (relaxed: root + third), `incomplete` is a proper subset, `incorrect` has a foreign pitch class, and at least one note must be struck after the window opened, so notes held over from the previous chord can't walk the player through the song.
- **Learn** uses the same reducer with pausing disabled: each chord is finalised as hit / incomplete / wrong / missed when the next window opens.
- **Invariants** (`stateErrors`) are checked after every transition of 300 random event sequences in `reducer.property.test.ts`.

## Backend pipeline
```text
POST /api/songs ─▶ validate (extension, size, decodable, duration) ─▶ sha256(file|model|analysis version) = id
                    │ cached & ready? ─▶ 200 {cached: true}
                    ▼
               one worker thread (concurrency 1), status.json per song on disk
               separating ─▶ analysing_rhythm ─▶ detecting_chords ─▶ preparing ─▶ ready | failed (retryable)
GET /api/songs/{id} ─▶ stage, stagesDone, measured per-stage timings, error, manifest when ready
GET /api/songs/{id}/stems/{name} ─▶ audio/flac      DELETE /api/songs/{id}      POST /api/songs/{id}/retry
```
- Demucs is loaded once per model and called via `apply_model`; all audio I/O is soundfile (Demucs' own I/O goes through torchaudio, which has changed underneath it).
- Beats and tempo come from the mix; chords from the harmonic stems (everything except drums and vocals).
- Storage is the local filesystem (`backend/data/`, gitignored). No database, queue or cloud service.
- `backend/Dockerfile` builds a CPU image (Linux CPU torch wheels selected by `[tool.uv.sources]` markers).

## Hosted build
`frontend` builds to a static site (`GHOSTBAND_BASE` sets the sub-path, `VITE_API_BASE_URL` the backend). Without a backend the demo works fully and the upload area says plainly that uploads need the local backend. `scripts/check-build.mjs` (part of `npm run verify`) builds under `/ghostband/` and asserts the base path, the bundled demo and samples, and that the test handle is not shipped. `.github/workflows/pages.yml` deploys it when started by hand. The live site is built against the Cloud Run backend (`backend/Dockerfile`, one CPU instance that scales to zero; deploy command in `docs/HUMAN_CHECKLIST.md` section 6).

## Testing map
| Layer | Tests |
|---|---|
| Matcher, checkpoints, reducer | `frontend/src/engine/adaptive/*.test.ts` (examples, edge cases, fast-check P1–P10) |
| Transport, mixing, engine with a fake AudioContext, piano, MIDI parsing, keyboard, note bus | `frontend/src/engine/{audio,instrument}/*.test.ts`, `frontend/src/services/**/*.test.ts` |
| Manifest | `frontend/src/manifest/validate.test.ts`, `backend/tests/test_demo_manifest.py` |
| Analysis, API | `backend/tests/test_analysis.py` (Hypothesis), `backend/tests/test_api.py`, `test_separation_slow.py` (`-m slow`) |
| Hero moment and studio | `frontend/e2e/hero.spec.ts`, `smoke.spec.ts` (Chromium, autoplay allowed, notes injected through `window.__ghostband`) |
| Real pipeline through the UI | `frontend/e2e/pipeline.spec.ts` (needs the backend; run manually) |
| Measured accuracy | `scripts/measure_pipeline.py` → `docs/measurements/pipeline.md` |
