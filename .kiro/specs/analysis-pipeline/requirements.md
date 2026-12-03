# Requirements Document

## Introduction

The analysis pipeline turns an uploaded recording into a GhostBand session (brief §8): it separates the instruments with Demucs (PyTorch), tracks beats and tempo on the mix, recognises chords and the key on the harmonic stems with classical DSP (librosa), and returns the same session manifest the demo uses. It is a small FastAPI service in `backend/app/` with local filesystem storage and one in-process worker (concurrency one); there is no database, queue service or cloud dependency. It is measured against the demo session's ground truth by `scripts/measure_pipeline.py` (results in `docs/measurements/pipeline.md`).

## Glossary

- **API**: the FastAPI app built by `create_app(settings, separator_factory)` in `app/main.py`.
- **Worker**: `Worker` in `app/worker.py`, a single background thread processing one song at a time.
- **Separator**: `Separator` in `app/separation.py`, which loads a Demucs model once and runs it through `demucs.apply.apply_model`.
- **Stage**: `queued`, `separating`, `analysing_rhythm`, `detecting_chords`, `preparing`, `ready` or `failed`.
- **SongStatus**: the JSON returned by `GET /api/songs/{id}`: stage, stages done, error, retryable, failed stage, model, duration, measured timings and, when ready, the manifest.
- **Harmonic stems**: every separated stem except `drums` and `vocals`.
- **Song id**: the first 32 hex digits of sha256(file sha256 | model | analysis version).
- **Analysis version**: `ANALYSIS_VERSION = "ghostband-analysis-1"` in `app/__init__.py`.

## Requirements

### Requirement 1: Upload validation

**User Story:** As a user, I want my upload accepted or rejected quickly with a clear reason, so that I know what to fix.

#### Acceptance Criteria

1. IF the file extension is not one of `.mp3`, `.wav`, `.flac`, `.ogg`, `.m4a` THEN THE API SHALL respond 415 naming the extension.
2. IF the upload is larger than the configured limit (`GHOSTBAND_MAX_UPLOAD_MB`, default 60) THEN THE API SHALL respond 413, refusing from `Content-Length` before reading the body when it is far over.
3. IF the content cannot be decoded as audio THEN THE API SHALL respond 415.
4. IF the recording is shorter than 1 s or longer than the configured limit (`GHOSTBAND_MAX_DURATION_SEC`, default 420 s) THEN THE API SHALL respond 422 stating the limit.
5. IF the file is empty THEN THE API SHALL respond 400; IF the model is not `htdemucs` or `htdemucs_6s` THEN THE API SHALL respond 422 listing the valid models.
6. WHEN an upload is rejected, THE API SHALL leave no files behind.
7. WHEN an `.m4a` file is uploaded and FFmpeg is on the PATH, THE API SHALL convert it to WAV before processing.
8. WHEN a valid upload arrives, THE API SHALL respond 202 with the song id and enqueue the song.

### Requirement 2: Processing stages and status

**User Story:** As a user, I want to see which real stage my song is in and what failed, so that the processing page never pretends.

#### Acceptance Criteria

1. THE Worker SHALL move a song through `queued`, `separating`, `analysing_rhythm`, `detecting_chords`, `preparing` and `ready` in that order, recording each finished stage in `stagesDone`.
2. THE Worker SHALL record the measured wall-clock seconds of each stage in `timings`.
3. IF a stage fails THEN THE Worker SHALL set stage `failed`, `failedStage`, a specific human-readable `error` naming the stage, and `retryable`, and clear the manifest.
4. WHEN `POST /api/songs/{id}/retry` is called on a failed, retryable song, THE API SHALL re-queue it; on any other song THE API SHALL respond 409.
5. WHEN the server restarts, THE Worker SHALL keep finished songs, re-queue songs that never started, and mark interrupted songs `failed` and retryable with an error saying the server restarted.
6. THE Worker SHALL process at most one song at a time.

### Requirement 3: Storage, caching and safe paths

**User Story:** As the operator, I want uploads stored safely and reused, so that a repeated upload is instant and no request can read outside a song's folder.

#### Acceptance Criteria

1. WHEN the same file is uploaded again with the same model and analysis version, THE API SHALL respond 200 with the existing id and `cached: true`; a different model SHALL produce a different id.
2. THE API SHALL store each song under `<data>/songs/<id>/` using only server-chosen names, never the client's file name.
3. IF a song id or stem name does not match the strict patterns (`[0-9a-f]{32}`, `[a-z][a-z0-9_]{0,31}`) or resolves outside the song folder THEN THE API SHALL respond 400 or 404 without reading the file.
4. WHEN `GET /api/songs/{id}/stems/{name}` is called on a ready song for a stem in its manifest, THE API SHALL return the FLAC with content type `audio/flac`; for an unknown stem THE API SHALL respond 404, and for a song that is not ready 409.
5. WHEN `DELETE /api/songs/{id}` is called, THE API SHALL remove the song's folder and later requests SHALL get 404; IF the song is being processed THEN THE API SHALL respond 409.
6. THE API SHALL allow cross-origin requests only from the configured origins.
7. WHEN `GET /api/health` is called, THE API SHALL return status, version, device, default model and the upload limits.

