# GhostBand — build brief

> Your favorite band is missing one member: you.

## 1. Situation

You are building GhostBand in Kiro CLI (the V3 agent harness, started with all tools trusted), as an entry for the Kiroween 2026 hackathon (Frankenstein category). I am a solo developer on Windows 11, working from PowerShell, and I will be away from the keyboard for most of the build. The session may end and be resumed with `kiro-cli chat --resume`; when that happens you start without the earlier conversation, so the files in the repo are your memory. Nobody reviews your steps as you go, so this brief tries to give you what you need to decide, verify and keep going by yourself. Where it explains a reason, use the reason to settle the cases it doesn't cover.

Three things outrank everything else in this document:

1. **The deadline is fixed.** Submissions close Friday 4 December 2026 at 22:00 UTC and nothing can be changed afterwards. I need the last ten hours for things only I can do (hardware test, video, submission form), so your code freeze is 4 December 12:00 UTC. Check the system clock at every milestone and cut scope as described in section 10 instead of slipping.
2. **One moment has to work every time.** The band stops and waits for the player at a chord change, and starts again by itself when the right chord is played. That moment is the product, the pitch and the video. Any feature that competes with it for time loses.
3. **Nothing fake.** No invented analysis results, no simulated progress, no mock presented as a working feature, no task marked done without a passing check, no claim about performance or about Kiro usage that wasn't measured or didn't happen. Judges read the repo, and one faked piece discredits everything around it.

## 2. What the judges score

Five criteria, 20% each: potential impact (a real problem for a real audience), technological implementation (which in this hackathon means how thoroughly and skilfully Kiro was used), design (a complete, coherent product rather than a proof of concept), innovation, and presentation (a video under three minutes).

Requirements that shape the build:

- A public GitHub repo with an open-source licence that GitHub detects (MIT, in `LICENSE` at the root), containing everything needed to run the project, with `.kiro/` at the repo root. Never add `.kiro/` or anything under it to `.gitignore`; that can disqualify the entry.
- A URL to a working app. Judges will not install PyTorch, so the hosted build has to deliver the hero moment with no backend at all (section 8).
- The video and the hosted demo may not contain copyrighted music. Every sound that ships in the repo is original or clearly licensed (section 5).
- All of it is new work for this hackathon. Use libraries freely; don't copy code in from other projects.
- Frankenstein means stitching together technologies that don't normally belong in one body. GhostBand's stitches are a PyTorch source-separation network, classical DSP chord analysis, hardware MIDI in the browser, a sample-accurate Web Audio engine, and a deterministic state machine conducting all of it. Make those seams visible in the README and the architecture doc. The story is: we take a song apart and sew you into it.

## 3. The product

GhostBand turns a song into a band you can join. You give it a recording; it separates the instruments, works out the chords, removes the part you want to play, and lets you perform that part on a MIDI keyboard while the rest of the original band plays. In Adaptive Mode, if you aren't ready for the next chord, the band waits for you.

The line to design around: **the musician doesn't adapt to the band; the band adapts to the musician.**

It is for beginner and intermediate keyboard players who learn songs on their own, can't read sheet music, and find tutorials and backing tracks unforgiving because they never slow down. It is a practice room, not a DAW: no editing, no recording, no arrangement tools.

### User journey

1. **Landing.** Logo, tagline, one sentence of explanation, a primary "Create your virtual band" upload action (drag-and-drop, MP3 or WAV), a "Try the demo" action, and a short explanation of the three modes.
2. **Processing** (uploads only). The song name and the real pipeline stages: uploading, separating instruments, analysing rhythm, detecting chords, preparing your band. Show true stage status. Show a percentage only where you measure one; otherwise use an indeterminate indicator. Errors are specific and retryable.
3. **Studio.** One screen: transport, stem mixer with waveforms on a shared timeline, chord strip, piano, status bar.
4. **Pick your part.** Choosing a stem to replace turns it into the *ghost track*: muted by default, drawn translucent, with a "ghost guide" volume so a learner can keep the original player faintly audible. It is only a gain value, and it is the product's name made literal.
5. **Play.** A MIDI keyboard, the computer keyboard or the on-screen keys drive the built-in piano.

### Modes

