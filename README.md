# GhostBand

> Your favorite band is missing one member: you.

GhostBand turns a song into a band you can join. Give it a recording: it separates the instruments with a neural network, works out the chords, removes the part you want to play, and lets you play that part on a MIDI keyboard while the rest of the original band plays. In **Adaptive Mode**, if you aren't ready for the next chord, the band waits for you, and comes back in on the downbeat when you play it.

**The musician doesn't adapt to the band. The band adapts to the musician.**

![The band waiting for the player at a chord change](docs/screenshots/studio-adaptive-waiting.png)

**Live demo:** https://alejandroferiagonzalez.github.io/ghostband/ (the demo runs fully in the browser; uploads go to a CPU backend on Google Cloud Run at https://ghostband-backend-245581455688.us-central1.run.app, see [Hosting](docs/HUMAN_CHECKLIST.md#6-hosting)).

Built for the Kiroween 2026 hackathon (Frankenstein category) with Kiro CLI. How Kiro was used: [`docs/KIRO_USAGE.md`](docs/KIRO_USAGE.md).

## Who it is for
Beginner and intermediate keyboard players who learn songs on their own, can't read sheet music, and find tutorials and backing tracks unforgiving because they never slow down. It is a practice room, not a DAW: no editing, no recording, no arrangement.

