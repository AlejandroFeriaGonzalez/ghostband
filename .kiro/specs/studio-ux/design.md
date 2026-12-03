# Design Document

## Overview

The UI is a hash-routed React 19 app (`ui/App.tsx`) with three screens. The studio creates one `Conductor` per session in an effect (so StrictMode's double mount disposes the first one), installs the `window.__ghostband` debug handle in dev and test builds, and renders `StudioView`. React reads the conductor through `useSyncExternalStore(conductor.subscribe, conductor.getSnapshot)`; the snapshot changes only on discrete events (state changes, notes, mixer edits). Anything that moves continuously (time readout, playhead, current chord index) is read in `requestAnimationFrame` from `conductor.getPosition()`, which comes from the audio clock, and written to the DOM directly or re-rendered only when the chord index changes.

Hosting: `vite.config.ts` reads `GHOSTBAND_BASE` for the public base path; `services/api/client.ts` reads `VITE_API_BASE_URL` (empty in production and test builds, `http://localhost:8000` in `.env.development`). With no base URL the app is a pure static site: the demo is static files under `public/demo/`, the piano samples are under `public/samples/salamander/`.

## Architecture

```mermaid
flowchart TD
  hash["window.location.hash"] --> app["App: parseHash"]
  app -->|"#/"| landing["Landing\ncheckBackend()"]
  app -->|"#/upload"| proc["Processing(file)\nuploadSong (XHR progress) + getSong poll 1 s"]
  app -->|"#/demo"| sr["StudioRoute(demo)\nloadDemoSession()"]
  app -->|"#/song/id"| sr2["StudioRoute(song)\ngetSong -> sessionFromStatus"]
  sr2 -->|not ready| proc2["Processing(id)"]
  sr --> studio["Studio: new Conductor(manifest)\ninstallDebugHandle"]
  sr2 --> studio
  studio --> view["StudioView\nuseSnapshot + rAF readers"]
  view --> t["Transport"]
  view --> tr["Tracks: mixer, Waveform canvas,\nChordLane, TimeRuler, playhead"]
  view --> wb["WaitingBanner"]
  view --> cs["ChordStrip"]
  view --> pi["Piano C2..C6"]
  view --> sb["StatusBar"]
  view --> st["SettingsPanel (side panel)"]
```

## Components and Interfaces

- `Landing({onUpload})`: backend check on mount; drop zone and hidden file input (`accept=".mp3,.wav,audio/mpeg,audio/wav"`, `data-testid="upload-input"`); "Try the demo" (`data-testid="try-demo"`); `BackendNote` (`data-testid="backend-note"`) for `unconfigured` and `unreachable`.
- `Processing({file} | {id, initial})`: phases `uploading` (bytes from `xhr.upload.onprogress`), `polling`, `error`. Stage list with `is-done`, `is-active`, `is-failed`; percentage bar only on Uploading; `is-indeterminate` bar and "N s elapsed" on backend stages; `retrySong` for retryable backend failures, a fresh upload for upload failures.
- `StudioRoute({source})`: loading, processing, session or error states.
- `StudioView`: header with `MidiChip`, `Transport`, `Tracks`, `WaitingBanner`, `SettingsPanel`, `ChordStrip`, the guide column and `Piano`, `StatusBar`; `useStudioShortcuts`; `computeGuidance` picks the target chord (active checkpoint when its window is open or the band waits, the recognised chord, else the chord under the playhead).
- `Transport`: `data-testid` `play`, `stop`, `time`, `mode-jam|learn|adaptive`.
- `Tracks`: rows with `strip-<id>`, `mute-<id>`, `solo-<id>`, `part-<id>`, `ghost-guide`; `Waveform` draws peaks on one shared scale with a square-root curve and redraws on resize; `onSeek` maps the pointer x to song time.
- `ChordStrip`: nine chords from the previous one; classes `is-current`, `is-next`, `is-past`, `is-target`, `is-uncertain`, `o-<outcome>`.
- `Piano`: keys `data-midi`; states `is-target`, `is-held`, `is-correct`, `is-wrong`; pointer down, up, leave and enter (glissando); forgets pointer presses released elsewhere.
- `WaitingBanner`: `data-testid` `waiting-banner`, `waiting-chord`, `skip`; `role="status"`, `aria-live`.
- `StatusBar`: `data-testid` `accuracy`, `status-chord`; accuracy = on time / judged.
- `SettingsPanel`: an `aside` next to the tracks (not a modal); `midi-device`, `relaxed`; latency hint in `localStorage` key `gb.latencyHint`, applied by reloading.
- `styles.css`: CSS variables (`--accent #9b7bff`, `--ok #4ade80`, `--err #ff6a45`, `--stem-*`), `band-breathe` animation on non-ghost tracks while waiting, `prefers-reduced-motion` block.

## Data Models

```ts
type Route = { name: 'landing' } | { name: 'demo' } | { name: 'song'; id: string } | { name: 'upload' };
interface ConductorSnapshot {
  load: LoadState; status: Status; mode: Mode; relaxed: boolean;
  checkpoints: readonly Checkpoint[]; cpIndex: number; windowOpen: boolean; liveMatch: MatchResult;
  outcomes: readonly (Outcome | null)[]; stats: Stats; inputHint: string | null; held: readonly number[];
  tracks: readonly TrackView[]; ghostId: string | null; ghostGuide: number; feedback: FeedbackView | null;
  midi: MidiStatus; instrument: { name: string; voice: 'sampled' | 'synth' } | null;
  latency: LatencyReport | null; octave: number; decodedMB: number | null;
}
```

## Correctness Properties

Invariants of the UI, each with the check that covers it today:

- The UI never drives timing: position comes from `conductor.getPosition()` in `requestAnimationFrame`, and the engine state machine runs without React (structural; enforced for `engine/adaptive` by ESLint, reviewed for the rest by the `engine-reviewer` agent).
- Pause freezes the displayed position and play advances it (smoke.spec.ts 'studio in Jam: ...').
- While waiting, the position does not move by more than 1 ms in a second (hero.spec.ts 'Adaptive: the band waits ...').
- Learn never pauses the band (smoke.spec.ts 'Learn: ...').
- No console errors on any tested screen (every e2e test asserts `watchConsole(page)` is empty).
- Percentages appear only for measured upload bytes (code review of `Processing.tsx`; no automated test).

## Error Handling

- Backend absent: upload disabled with the exact reason and commands; the demo stays available.
- Upload errors (network, 4xx detail text) and pipeline errors (backend `error`, `retryable`, `failedStage`) are shown on the Processing page; 404 while polling says the song may have been deleted.
- Invalid or missing manifests show a specific message with "Back" and "Open the demo".
- Stem load errors show "Could not load the stems: <message>" with Retry (page reload).
- MIDI unsupported or denied is shown in the chip and the settings panel; the computer keyboard and on-screen keys keep working.

## Testing Strategy

- `e2e/smoke.spec.ts`: landing (tagline, demo action, disabled upload, backend note), Jam transport and mute, ghost label, Learn feedback and accuracy, end of song.
- `e2e/hero.spec.ts`: waiting banner text, expected chord, held position, wrong chord, resume, skip button, disconnect hint, on-screen keys with the real mouse.
- `e2e/screenshots.spec.ts` (opt-in, `SCREENSHOTS=1`): writes `docs/screenshots/*.png` at 1440×900 for landing, Jam, Learn, Adaptive waiting, wrong chord, recognised and settings. Visual quality is judged by a person or agent looking at these images; the test only fails on console errors.
- `e2e/pipeline.spec.ts` (opt-in, `PIPELINE_E2E=1` with a running backend and dev server): upload, real stages, studio with separated stems; writes `processing.png` and `studio-upload.png`.
- All Playwright tests run against the test build (static, no backend) in Chromium with autoplay allowed.
- Not covered by any automated test: the Processing page's states, timeline click-to-seek, solo and volume through the UI, ghost-guide gain, shortcuts, settings controls, reduced motion, the production build without the debug handle, and the GitHub Pages workflow (not yet created).
