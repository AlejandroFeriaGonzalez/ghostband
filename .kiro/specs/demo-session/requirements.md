# Requirements Document

## Introduction

The demo session is a short original piece of music, synthesised entirely in code, that GhostBand ships with. It has three jobs (brief §5): it is the built-in session behind "Try the demo" (labelled as a prepared demonstration), it is the ground truth the backend pipeline is measured against, and it is the fixture for every end-to-end test. Because the hosted build has no backend, the demo is also what judges hear and play.

The generator is `scripts/generate_demo.py` (run with `npm run demo:generate`). It writes four sample-aligned FLAC stems and a session manifest to `frontend/public/demo/`, plus the summed mix to `demo/out/mix.wav`. The manifest uses the same shape the backend returns for uploads, defined once per side in `frontend/src/manifest/types.ts` and `backend/app/models.py`.

## Glossary

- **Generator**: `scripts/generate_demo.py`, the deterministic synthesiser for the demo session ("Lantern Hollow").
- **Stem**: one instrument's audio track; the demo has `drums`, `bass`, `keys` and `lead`.
- **Session manifest**: the JSON document (`SessionManifest`) describing a session: stems, chord segments, beats, tempo, key, peaks, warnings.
- **Chord segment**: `{start, end, label, root, quality, pitchClasses, confidence}`; label `"N"` means no chord.
- **Peaks**: per-stem waveform envelope, max |sample| per bucket at `peaksPerSecond` buckets per second.
- **Demo payload**: every file in `frontend/public/demo/`.
- **Ground-truth mix**: `demo/out/mix.wav`, the exact sum of the four stems.

## Requirements

### Requirement 1: An original, reproducible piece that fits the brief

**User Story:** As a judge or first-time player, I want a short original song with a clear chord progression, so that I can try GhostBand without uploading anything and without copyright problems.

#### Acceptance Criteria

1. THE Generator SHALL render a piece whose duration is between 60 and 90 seconds.
2. THE Generator SHALL use a tempo between 70 and 95 BPM and record it as `tempoBpm` in the manifest.
3. THE Generator SHALL use a minor key and record it as `key` with `mode` `"minor"`.
4. THE Generator SHALL use only major and minor triads, with at least 12 chord segments and each chord lasting at least two beats.
5. THE Generator SHALL produce identical output on every run by using a fixed random seed and no third-party audio.

### Requirement 2: Four sample-aligned stems in a sample-accurate format

**User Story:** As a player, I want the demo's instruments to stay locked together and in time with the chord timeline, so that the chord guidance matches what I hear.

#### Acceptance Criteria

1. THE Generator SHALL write exactly four stems with ids `drums`, `bass`, `keys` and `lead`.
2. THE Generator SHALL encode every stem as FLAC at the manifest's `sampleRate`.
3. THE Generator SHALL give every stem the same number of frames, and that length divided by the sample rate SHALL equal `durationSec` within 1 ms.
4. THE Demo payload SHALL total less than 15,000,000 bytes.

### Requirement 3: A manifest with exact ground truth

**User Story:** As a developer, I want the manifest to hold the exact chord timeline, beat grid, tempo, key and waveform peaks, so that the engine, the UI and the backend measurements all use the same truth.

#### Acceptance Criteria

1. THE Generator SHALL write `frontend/public/demo/manifest.json` with `source` `"demo"`, `schemaVersion` 1 and confidence 1.0 on every chord segment and on the key.
2. THE Generator SHALL start every non-`"N"` chord segment on a beat of the manifest's beat grid (within 0.1 ms).
3. WHEN two consecutive chords in the composition have the same label, THE Generator SHALL merge them into one segment.
4. THE Generator SHALL end the chord list with an `"N"` segment covering the reverb tail after the last chord.
5. THE Generator SHALL give each stem exactly ceil(frames / (sampleRate / peaksPerSecond)) peak values.
6. THE Generator SHALL give every chord segment `pitchClasses` equal to the triad of its `root` and `quality`.

### Requirement 4: One manifest shape on both sides

**User Story:** As a developer, I want the demo and the backend to share one validated manifest shape, so that stems from other sources (for example exported from FL Studio) can be dropped in without code changes.

#### Acceptance Criteria

1. THE backend `SessionManifest` model SHALL accept the demo manifest without errors.
2. THE frontend `validateManifest` function and the backend `SessionManifest` model SHALL both reject chord segments whose `end` is not after `start`, whose `pitchClasses` disagree with `root` and `quality`, or that overlap the previous segment.
3. THE frontend and backend SHALL both reject beat lists that are not strictly increasing and stem lists that are empty or contain duplicate ids.
4. IF the demo manifest fails frontend validation THEN THE System SHALL refuse to open the session and show the validation error instead of playing.
5. THE repository SHALL document in `demo/README.md` how to replace the demo with other stems and a hand-written manifest.

### Requirement 5: The demo is a labelled, prepared demonstration

**User Story:** As a user, I want to know that the demo is prepared data, so that I never mistake it for analysis of my own song.

#### Acceptance Criteria

1. WHEN the demo session is open, THE Studio SHALL show the label "Prepared demonstration".
2. THE System SHALL load the demo only from the "Try the demo" route (`#/demo`) and never in place of an upload's results.
3. THE System SHALL load the demo from static files relative to the app's base URL, so that it works with no backend.

### Requirement 6: Ground truth for the backend

**User Story:** As the developer measuring the pipeline, I want the exact mix of the demo stems, so that separation and analysis results can be compared against known answers.

#### Acceptance Criteria

1. THE Generator SHALL write `demo/out/mix.wav`, the clipped sum of the four stems at the same sample rate and length.
2. WHEN real Demucs separation runs on a slice of the ground-truth mix, THE separated drums and bass SHALL each correlate above 0.8 with the true drums and bass stems.