- **Jam.** The band plays; you play anything. No targets, no judgement.
- **Learn.** Current and next chord, target keys highlighted on the piano, per-chord feedback (hit, incomplete, wrong) and a simple running accuracy. The band never stops.
- **Adaptive.** The same guidance, but chord changes are checkpoints where the band waits (section 6).

Learn and Adaptive share the matcher and the guidance UI. The only difference is whether the engine is allowed to pause the band, so build them as one feature with a flag.

## 4. How to work without me

- **Don't wait for me.** No questions, no approval gates. When the brief is silent or something fails, choose the simplest option that protects the hero moment and record it in `docs/DECISIONS.md` (what, why, what you rejected).
- **Time-box.** If a problem has taken 30 minutes without progress, take the fallback this brief names. If it names none, simplify or cut the feature and say so in `docs/STATUS.md`.
- **One command proves the build.** `npm run verify` at the repo root runs lint, type checks, unit and property tests for frontend and backend, and the Playwright end-to-end tests. It has to work from PowerShell on Windows, so no bash-only scripts. A task is done when verify is green, not when the code is written.
- **Test what I would have tested by hand.** I can't sit at the keyboard, so the MIDI layer takes an injectable event source, and dev/test builds expose a small `window.__ghostband` handle for injecting notes and reading engine state. The end-to-end test for the hero moment: open the demo, switch to Adaptive, press play, assert the engine reaches the waiting state and the transport position stops advancing, inject a wrong chord and assert it keeps waiting, inject the right chord and assert playback resumes from the checkpoint. Run Chromium with autoplay allowed. Real Web MIDI is a thin adapter over the same interface, because that adapter is the one piece nothing automated can cover.
- **Look at your own work.** Drive the running app in a browser, take screenshots at 1440×900 of the landing page, the processing page, the studio in each mode and the waiting state, and fix what looks broken, cramped or generic. Read the browser console; an error there is a failing check.
- **Commit after every green milestone** with a descriptive message, and tag milestones (`hero-ready`, `pipeline-ready`, `submission-ready`). If a remote named `origin` exists and pushing works, push; otherwise keep committing locally.
- **Keep `docs/STATUS.md` current**: clock time, milestone, what is verified and by which test, what was cut, what is next. It is how I catch up in two minutes and how you resume. At the start of any session, read it and the spec task lists and continue from the first unfinished task.
- **Run slow things in the background** (PyTorch install, model download, separation runs) and keep working on something else meanwhile.
- **Leave me a list.** What only I can do goes in `docs/HUMAN_CHECKLIST.md` with exact steps and never blocks you: testing with the physical Arturia MiniLab 3, enabling hosting, saving the Kiro CLI session archives as evidence (`/chat save docs/kiro-sessions/<name>.zip`), recording and uploading the video, the Devpost form.
- **If something needs my approval or a credential, don't wait for it.** Note it in the checklist and carry on with other work.
- **Stay inside the repo folder.** Install dependencies into the project's own environments (npm for the frontend, uv for Python; see section 8). Keep secrets, model weights, uploaded songs and stems generated from them out of git.

## 5. The demo session comes first

Judges, the video and every automated test depend on a song with known answers, and I can't supply one in time. So generate it: a script in `scripts/` synthesises a short original piece (60 to 90 seconds, 70 to 95 BPM, a minor-key progression of major and minor triads with each chord lasting at least two beats, and a slightly eerie character that suits the theme) and renders four sample-aligned stems: drums, bass, keys, and a lead or pad. It also writes a manifest with the exact chord timeline, beat times, tempo, key and waveform peaks.

Put real effort into making it pleasant to listen to (envelopes, a little swing or variation, reverb, sensible levels), because it is what people hear in the video. Keep the whole demo payload under about 15 MB in a format that decodes sample-accurately, such as FLAC or WAV rather than MP3, whose encoder padding shifts audio against the chord timeline.

The demo does three jobs:

- It is the built-in session behind "Try the demo", labelled in the UI as a prepared demonstration. Prepared data is never substituted for a user's upload.
- It is the ground truth for the backend. Mix the stems, run the real pipeline on the mix, and measure: stems come back the same length and aligned, each separated stem correlates best with its true source, and time-weighted chord accuracy is at least 85% (on a clean synthetic mix, less than that points to a bug). Put the measured numbers in the README.
- It is the fixture for the end-to-end tests.

