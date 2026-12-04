# Devpost draft

**Name:** GhostBand
**Tagline:** Your favorite band is missing one member: you.
**Category:** Frankenstein

## Inspiration
Learning a song on your own means playing along with a recording or a backing track, and recordings never wait. Miss one chord change and the band is a bar ahead; you stop, rewind, try again, and the fun is gone. Beginners who can't read sheet music get the worst of it. We wanted the opposite of a metronome: a band that listens to you.

## What it does
GhostBand turns a song into a band you can join. You upload a recording; it separates the instruments, works out the chords, removes the part you want to play (that part becomes the *ghost track*, silent or faintly audible as a guide), and lets you play it on a MIDI keyboard while the rest of the original band plays.

- **Jam:** the band plays, you play anything.
- **Learn:** the current and next chord, the keys to press, and per-chord feedback. The band never stops.
- **Adaptive:** every chord change is a checkpoint. Play it in time and nothing interrupts you. Miss it, and 200 ms after the change the band fades out, rewinds to the exact change and waits: *"Your band is waiting for you."* Play the right chord and the band comes back in by itself, on the downbeat.

Practice tools: loop a phrase, falling notes that land on the keys at each change, a relaxed matching mode, and a choice of grand or electric piano. A built-in demo song, generated entirely by code, works in the browser with no install.

## How we built it
GhostBand stitches together five technologies that don't normally share a body:
1. **PyTorch + Demucs v4** separate the recording into stems.
2. **Classical DSP** (librosa: tuning estimate, CQT chroma on the harmonic stems, beat-synchronous triad templates, Viterbi smoothing) finds the chords, beats and key.
3. **Web Audio** plays the stems back sample-accurately from one `AudioContext` clock, with fresh source nodes on every start and click-free fades.
4. **Web MIDI** and a **Tone.js** sampled grand piano hear and voice the player.
5. A **deterministic state machine**, a pure reducer from (state, event) to (state, effects), decides when the band waits and when it comes back. No AI model makes any real-time decision.

A FastAPI backend runs separation and analysis (locally on a GPU, or hosted on Google Cloud Run on a CPU); the frontend is React + TypeScript and is hosted as a static site on GitHub Pages.

**Try it:** https://alejandroferiagonzalez.github.io/ghostband/

To know the analysis works, we synthesised an original 80-second song with four stems and an exact chord timeline, mixed it, ran the real pipeline on the mix, and measured: **98.8 %** time-weighted chord accuracy, tempo 84.0 BPM against 84.0, separated stems correlating 0.99 (drums), 0.97 (bass) and 0.97 (other vs keys + lead) with the true sources, and separation at 30x realtime on a laptop GPU.

## Challenges
- **Making "wait" feel musical.** The band has to be forgiving (a one-beat window before the change, so playing in time is never punished) and strict (notes held over from the previous chord must not count, or you could walk through the song without playing). We encoded these rules as properties and tested them on hundreds of random event sequences.
- **One clock.** Position comes only from the audio clock; React never sits in a timing path. Resuming at exactly the chord change, not wherever the grace period ended, needed care in the engine's lookahead.
- **An unmaintained separation library.** Demucs' file I/O goes through a torchaudio API that has changed, so we call the model directly and do all audio I/O with soundfile.
- **Tempo drift.** Our first tempo estimator read the 84 BPM demo as 83.35 BPM; a property test reproduced it (130.875 BPM read as 132.37) and the fix now measures 84.0.

## Accomplishments we're proud of
The waiting moment works every time, and an end-to-end browser test proves it on every build: the band stops at the change, the position holds still, a wrong chord keeps it waiting, the right chord resumes from the checkpoint.

## What we learned
Separating "what time is it" (the audio clock) from "what should happen" (a pure reducer) made the hardest part of the product the easiest to test.

## What's next
Slowing a song down without changing its pitch (a time-stretch on every stem), sevenths and suspended chords, tempo following for rubato songs, and a GPU-backed hosted backend with persistent storage (today's Cloud Run backend runs on CPU and forgets songs when it scales to zero).

---

## How we used Kiro
(Built from `docs/KIRO_USAGE.md`; keep only what is still true at submission.)

The entire project was built in **Kiro CLI 3.8.1**, mostly unattended, from a written brief.

- **Steering** (`.kiro/steering/`): `product.md` (the hero moment and a "nothing fake" rule), `tech.md` (stack and Windows-specific commands) and `structure.md` are always included. `realtime-rules.md` uses a `fileMatch` on the engine and MIDI folders, so the nine real-time rules (one audio clock, fresh source nodes, no React in timing paths, pure reducers…) are in context exactly when that code is edited. We saw Kiro inject it the moment work moved into `frontend/src/engine/`.
- **Specs** (`.kiro/specs/`): five slices (demo-session, audio-midi-core, adaptive-engine, analysis-pipeline, studio-ux) with EARS acceptance criteria, design docs with correctness properties, and task lists where every checked task names the test that covers it.
- **Custom agent** (`.kiro/agents/engine-reviewer.md`): a read-only reviewer loaded with the real-time rules. Over three runs it found thirteen real bugs (all fixed), among them a click on dispose during a fade, stuck notes, an end-of-song detection that could leave the transport playing forever, and a practice loop that could leave the band silent while the state machine thought it was playing. It also noticed that one of our property tests had quietly become vacuous. Each fix got a regression test.
- **Sub-agents in parallel:** the backend pipeline and the real-time frontend core were built at the same time by two sub-agents against interface files written first; later a spec writer and a design critic ran side by side. The critic sampled pixel colours from screenshots and found, for example, target piano keys at 1.3:1 contrast in the hero frame.
- **Property-based testing:** fast-check on the matcher and state machine (octave/inversion invariance, never resume without a correct chord or a skip, one pause per checkpoint, resume exactly at the checkpoint) and Hypothesis on the analysis (segments ordered and label-consistent, tempo from jittered beats, which reproduced a real drift bug).
- **MCP:** a Playwright MCP server drove the running app for a live review of the waiting state and caught a clipped chord-strip label.
- **Hooks** (`.kiro/hooks/`): per-save engine tests and lint/type checks, and a `Stop` hook running `npm run verify` so a turn can't end on a red build.
- **One-command proof:** `npm run verify` runs lint, types, unit and property tests on both sides, a hosted-build check and the Playwright suite, including the hero-moment test. GitHub Actions runs the same command on every push.
