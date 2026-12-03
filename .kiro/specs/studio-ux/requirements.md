# Requirements Document

## Introduction

This spec covers GhostBand's screens (brief §3 user journey, §9 interface): the landing page, the processing page for uploads, and the studio with transport, stem mixer and waveforms, chord strip, piano, status bar, settings and the waiting state. It also covers the hosted static build (brief §8), in which the demo works fully with no backend. The UI lives in `frontend/src/ui/`, is React, and talks to the engine only through the `Conductor`'s public API and its `subscribe`/`getSnapshot` store; it reads the playhead position in `requestAnimationFrame` and never owns timing.

## Glossary

- **Landing**: `ui/Landing.tsx`, route `#/`.
- **Processing page**: `ui/Processing.tsx`, route `#/upload` (and shown for `#/song/<id>` while not ready).
- **Studio**: `ui/Studio.tsx` with components in `ui/studio/`, routes `#/demo` and `#/song/<id>`.
- **Ghost track**: the stem the player plays; its gain is `ghostGuide × volume`, so it is silent by default.
- **Ghost guide**: the slider that keeps the original player faintly audible.
- **Waiting banner**: `WaitingBanner` in `ui/studio/Panels.tsx`, shown in `WAITING_FOR_CHORD` and `CHORD_RECOGNIZED`.
- **Backend state**: `unconfigured` (no `VITE_API_BASE_URL`), `unreachable` or `ok`, from `checkBackend()`.
- **Test build**: `vite build --mode test`, the static build the Playwright suite runs against (no backend, `window.__ghostband` present).

## Requirements

### Requirement 1: Landing page

**User Story:** As a first-time visitor, I want to understand GhostBand in one screen and start either with the demo or my own song, so that I can get to playing quickly.

#### Acceptance Criteria

1. THE Landing SHALL show the logo, the tagline "Your favorite band is missing one member: you.", one paragraph of explanation, and a short description of Jam, Learn and Adaptive.
2. THE Landing SHALL offer a "Create your virtual band" upload action accepting MP3 or WAV by file picker or drag and drop, and a "Try the demo" action.
3. IF no backend is configured or reachable THEN THE Landing SHALL disable the upload action, say so plainly, point to the demo and show the two commands `npm run backend` and `npm run dev`.
4. IF a dropped or chosen file is not MP3 or WAV, or exceeds the backend's size limit, THEN THE Landing SHALL show a specific error and not upload.
5. WHEN a backend is reachable, THE Landing SHALL show its device, model and duration limit.
6. WHEN a backend is reachable, THE Landing SHALL offer an unchecked "Six stems (experimental)" option that, when checked, uploads with the `htdemucs_6s` model and says that its piano stem is known to be weak.

### Requirement 2: Processing page

**User Story:** As a user who uploaded a song, I want to see the real stages and honest progress, so that I trust what the app tells me.

#### Acceptance Criteria

1. THE Processing page SHALL show the song name and the stages Uploading, Separating instruments, Analysing rhythm, Detecting chords and Preparing your band, marking each as done, active or failed from the backend's status.
2. THE Processing page SHALL show a percentage only for the upload (measured bytes) and an indeterminate indicator with elapsed seconds for backend stages.
3. WHEN a stage is done and the backend measured its duration, THE Processing page SHALL show that duration.
4. IF processing fails THEN THE Processing page SHALL show the backend's specific error, a Retry button when the error is retryable, and links back and to the demo.
5. WHEN the song is ready, THE Processing page SHALL open the studio for it.

### Requirement 3: Studio layout and transport

**User Story:** As a player, I want one screen with everything I need, so that I never leave the studio while practising.

#### Acceptance Criteria

1. THE Studio SHALL show a header with the logo, song name, a "Prepared demonstration" badge for the demo or "Your upload" with the model for uploads, an analysis-notes badge when the manifest has warnings, a MIDI status chip and a Settings button.
2. THE Studio SHALL show a transport with play/pause and stop, the current time read from the audio clock in `requestAnimationFrame`, the duration, the BPM, the key when known, and a Jam / Learn / Adaptive switch.
3. THE Studio SHALL show one row per stem with mute, solo and volume, aligned with a waveform drawn on a canvas from the manifest's peaks on a shared timeline with a chord lane, a time ruler and a playhead.
4. WHEN the user clicks or taps the timeline, THE Studio SHALL seek to that time.
5. THE Studio SHALL show a chord strip with the previous, current and next chords marked, outcomes per chord, and low-confidence chords marked "uncertain".
6. THE Studio SHALL show a status bar with the instrument name (and "(synth)" for the fallback), the current chord, and the mode with accuracy.
7. THE Studio SHALL support Space for play/pause, the right arrow for skip and 1, 2, 3 for the modes, ignoring them in form fields.
8. IF the stems fail to load THEN THE Studio SHALL show the error and a Retry button.

### Requirement 4: Ghost track

**User Story:** As a learner, I want to pick the part I play and keep the original player faintly audible if I need it, so that the app's name is literal.

#### Acceptance Criteria