The manifest format is the same one the backend returns for uploads, so I can later drop in stems exported from FL Studio without touching code. Document how in `demo/README.md`.

## 6. The adaptive engine

Build this as a pure, deterministic module with no audio, DOM or React inside: a reducer `(state, event) → (state, effects)`. Events are things like tick(position), note-on, note-off, play, pause, seek, skip, mode change and end of song. Effects are things like pause the band, resume the band at time t, and show feedback. The audio engine and UI subscribe to effects. This is what makes the hero moment testable without a sound card. No LLM takes part in any real-time decision.

States: `IDLE`, `READY`, `PLAYING`, `WAITING_FOR_CHORD`, `CHORD_RECOGNIZED`, `RESUMING`, `PAUSED` (the user paused, which is different from the band waiting) and `COMPLETED`.

**Checkpoints.** A checkpoint is the start time of a chord segment whose label is a supported triad, whose confidence clears a threshold, and which differs from the chord before it or follows an unsupported gap. Uncertain segments are shown as uncertain and are never checkpoints.

**Timing.** These values are starting points to tune by feel:

- A checkpoint's window opens one beat before the chord change. If the chord is matched inside the window, the band never stops. Playing in time must not be punished.
- If the chord is still unmatched 200 ms after the change, fade the band out over roughly 30 ms, pause it, and move the transport back to the exact chord change. The band then resumes from the downbeat of the new chord and not from wherever the grace period ended.
- On a correct match while waiting: success feedback, then automatic resume with a short fade-in. No button.
- In Adaptive Mode, treat the first chord of the song the same way, so the player counts the band in by playing it.

**Matching.** A pure function returning `none`, `incomplete`, `correct` or `incorrect`:

- Work in pitch classes, so octave and inversion don't matter.
- Evidence is the set of notes currently held plus notes struck in the last 400 ms, so a slightly rolled chord counts.
- Correct means the evidence covers the target triad and contains nothing outside it. A "relaxed" setting accepts root plus third.
- Incomplete means a proper subset of the target with no wrong notes; incorrect means any pitch class outside the target. The UI shows these differently: keep going, versus not that one.
- At least one note in the evidence must have been struck after the window opened. Otherwise notes left over from the previous chord would walk the player through the song.
- Each checkpoint resolves once.

**Edge cases to cover in tests:** held notes across a change, consecutive chords that share notes, the same chord returning after a gap, a wrong chord followed by the right one, seeking while waiting (drop evidence, recompute the next checkpoint), manual pause while waiting, MIDI disconnect while waiting (stay waiting, show a hint, the on-screen keys still work), skip (always available, in case detection is wrong or the player is stuck), switching mode mid-song, and end of song.

The player's own instrument keeps sounding while the band waits.

## 7. Audio, MIDI and instrument

**Audio engine.** One class outside React behind the interface below, with one `AudioContext` shared with the instrument:

```ts
interface AudioEngine {
  loadTracks(tracks: AudioTrack[]): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  stop(): void;
  seek(seconds: number): void;
  getCurrentTime(): number;
  setTrackVolume(id: string, volume: number): void;
  setTrackMuted(id: string, muted: boolean): void;
  setTrackSolo(id: string, solo: boolean): void;
  dispose(): void;
}
```

- Decode each stem to an `AudioBuffer`. Every play or resume creates fresh source nodes, all started with the same `when` and the same `offset`. Position is derived from the context clock and never from timers or React state.
- Route each track through its own gain into a band bus, and the band bus to the output. Pause and resume ramp the band bus to avoid clicks. The instrument has its own bus so it is unaffected when the band pauses.
- Keep the transport arithmetic and the mute/solo audibility logic as pure functions so they can be unit-tested.
- The UI reads position in `requestAnimationFrame`. Draw waveforms on a canvas from precomputed peaks; don't add a waveform library that brings its own playback clock.
- Decoded stems are large. Cap upload duration with a configurable limit and note the measured memory use in the docs.

