# Decisions

Each entry: what, why, what was rejected. Newest at the bottom.

## Machine inspection (M0, 2 Dec 22:50 UTC)
Found: Windows 11, PowerShell 5.1 (pwsh is only a Store alias), Node 24.13, npm 11.6 (`npm.ps1` blocked by execution policy, so scripts call `npm.cmd`/`npx.cmd` or run through `node scripts/*.mjs`), uv 0.11.3, FFmpeg 8.0.1, NVIDIA GeForce RTX 4050 Laptop GPU (6 GB, driver 621.40), AMD Ryzen 7 7445HS, 15.2 GB RAM, kiro-cli 3.8.1.
- **Python 3.11.14** via `uv python pin 3.11` (brief requirement; uv downloaded it).
- **PyTorch 2.5.1 + cu124** from the `pytorch-cu124` index on Windows, `pytorch-cpu` index on Linux (for the Docker image). Both indexes are `explicit = true` and selected with `[tool.uv.sources]` markers; `tool.uv.environments` limits the lock to win32-AMD64 and linux-x86_64. Rejected: newer torch (2.6+) because Demucs 4.0.1 is unmaintained and 2.5.1 + torchaudio 2.5.1 is the last combination known to work with its code; CPU-only on Windows because the GPU is there.
- First `uv add` failed: resolving every platform made uv memory-map a Linux aarch64 wheel and Windows ran out of paging file (os error 1455). Fix: the `environments` restriction above.
- `torch.cuda.is_available()` = True on the RTX 4050 (verified with `uv run python -c ...`).

## Demucs through its Python API, soundfile for I/O (M0)
`app/separation.py` calls `demucs.pretrained.get_model` + `demucs.apply.apply_model` and reads/writes audio with soundfile. Rejected: the Demucs CLI and `demucs.api` save helpers, which go through torchaudio's changing I/O layer (brief §8 trap). No problems were hit; the wrapper fallback was not needed.
Feasibility (30 s synthetic clip, first run, includes 80 MB weight download): load 22.2 s, separation 13.0 s on CUDA. Warm numbers are in `docs/measurements/pipeline.md`.

## Upload duration limit: 420 s (M5)
Measured realtime factors (htdemucs): 30.1x on the GPU for the full demo mix, 1.94x on this CPU for 30 s. A 420 s song is then about 14 s on the GPU and about 3.6 min on CPU (extrapolated, not measured). 7 minutes covers nearly all songs while keeping CPU-only hosts usable. Decoded stems in the browser: 122.3 MB for 4 stems x 79.6 s at 48 kHz (measured in headless Chromium), so 420 s is about 650 MB in the tab; above that browsers start to struggle. Configurable with `GHOSTBAND_MAX_DURATION_SEC`.

## Demo session: synthesised in code, 16-bit FLAC (M2)
`scripts/generate_demo.py` renders "Lantern Hollow": 84 BPM, A minor (Am F Dm E with the harmonic-minor E for the eerie pull), 79.6 s, four stems (drums, bass, FM electric piano keys, pad + theremin-like lead), swing 58%, timing jitter, reverb, fixed seed. FLAC because it decodes sample-accurately in browsers (MP3 encoder padding would shift stems against the chord timeline). Payload 14.29 MB. Rejected: WAV (about 28 MB), Opus/MP3 (padding).

## Piano: Salamander Grand Piano subset, CC BY 3.0 (M3)
22 MP3 samples (1.47 MB) self-hosted in `frontend/public/samples/salamander/` with `ATTRIBUTION.txt`. Licence verified at https://archive.org/details/SalamanderGrandPianoV3 and https://github.com/sfzinstruments/SalamanderGrandPiano. Falls back to a Tone.js synth piano if loading fails (the status bar says which one is playing). Note: MP3 here is fine because a sampler note start offset of a few ms is not a sync problem; stems are FLAC.

## Mute/solo semantics (M3)
Solo wins over mute: with any track soloed, only soloed tracks sound, even if muted. This lets the player solo the ghost track to hear the original part. Rejected: Pro Tools/Reaper "mute wins", which would make that gesture need two clicks.

## Ghost track = a gain value (M3)
The ghost track's gain is `ghostGuide x volume`, ghost guide default 0 (silent). Mute and solo still apply. Default ghost is the keys stem in the demo and "other" (where keys live) for 4-stem uploads; the player can pick any stem with "Play this".

## Adaptive timing constants (M4)
Window opens one beat before the change; grace 200 ms; fade out 30 ms; recognition hold 150 ms; fade in 60 ms; evidence window 400 ms; min confidence 0.5. Starting playback within 50 ms of a checkpoint waits immediately (the player counts the band in). Learn finalises a chord when the next checkpoint's window opens. All in `frontend/src/engine/adaptive/reducer.ts` `DEFAULT_CONFIG` and `checkpoints.ts`.

## Conductor clock loop: 10 ms setInterval, position from the audio clock (M4)
The reducer is ticked every 10 ms with `engine.getCurrentTime()` (AudioContext clock) and a wall time from `performance.now()`. Rejected: driving it from requestAnimationFrame, which stops in background tabs and is tied to rendering. Timers only decide *when* we look; *what* position we see always comes from the audio clock.

## Reviewer finding: end of song missed (M4)
The engine-reviewer agent found that `ended` fired only if a tick landed in the last 10 ms. Fixed by adding `BandEngine.isRunning` (raw transport flag) and checking after the tick. Covered by e2e `end of song: playback completes...`.