## What it does
- **Pick your part.** Any stem can become the *ghost track*: silent by default, drawn translucent, with a "guide" slider to keep the original player faintly audible.
- **Jam:** the band plays, you play anything.
- **Learn:** current and next chord, target keys lit on the piano, per-chord feedback (hit, incomplete, wrong) and a running count. The band never stops.
- **Adaptive:** the same guidance, but each chord change is a checkpoint. Play it in time (from one beat early) and the band never stops. Miss it and, 200 ms after the change, the band fades out, rewinds to the exact change and waits: *"Your band is waiting for you."* Play the chord and it comes back in by itself. Skip is always available.
- **Practice tools:** loop a four-chord phrase, falling notes that land on the keys at each chord change, and a relaxed setting where root and third are enough.
- **Input:** any MIDI keyboard (Web MIDI, hot-plug, all channels), the computer keyboard (home row, Z/X for octave) or the on-screen keys. The instrument is a sampled grand piano or an FM electric piano; taking the bass part switches to a synth bass, and taking the drums switches to a drum kit (C kick, D snare, F# hat, toms on F G A, B crash, in any octave). With the drums, Learn and Adaptive wait for any hit at each change instead of a chord; there is no drum-pattern guidance.
- **Your own songs:** upload an MP3 or WAV (up to 7 minutes) to the hosted or local backend; the processing page shows the real pipeline stages and measured timings.

## Quick start (Windows, PowerShell)
Requirements: Node 24+, [uv](https://docs.astral.sh/uv/), FFmpeg on PATH. An NVIDIA GPU is used if present (CUDA 12.4 wheels); otherwise separation runs on the CPU.

PowerShell blocks `npm.ps1` on many machines, so the commands use `npm.cmd`.

```powershell
npm.cmd run setup        # once: frontend deps, Python 3.11 + PyTorch + Demucs via uv, demo mix
```
Then, in two terminals:
```powershell
npm.cmd run backend      # FastAPI + Demucs on http://localhost:8000
npm.cmd run dev          # the app on http://localhost:5173
```
The demo needs no backend: `npm.cmd run dev` alone is enough for **Try the demo**.

[![verify](https://github.com/AlejandroFeriaGonzalez/ghostband/actions/workflows/ci.yml/badge.svg)](https://github.com/AlejandroFeriaGonzalez/ghostband/actions/workflows/ci.yml) Tests: `npm.cmd run setup:tests` once (installs Chromium for Playwright), then `npm.cmd run verify` runs everything: ESLint, TypeScript, Vitest + fast-check, ruff, mypy, pytest + Hypothesis, the hosted-build check, and the Playwright end-to-end tests, including the hero moment.

## How it works
Five technologies that don't normally share a body, stitched together through small typed seams (details and diagrams in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)):

1. **PyTorch + Demucs v4** take the recording apart into drums, bass, other and vocals (`backend/app/separation.py`).
2. **Classical DSP** works out the harmony: tuning, CQT chroma on the harmonic stems, beat-synchronous templates for 24 triads plus "no chord", and Viterbi smoothing (`backend/app/analysis.py`).
3. **Web Audio** plays the stems back sample-accurately from one `AudioContext` clock (`frontend/src/engine/audio/`).
4. **Web MIDI** and a **Tone.js** sampled piano hear and voice the player (`frontend/src/services/`, `frontend/src/engine/instrument/`).
5. A **deterministic state machine**, a pure reducer `(state, event) → (state, effects)`, decides when the band waits and when it comes back (`frontend/src/engine/adaptive/`). No LLM takes part in any real-time decision.

The built-in demo, *Lantern Hollow*, is original music synthesised by [`scripts/generate_demo.py`](scripts/generate_demo.py) (84 BPM, A minor, four stems). It is also the ground truth used to measure the pipeline. See [`demo/README.md`](demo/README.md) for the format and how to drop in your own stems.

## Measured results
All numbers are from runs on the development machine (RTX 4050 Laptop GPU, Ryzen 7 7445HS, Windows 11). Source: [`docs/measurements/pipeline.md`](docs/measurements/pipeline.md), produced by `scripts/measure_pipeline.py` on the demo mix with known answers.

| What | Result |
|---|---|
| Chord accuracy on separated stems (time-weighted, root + major/minor) | **98.8 %** (100 % with ground-truth beats; target ≥ 85 %, asserted by `backend/tests/test_chord_accuracy_slow.py`) |
| Separated stem ↔ true source (waveform correlation) | drums 0.992, bass 0.972, other ↔ keys + lead 0.969 |
| Stem length / alignment | identical length to the input, 0-sample cross-correlation lag |
| Tempo / key | 84.0 BPM (truth 84.0); A minor (truth A minor) |
| Beat tracking | F-measure 0.972 at ±70 ms; beats land 34 ms late on average |
| Separation speed, htdemucs | 2.64 s for the 79.6 s mix on the GPU (30x realtime); 15.5 s for 30 s on the CPU (1.9x) |
| Separation speed, htdemucs_6s (experimental) | 6.4 s for the 79.6 s mix on the GPU (12.4x) |
| Upload → studio on the hosted stack (Pages + Cloud Run CPU) | 45 s excerpt: separation 48.6 s, rhythm 0.4 s, chords 2.9 s, preparing 0.6 s; whole test 68 s including the first request to the service (`frontend/e2e/pipeline.spec.ts` against the live URLs, 4 Dec) |
| Upload → studio through the UI | 45 s excerpt: 18.4 s of backend processing on a cold start (model load included), 5.4 s warm (per-stage timings reported by the backend; `frontend/e2e/pipeline.spec.ts`) |
| Decoded stems in the browser | 122.3 MB for the 79.6 s demo at 48 kHz (headless Chromium) |
| Audio latency | shown in Settings as reported by the browser (`baseLatency`, `outputLatency`); headless Chromium reported 10 ms and 40 ms |

## Known limitations
- **Chords only.** The matcher knows major and minor triads. Sevenths, suspensions and other chords are simplified to the nearest triad, and segments below 0.5 confidence are shown as uncertain and never make the band wait. There is no melody transcription.
- **The demo is clean, real songs are not.** 98.8 % is measured on a synthetic mix whose stems are known. Accuracy on commercial recordings will be lower and was not measured against ground truth.
- **No slow-down.** Playback speed was cut: changing the playback rate also changes pitch, which would break chord matching, and a proper time-stretch was out of scope. Adaptive Mode gives the player time at each change instead.
- **Fixed tempo grid.** Checkpoints use the detected beat grid; there is no continuous tempo following, so songs with strong rubato will feel off.
- **Hosted uploads are a demo service.** The Cloud Run backend runs on CPU (a 45 s excerpt took about 110 s end to end), accepts files up to 30 MB (Cloud Run caps request bodies at 32 MiB), processes one song at a time on a single instance, and forgets processed songs when the instance scales to zero (about 15 minutes idle). The first upload after a quiet spell also waits for a cold start. The local backend has none of these limits.
- **Four stems put keys in "Other"**, together with guitars and synths. The six-stem model separates piano and guitar but is labelled experimental because its piano stem is weak.
- **Upload limit 7 minutes** (configurable). On a CPU-only machine a 7-minute song takes roughly 3.6 minutes to separate (extrapolated from the measured 1.9x, not timed end to end).
- **One tab at a time.** Web MIDI delivers every note to every open GhostBand tab, so two open tabs both play. Keep a single tab open when using a MIDI keyboard.
- **Desktop Chrome or Edge.** Web MIDI is not available in Firefox or Safari; the computer keyboard and on-screen keys still work there. No mobile layout.
- **Tested hardware:** the MIDI layer is covered by unit tests with a simulated device and by end-to-end tests that inject notes. A physical MIDI keyboard test is listed in [`docs/HUMAN_CHECKLIST.md`](docs/HUMAN_CHECKLIST.md).
- The backend `Dockerfile` is built by Cloud Build for the hosted backend; it has not been built with local Docker.

## Repository map
```
frontend/   React + TypeScript app (engine/, services/, ui/, e2e/)
backend/    FastAPI + Demucs + librosa (app/, tests/, Dockerfile)
scripts/    verify.mjs, generate_demo.py, measure_pipeline.py, check-build.mjs, hooks/
demo/       demo session documentation
docs/       architecture, decisions, measurements, Kiro usage, status, submission drafts
.kiro/      steering, specs, hooks, custom agent
```

## Credits and licences
- **GhostBand code:** MIT, see [`LICENSE`](LICENSE).
- **Demo music (Lantern Hollow):** original, generated by `scripts/generate_demo.py` in this repository, MIT like the code.
- **Piano samples:** a 22-file subset of the [Salamander Grand Piano V3](https://archive.org/details/SalamanderGrandPianoV3) by Alexander Holm, CC BY 3.0, as packaged by Tone.js. Attribution in [`frontend/public/samples/salamander/ATTRIBUTION.txt`](frontend/public/samples/salamander/ATTRIBUTION.txt).
- **Fonts:** Space Grotesk, Inter, JetBrains Mono (SIL Open Font License 1.1), self-hosted via Fontsource.
- **Separation model:** [Demucs](https://github.com/facebookresearch/demucs) by Meta AI (MIT). Model weights are downloaded at runtime into `backend/data/models/` and are not redistributed here.
- **Libraries:** React, Vite, Tone.js, fast-check, Playwright (MIT / Apache-2.0); PyTorch (BSD-3), librosa (ISC), NumPy, SciPy (BSD), FastAPI (MIT), Pydantic (MIT), soundfile (BSD-3), Hypothesis (MPL-2.0).