**MIDI service.** `initialize`, `getDevices`, `connect`, `disconnect`, `subscribe`. Handle permission denial, unsupported browsers, hot-plugging, note-on with velocity 0 as note-off, all channels, and release every note on disconnect or window blur so nothing sticks. Device picker in settings. The MiniLab 3 is treated as a generic controller. Fallbacks: computer keyboard (a home-row layout with octave shift) and clickable keys.

**Instrument.** One convincing piano before anything else. Use Tone.js; a sampled piano if you can verify its licence and self-host a small subset with attribution, otherwise a carefully voiced synth. Polyphonic, velocity-sensitive, proper release, interactive latency settings. Show the context's reported base and output latency in settings; that number is measured, so it can be quoted.

**Piano view.** At least C2 to C6, white and black keys, note names on the Cs. Purple for target notes, green for correct, warm orange-red for wrong, neutral for inactive, and the player's keys light up instantly.

## 8. Backend pipeline and the hosted build

**Stack.** Python with FastAPI and Pydantic, PyTorch, Demucs, librosa, NumPy, soundfile. Local filesystem storage, one in-process worker with a concurrency limit of one, and no database, queue or cloud service. Inspect the machine first (Python version, GPU via `nvidia-smi`, FFmpeg) and pin versions that work together. Record what you found in `docs/DECISIONS.md`.

**Python tooling.** Use uv for everything Python: `uv init` / `pyproject.toml` in `backend/`, pin Python 3.11 with `uv python pin 3.11`, add dependencies with `uv add`, run code and tests with `uv run` (e.g. `uv run pytest`, `uv run uvicorn app.main:app`). Never call bare `python` or `pip`; on this machine `python` is a Microsoft Store alias, not a real interpreter. Commit `uv.lock`. For PyTorch, configure the correct index in `pyproject.toml` (the CUDA build if `nvidia-smi` shows an NVIDIA GPU, otherwise CPU) using uv's PyTorch index configuration, and record the choice in `docs/DECISIONS.md`. `npm run verify` calls the backend checks through `uv run`, and the demo generator in `scripts/` runs through uv too.

**API.** Keep it small and typed: `GET /api/health`; `POST /api/songs` (upload, validate, enqueue; returns the song id); `GET /api/songs/{id}` (status, current stage, error, and when ready the same manifest shape the demo uses: stems, chords with pitch classes and confidence, beats, tempo, key if reliable, analysis version); `GET /api/songs/{id}/stems/{name}`; `DELETE /api/songs/{id}`. Enforce size and duration limits, extension and content checks, and safe paths. Cache on a hash of the file plus model plus analysis version.

**Separation.** Default to the four-stem `htdemucs` model, which is the fastest and cleanest. The six-stem variant is an opt-in labelled experimental, because its piano stem is known to be weak. With four stems, keys and guitars live in "other", so label that stem truthfully in the UI. Load the model once and reuse it. Use the GPU when present, CPU otherwise. Known trap: the Demucs package is no longer maintained and its file I/O goes through torchaudio, which has changed underneath it. Call the model through its Python API and do your own reading and writing with soundfile. If Demucs can't be made to work inside the time-box, evaluate a maintained wrapper that runs the same models before giving up on real separation. Time a 30-second and a full-length run and set the default upload limit from what you measured.

**Analysis.** Run beat and tempo tracking on the mix. Run chord recognition on the harmonic stems (everything but drums, and preferably without vocals), not on the full mix: tuning estimate, chroma, beat-synchronous aggregation, template matching against the 24 major and minor triads plus "no chord", then temporal smoothing (Viterbi or equivalent) so chords don't flicker. Merge repeats, drop segments shorter than about a beat, and return a confidence per segment. Report the key only when the estimate is confident. When analysis fails or is uncertain, say so in the data.

**Hosted build.** The frontend builds to a static site in which the demo session works fully with no backend. The API base URL is a build-time setting. When no backend is configured or reachable, the upload area says so plainly and points to the demo and to the two commands that run everything locally. Prepare, but don't deploy: a GitHub Actions workflow that publishes the static build to GitHub Pages (base path configurable), and a `backend/Dockerfile` that runs on a CPU container host. Local development is one command per side, documented in the README.

## 9. Interface