## MCP config could not be written by the agent (M1)
Writing `.kiro/settings/mcp.json` is blocked by a Kiro permission rule in this session. Screenshot reviews use Playwright directly (`frontend/e2e/screenshots.spec.ts`). The exact MCP config to add is in `docs/HUMAN_CHECKLIST.md`.

## Playwright browsers inside the repo (M1)
`PLAYWRIGHT_BROWSERS_PATH=0` (forced in `playwright.config.ts`), browsers in `frontend/node_modules`. The machine has a user-level `PLAYWRIGHT_BROWSERS_PATH=D:\caches\playwright` with an older Chromium; overriding keeps the project self-contained.

## Hook commands go through one Node script (M1)
Kiro does not document which shell runs hook commands on Windows, so each hook runs `node scripts/hooks/run.mjs <task>`, which works under cmd.exe and PowerShell 5.1 alike.

## Six-stem model opt-in (M6)
Landing page checkbox "Six stems (experimental)" sends `model=htdemucs_6s`. Ran for real once on the demo mix: 6.4 s for 79.6 s on CUDA (12.4x realtime; model load 19.6 s including the first download). The backend adds a warning to the manifest that its piano stem is weak.

## Cut: playback speed (M6)
Changing `AudioBufferSourceNode.playbackRate` also changes pitch (at 0.75x a song drops about 5 semitones), so the chords the player hears would no longer match the chords the matcher expects. Doing it properly needs a time-stretch (phase vocoder or WSOLA) applied to every stem, which is a new DSP component in the playback path of the hero moment. Rejected for risk; Adaptive Mode already gives the player all the time they need at each change. Next on the optional list (loop a section) was done instead.

## Practice loop, falling notes, electric piano (M6)
Built in the brief's optional order after the playback-speed cut. The loop lives in the pure reducer (`setLoop`; a wrap is a new pass that re-arms the loop's checkpoints and restarts the band at the loop start with a 15 ms fade). The Loop button takes the four chords from the one under the playhead, starting one beat early so the first chord's window is open at the wrap. Falling notes are drawn on a canvas from the audio clock (display only). The second sound is an FM electric piano (Tone.js, no samples). Known minor issue left: swapping instruments disposes the old one immediately, which can cut its release tail.

## MCP config added by the human (4 Dec)
The human wrote `.kiro/settings/mcp.json` (the agent was blocked). The Playwright MCP server was then used for one live review of the dev build; finding and fix in `docs/KIRO_USAGE.md`. The AudioContext autoplay warnings it reported are expected browser behaviour before the first user gesture and were not changed.

## Sound follows the part: synth bass (4 Dec)
The human noticed that taking the drums or bass still played the piano. Fix: a synth bass (Tone.js MonoSynth voices, two octaves below the key played) switches on automatically when the ghost stem is a bass stem, and the chosen sound comes back when the bass is given back. Guidance stays chords: there is no bass-line or drum transcription (out of scope). Drums keep the piano and the UI says so ('no drum sounds yet'). Rejected for now: a drum kit (its notes would not fit chord guidance) and root-only matching for bass (changes the matcher in the hero path).

## Drums (4 Dec, after the human asked)
Taking the drums stem switches the player to a synthesised drum kit (`engine/instrument/drums.ts`: Tone.js MembraneSynth, NoiseSynth, MetalSynth; keys map by pitch class, C kick, D snare, F# closed hat, F/G/A toms, B crash). A drum part has no chords, so the reducer got a pure `matchMode` config: `'anyHit'` counts any note struck after the window opened. The conductor sets it when the ghost stem is drums and resets it otherwise. The checkpoint rules (window one beat early, 200 ms grace, fresh-strike requirement, one pause per checkpoint) are unchanged and the property tests now include mode switches. Rejected: drum-pattern guidance (needs drum transcription, out of scope). This replaces the earlier 'drums keep the piano' choice.

## Doubled sound with MIDI (4 Dec)
The human heard piano plus drums (or bass) for each MiniLab note. Cause: the Playwright MCP browser the agent had left open on the demo also had MIDI access and played every note with its own piano; keyboard and mouse only reach the focused window, so they sounded right. Fixed by closing that browser. Kept as a documented limitation (README, checklist) instead of ignoring MIDI in unfocused tabs, because players often keep focus elsewhere (e.g. a DAW or the video recorder).

## Hosted backend on Cloud Run (4 Dec, by the human)
The human deployed `backend/Dockerfile` to Cloud Run (CPU, 30 MB upload limit) and rebuilt Pages with `VITE_API_BASE_URL` pointing to it. Checked by the agent: health, CORS for the Pages origin, the bundle, and a real upload through the live site (45 s excerpt, 48.6 s separation). `pipeline.spec.ts` was changed to wait for the loaded piano instead of `window.__ghostband`, which production builds don't ship, and to print the backend's stage timings. Storage is the instance's local disk, so it only works reliably with one instance.

## Rejected: YouTube link import (4 Dec)
Considered at the human's request and dropped together. Reasons: it would route copyrighted audio through the hosted demo (hackathon rule), YouTube's terms forbid downloading outside its own features, and downloaders are commonly blocked from data-center IPs such as Cloud Run, so it would be unreliable in front of judges. It was also out of scope in the brief. Uploading files you own stays the only input.