1. WHEN a session opens, THE Studio SHALL make the keys or piano stem the ghost track, or the "other" stem when there is none.
2. THE Studio SHALL mark the ghost track "your part", draw it translucent, and replace its volume slider with a "guide" slider defaulting to 0.
3. WHEN the user presses "Play this" on a stem, THE Studio SHALL make it the ghost track; "Return" SHALL give it back to the band.
4. THE ghost track's gain SHALL be the ghost guide times its volume, with mute and solo still applying.

### Requirement 5: Guidance in Learn and Adaptive

**User Story:** As a learner who cannot read sheet music, I want to see which chord to play and which keys to press, and whether I got it, so that I learn by playing.

#### Acceptance Criteria

1. WHILE in Learn or Adaptive mode, THE Studio SHALL show the target chord name and highlight its keys on the piano in purple.
2. WHILE in Learn or Adaptive mode, THE piano SHALL colour held keys green when they belong to the target chord and orange-red when they do not; in Jam it SHALL show held keys without judgement.
3. THE Studio SHALL show the live match as "yes", "keep going" or "not that one".
4. WHILE in Learn or Adaptive mode, THE status bar SHALL show the running accuracy as "<n>% on time" and counts of on time, after wait, not landed and skipped.
5. THE piano SHALL span C2 to C6 with white and black keys and note names on the Cs.

### Requirement 6: The waiting state

**User Story:** As a player, I want the moment the band waits for me to be unmistakable, even in a silent screenshot, so that I know exactly what to do.

#### Acceptance Criteria

1. WHILE the engine is in `WAITING_FOR_CHORD`, THE Studio SHALL show the line "Your band is waiting for you.", the expected chord in large type with its note names, an animated listening indicator and a Skip button.
2. WHILE waiting, THE Studio SHALL dim the band's tracks with a slow "breathing" animation and highlight the playhead held at the chord change.
3. WHILE waiting, THE waiting banner SHALL show "Keep going." for an incomplete chord and "Not that one. Try again." for a wrong one.
4. IF the MIDI device disconnects while waiting THEN THE waiting banner SHALL show the input hint.
5. WHEN the chord is recognised, THE banner SHALL switch to a brief green confirmation ("There it is.") before the band resumes.

### Requirement 7: Settings

**User Story:** As a player, I want to choose my MIDI input, relax matching and see real latency numbers, so that I can set up the room to suit me.

#### Acceptance Criteria

1. THE settings panel SHALL show the MIDI state (unsupported, idle with a Connect button, requesting, denied with the reason and Try again, or a device picker).
2. THE settings panel SHALL offer the relaxed-matching checkbox, the audio latency mode (interactive, balanced, playback; stored and applied on reload), the browser-reported base and output latency ("not reported" when absent), the sample rate, the decoded stem size and a piano volume slider.
3. THE settings panel SHALL explain the computer-keyboard layout and shortcuts.

### Requirement 8: Visual design

**User Story:** As a judge, I want a coherent, professional-looking product, so that GhostBand reads as complete rather than a prototype.

#### Acceptance Criteria

1. THE UI SHALL use a near-black background, one purple accent, a colour per stem kind, green for success and orange-red for errors, with self-hosted fonts (Inter, Space Grotesk, JetBrains Mono).
2. THE UI SHALL not use modal dialogs, pumpkins, cobwebs, glassmorphism or particles.
3. WHERE the user prefers reduced motion, THE UI SHALL shorten animations to a single near-instant step and use a static dim for the waiting tracks.
4. WHEN the app runs at 1440×900, THE landing, processing, studio (each mode) and waiting screens SHALL be free of console errors and of broken or cramped layout.

### Requirement 9: Hosted static build

**User Story:** As a judge without PyTorch, I want a URL where the demo and the hero moment work with no backend, so that I can try GhostBand in a browser.

#### Acceptance Criteria

1. THE frontend SHALL build to a static site whose API base URL (`VITE_API_BASE_URL`) and public base path (`GHOSTBAND_BASE`) are build-time settings.
2. WHEN built without an API base URL, THE static site SHALL play the demo in every mode, including the hero moment, with no backend.
3. THE repository SHALL contain a GitHub Actions workflow that builds the static site and publishes it to GitHub Pages with a configurable base path.

### Requirement 10: Uploads in the studio

**User Story:** As a user with my own song, I want the studio to open my separated stems and detected chords, so that I can play along with my band.

#### Acceptance Criteria

1. WHEN `#/song/<id>` is opened for a ready song, THE Studio SHALL validate the backend manifest and open it with the "Your upload" badge and the backend's stems.
2. WHEN `#/song/<id>` is opened for a song that is not ready, THE System SHALL show the Processing page for it.
3. IF the backend manifest is invalid or the song is missing THEN THE System SHALL show a specific error with links back and to the demo.

### Requirement 11: Practice loop

**User Story:** As a learner stuck on one phrase, I want to loop it with one click, so that I can repeat a hard change until I have it.

#### Acceptance Criteria

1. THE Studio transport SHALL offer a "Loop phrase" button that, when pressed, loops from one beat before the chord under the playhead through the end of the fourth chord from there.
2. WHILE a loop is set, THE Studio SHALL show its start and end on the button and highlight the looped region on the timeline, and playback SHALL wrap from the loop end back to the loop start without stopping.
3. WHEN the loop button is pressed again, THE Studio SHALL clear the loop.