Desktop-first, dark, dense without clutter; closer to professional audio software than to a SaaS dashboard. Near-black background, one purple accent, a distinct colour per stem, green for success and warm orange-red for errors, restrained glow. The ghost theme stays subtle and structural: the ghost track, the waiting state, the logo. Avoid pumpkins, cobwebs, gradient-heavy cards, glassmorphism, particles and modal dialogs. Choose typography deliberately. Respect `prefers-reduced-motion`.

```text
┌──────────────────────────────────────────────────────────────┐
│ GhostBand   Song name            MIDI status      Settings   │
├──────────────────────────────────────────────────────────────┤
│ Play/Pause/Stop   Time   BPM            Jam  Learn  Adaptive │
├───────────────┬──────────────────────────────────────────────┤
│ Stem mixer    │ Shared timeline: waveform per stem, playhead │
│ (M / S / vol) │ Ghost track drawn translucent                │
├───────────────┴──────────────────────────────────────────────┤
│ Chord strip:  Am │ F │ Dm │ E …     current and next marked  │
├──────────────────────────────────────────────────────────────┤
│ Piano keyboard with targets and feedback                     │
├──────────────────────────────────────────────────────────────┤
│ Instrument      Current chord      Mode status and accuracy  │
└──────────────────────────────────────────────────────────────┘
```

The waiting state is the frame people will remember, and it has to read in a silent screenshot: the band's tracks dim and "breathe", the playhead holds at the chord change, the expected chord and its keys are prominent, and the line **"Your band is waiting for you."** appears with an unobtrusive animated indicator. On the correct chord, a brief green confirmation and the band comes back to life. Spend design time here before anywhere else.

## 10. Scope, order and cut lines

**Must ship:** demo session; synchronized multitrack engine with mute, solo, volume and seek; piano instrument; MIDI plus keyboard and mouse fallbacks; chord strip and piano guidance; matcher; Adaptive Mode with automatic resume; Learn and Jam; real upload → separation → analysis → studio; landing, processing and studio screens; hosted static build; tests; Kiro artefacts; submission pack.

**Only after `pipeline-ready`, in this order:** relaxed-matching toggle, playback speed, loop a section, falling notes, a second instrument sound, CI workflow.

**Out of scope, and don't add without me:** any LLM feature, melody transcription, YouTube import, accounts, databases, recording, plugin hosting, guitar or microphone input, mobile layout, continuous tempo following.

Milestones, with targets that assume a start around 2 December 22:00 UTC. If the start is later, compress polish and the optional list, never the hero.

| # | Milestone | Target (UTC) | Done when |
|---|---|---|---|
| M0 | Feasibility: inspect the machine; in the background install PyTorch and Demucs and separate a short clip; meanwhile scaffold frontend and backend | 3 Dec 01:00 | Findings and timings in DECISIONS.md |
| M1 | Kiro setup (section 11), `npm run verify`, STATUS.md | 3 Dec 02:00 | Verify runs green on the scaffold |
| M2 | Demo session generator and manifest | 3 Dec 04:00 | Stems aligned, manifest validated by a test |
| M3 | Audio engine, mixer, transport, instrument, MIDI, piano; studio works in Jam on the demo | 3 Dec 09:00 | Unit tests and a play/seek/mute e2e pass |
| M4 | Matcher, adaptive engine, Learn and Adaptive UI, waiting state | 3 Dec 14:00 | Hero e2e passes; tag `hero-ready` |
| M5 | Upload, separation, analysis, processing page, studio from real results | 4 Dec 00:00 | Pipeline measured against demo ground truth; tag `pipeline-ready` |
| M6 | Polish, landing page, hosted-build configuration, screenshot review | 4 Dec 08:00 | Static build serves the demo end to end |
| M7 | Submission pack (section 12) | 4 Dec 12:00 | Tag `submission-ready`; code freeze |

Cut lines: if M4 is not green by 3 December 18:00 UTC, stop everything else until it is. If M5 is not green by 4 December 04:00 UTC, ship the pipeline as a documented local-only feature with whatever limits it needs (short excerpts, CPU only), state those limits in the README and the UI, and move on to M6. After M7, only fix bugs.

## 11. Using Kiro