### Requirement 4: Source separation

**User Story:** As a player, I want the real instruments separated and truthfully labelled, so that I can mute the part I want to play.

#### Acceptance Criteria

1. THE Separator SHALL default to the four-stem `htdemucs` model; `htdemucs_6s` SHALL be an opt-in whose manifest carries a warning that it is experimental and its piano stem weak.
2. THE Separator SHALL call Demucs through its Python API and do all file reading and writing with soundfile, never through torchaudio.
3. THE Separator SHALL load each model once and reuse it, and use the GPU when available and the CPU otherwise.
4. THE Worker SHALL label four-stem output truthfully: "Drums", "Bass", "Other (keys, guitars, synths)", "Vocals".
5. IF separation returns stems of different lengths THEN THE Worker SHALL fail the song as a non-retryable bug.
6. WHEN run on the demo mix, THE separated stems SHALL have the same length as the input with zero alignment lag, and the drums and bass stems SHALL each correlate best with their true source.

### Requirement 5: Rhythm analysis

**User Story:** As a player, I want the beat grid and tempo of my song, so that checkpoints open one beat before each chord change.

#### Acceptance Criteria

1. THE analysis SHALL track beats on the full mix and compute the tempo from a least-squares line through the beat times, tolerating missed beats.
2. WHEN the beats are jittered by up to ±12 ms and quantised to the onset hop, with up to 10 missing, THE tempo SHALL be within 1% of the true tempo for 60 to 180 BPM.
3. IF the recording is too short or too quiet THEN THE analysis SHALL return no tempo, no beats and a warning.
4. IF the beat is irregular (coefficient of variation above 0.15) or fewer than 4 beats are found THEN THE analysis SHALL add a warning that the grid may be unreliable.

### Requirement 6: Chord recognition

**User Story:** As a learner, I want the chord timeline of my song as clean major and minor triads with honest confidence, so that the guidance is right and uncertainty is visible.

#### Acceptance Criteria

1. THE analysis SHALL recognise chords on the sum of the harmonic stems (no drums, no vocals), synchronised to the beat grid.
2. THE analysis SHALL estimate tuning, compute CQT chroma, aggregate it per beat by median, and score each step against the 24 major and minor triads plus "no chord".
3. THE analysis SHALL smooth the label sequence with Viterbi decoding, merge repeats, and absorb segments shorter than 0.9 beat into their longer neighbour.
4. THE analysis SHALL output segments that are ordered, contiguous, non-overlapping, cover the analysed span, carry no two equal neighbours, and have label, root, quality and pitch classes that agree, with confidence in [0, 1].
5. WHEN the input is silence or has no harmonic content, THE analysis SHALL return a single `"N"` segment and a warning.
6. WHEN more than 25% of the voiced timeline has confidence below 0.5, THE analysis SHALL add a warning with that percentage.
7. WHEN run on the demo mix, THE time-weighted major/minor chord accuracy SHALL be at least 85%.

### Requirement 7: Key estimation

**User Story:** As a player, I want the key only when it is reliable, so that a wrong key is never shown as fact.

#### Acceptance Criteria

1. THE analysis SHALL estimate the key with Krumhansl-Kessler profiles over the duration-weighted beat chroma.
2. THE analysis SHALL report the key only when the best correlation is at least 0.6 and beats the runner-up by at least 0.05; otherwise `key` SHALL be `null` and a warning SHALL give the best guess and margin.

### Requirement 8: Session manifest output

**User Story:** As the frontend, I want the backend's result in exactly the demo's manifest shape, so that the studio opens uploads and the demo the same way.

#### Acceptance Criteria

1. WHEN a song is ready, THE Worker SHALL return a `SessionManifest` with `source: "upload"`, the stems as 16-bit FLAC URLs under `/api/songs/{id}/stems/`, peaks at 50 per second, chords, beats, tempo, key or null, analysis version, separation model label and warnings.
2. THE manifest SHALL always include the warning "Chords are simplified to major and minor triads."
3. THE manifest SHALL pass the same validators as the demo manifest.

### Requirement 9: Measured performance and limits

**User Story:** As the developer, I want measured timings and memory, so that the upload limit and every quoted number come from a real run.

#### Acceptance Criteria

1. THE measurement script SHALL time a 30-second excerpt and the full demo mix on the GPU and a 30-second excerpt on the CPU, and write the results to `docs/measurements/pipeline.md` and `pipeline.json`.
2. THE default upload duration limit SHALL be derived from the measured realtime factors and documented in `docs/DECISIONS.md`.

### Requirement 10: Deployable backend

**User Story:** As the operator, I want to run the backend on a CPU container host, so that uploads can work outside the dev machine.

#### Acceptance Criteria

1. THE repository SHALL contain `backend/Dockerfile` that installs the locked CPU PyTorch build with uv, bakes the `htdemucs` weights in, runs as a non-root user and serves `uvicorn app.main:app` on port 8000 with a health check.
2. WHEN the image is built and run, THE container SHALL answer `GET /api/health`.
3. THE backend SHALL start locally with one command (`npm run backend`).