How Kiro was used is a fifth of the score, and an entry with too little Kiro use is disqualified. Use each feature where it does real work for this project, and skip any that would only be decoration, because the write-up has to describe what actually helped. The whole build runs in Kiro CLI, so use the CLI's own versions of each feature and say so in the write-up. Config formats changed in V3, so check the current documentation (kiro.dev/docs, or ask Kiro's built-in introspection) and `kiro-cli --version` before writing files under `.kiro/`. After creating steering, hooks, agents or MCP config, confirm they actually load (for example with `/config`, or by triggering a hook and seeing its effect) and record how you confirmed it.

- **Steering.** `product.md` (vision, the hero moment, scope and exclusions, the nothing-fake rule), `tech.md` (stack, pinned versions, commands) and `structure.md` (layout and module boundaries), always included. Add one scoped file with the real-time rules (audio timing never depends on React, one audio clock, pure reducers for musical logic) that applies when working on the engine folders.
- **Specs.** One spec per slice, each with requirements, design and tasks in Kiro's native format: `demo-session`, `audio-midi-core`, `adaptive-engine`, `analysis-pipeline`, `studio-ux`. Write acceptance criteria that a test can check, and keep task status truthful.
- **Property-based testing.** The matcher and the state machine suit it well. Derive properties from the spec and test them with fast-check and Hypothesis: the match result is unchanged by octave shifts, inversions and duplicated notes; evidence containing a foreign pitch class is never `correct`; the band never resumes from waiting without a correct match or a skip; a checkpoint causes at most one pause; position after resume equals the checkpoint time; random event sequences never produce an invalid state; chord segments from the backend are ordered, non-overlapping and consistent with their labels. When a property finds a bug, note the counterexample in `docs/KIRO_USAGE.md`.
- **Hooks.** Standalone JSON files in `.kiro/hooks/` (schema `"version": "v1"`, PascalCase triggers). A `PostFileSave` hook that runs the relevant unit tests when files under the engine or service folders change, one that lints and type-checks edited TypeScript, and a `Stop` hook that runs `npm run verify` so no turn ends on a red build. Hook commands run on Windows, so make sure each one works from PowerShell and keep slow suites out of per-save hooks. Add others only if they catch real problems.
- **MCP.** Connect a browser-automation server and use it for the screenshot reviews and console checks in section 4. Connect a documentation server if it helps with Tone.js, Web Audio or Web MIDI details.
- **Custom agents and sub-agents.** A reviewer agent in `.kiro/agents/` that checks engine changes against the real-time steering rules, and sub-agents for independent work running in parallel (the backend feasibility spike alongside frontend scaffolding). If background Workflows are available in this CLI version, consider them for the long separation and measurement runs.
- **Skills and Powers.** Use any that match the stack. If none do, say so in the usage log.

Keep `docs/KIRO_USAGE.md` as you go: which feature, where, and what it changed or caught, with file paths and commit hashes. It is the raw material for the submission write-up, so it records only what happened.

## 12. Submission pack and final report

By M7 the repo contains:

- `README.md`: what GhostBand is, a screenshot of the waiting state, the hosted link placeholder, quick start for Windows (two commands), architecture summary, measured results, known limitations stated plainly, and credits and licences for every third-party asset.
- `LICENSE` (MIT), `.env.example`, `docs/ARCHITECTURE.md` (the stitched technologies, audio sync strategy, adaptive state machine diagram, pipeline).
- `docs/DEVPOST.md`: a draft of the project description (inspiration, what it does, how it was built, challenges, what's next) and a draft of the Kiro write-up built from the usage log.
- `docs/VIDEO_SCRIPT.md`: a shot list for a video under three minutes, using only the original demo music. Problem in fifteen seconds; upload and real separation (pre-processed, shown truthfully as a cut); pick a part and watch it turn into a ghost track; play along; switch to Adaptive; stop playing on purpose; the band waits; play the chord; the band returns; a short segment on how Kiro built it; close on the tagline.
- `docs/HUMAN_CHECKLIST.md`: everything left for me, in order, with exact commands.

Then stop and write a final report at the top of `docs/STATUS.md`: what works and which test proves it, what was cut, measured numbers, what I must check by hand, and the riskiest thing I should look at first.

**Build GhostBand. Make the band wait for the musician.**
