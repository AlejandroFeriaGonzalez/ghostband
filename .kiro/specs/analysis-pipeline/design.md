# Design Document

## Overview

The backend is deliberately small: a FastAPI app with five song endpoints plus health, a filesystem store, and one worker thread. The two "Frankenstein" halves meet in `app/worker.py`: a PyTorch source-separation network (Demucs v4 `htdemucs`) produces stems, and classical DSP in `app/analysis.py` analyses them. Everything is dependency-injected through `create_app(settings, separator_factory)`, so tests replace the network with a deterministic double while the real analysis, storage, worker and validation run.

Stack (pinned in `backend/pyproject.toml`, Python 3.11 via uv): `torch==2.5.1`, `torchaudio==2.5.1` (CUDA 12.4 index on Windows, CPU index on Linux), `demucs==4.0.1`, FastAPI, Pydantic 2, librosa, NumPy, SciPy, soundfile, uvicorn.

## Architecture

```mermaid
flowchart TD
  client["Frontend Processing page"] -->|POST /api/songs multipart| api["FastAPI app (main.py)"]
  api -->|size, extension, decode, duration checks| inc["data/songs/.incoming/up-*"]
  inc -->|sha256 + model + ANALYSIS_VERSION| store["Storage: data/songs/<id>/\ninput.ext, meta.json, status.json"]
  api -->|enqueue id| q["queue.Queue"]
  q --> w["Worker thread (concurrency 1)"]
  w -->|read_audio (soundfile)| sep["Separator: demucs apply_model\nGPU if available"]
  sep --> stems["stems: drums, bass, other, vocals"]
  w -->|mix| rhythm["analyse_rhythm: librosa beat_track\n+ tempo_from_beats line fit"]
  stems -->|bass + other| harm["analyse_harmony: HPSS, tuning,\nCQT chroma, beat-sync median,\n24 triads + N, Viterbi, segments, key"]
  rhythm --> harm
  harm --> man["SessionManifest"]
  stems -->|write_audio FLAC + peaks| store
  man --> store
  client -->|GET /api/songs/id (poll 1 s)| api
  client -->|GET /api/songs/id/stems/name| api
```

## Components and Interfaces

### API (`app/main.py`)

| Method and path | Result |
|---|---|
| `GET /api/health` | `Health {status, version, device, model, maxDurationSec, maxUploadMb}` |
| `POST /api/songs` (form `file`, optional `model`) | 202 `UploadAccepted {id, cached: false}`, or 200 with `cached: true` |
| `GET /api/songs/{id}` | `SongStatus` |
| `GET /api/songs/{id}/stems/{name}` | FLAC file |
| `POST /api/songs/{id}/retry` | 202, or 409 if not failed or not retryable |
| `DELETE /api/songs/{id}` | 204, or 409 while processing |

Upload steps: model check → extension allow-list → stream to a temp folder with a running size limit and sha256 → FFmpeg conversion for `.m4a` → `_decode_check` (libsndfile header plus the first second, duration bounds) → cache lookup under the storage lock → move into the song folder → `new_status` → enqueue. The temp folder is always removed. A middleware rejects far-oversized bodies from `Content-Length`. The display title comes from the client file name with control characters stripped; it is never used in a path.

### Storage (`app/storage.py`)

`song_id_for`, `check_song_id`, `check_stem_name`, `Storage.song_dir/stem_path` (resolved and checked to stay inside the root), atomic `status.json` writes with retries for Windows file locks, and an `RLock` around status reads and writes (a test caught a spurious 404 from a concurrent replace on Windows).

### Worker (`app/worker.py`)

`Worker.start()` runs `recover()` then one daemon thread. `process(id)` advances stages, times each one with `time.perf_counter()`, separates, analyses rhythm on the original mix at its own sample rate, sums the harmonic stems (`NON_HARMONIC_STEMS = {"drums", "vocals"}`), writes FLAC stems and peaks, and builds the manifest. `describe_error(exc, stage)` turns exceptions into specific messages ("Ran out of memory while separating instruments. ..."). Stem labels come from `STEM_LABELS[model]`.

### Separator (`app/separation.py`)

Lazy model load through `demucs.pretrained.get_model`, weights cached under `data/models` (`TORCH_HOME`). `separate_array` resamples to the model rate if needed, normalises by the mix's mean and std, runs `apply_model(shifts=1, split=True, overlap=0.25)`, de-normalises, and frees CUDA cache. A lock keeps it to one separation at a time. Also a CLI for timing runs.

### Analysis (`app/analysis.py`)

- Rhythm: `analyse_rhythm(audio, sr)` at 22,050 Hz with a 256-sample onset hop; `tempo_from_beats(beats)` fits a line through beat index vs time, with indices from rounding each gap against the median period.
- Chords: `step_boundaries(beats, duration)` (extends the grid before the first and after the last beat), `emission_scores(chroma, silent)`, `posteriors(scores, T=0.05)`, `viterbi_states(post, self=0.6)`, `build_segments(boundaries, states, confidences, min_len)`, `detect_chords(...)` (HPSS margin 2, tuning from `estimate_tuning`, 36-bin CQT chroma over 7 octaves, silence below −40 dB of the 95th-percentile step level).
- Key: `estimate_key(beat_chroma, weights)` with `KEY_MIN_CORRELATION = 0.6`, `KEY_MIN_MARGIN = 0.05`.
- `analyse_harmony` and `analyse` assemble `AnalysisResult` with warnings.

### Measurement (`scripts/measure_pipeline.py`)

Separates `demo/out/mix.wav`, compares stems with the true stems (length, cross-correlation lag, Pearson correlation matrix, SDR), runs the analysis on separated and true stems, scores chords time-weighted on a 10 ms grid, beats by F-measure at ±70 ms, tempo and key, and records process memory. It writes `docs/measurements/pipeline.{md,json}` and asserts nothing; it reports.

### Container (`backend/Dockerfile`)

`python:3.11-slim`, FFmpeg for `.m4a`, uv 0.11.3, `uv sync --frozen --no-dev`, weights baked into `/opt/torch`, user `ghostband` (uid 10001), volume `/data`, `HEALTHCHECK` on `/api/health`.

## Data Models

`SessionManifest`, `ChordSegment`, `KeyEstimate`, `StemInfo` (shared with the demo, see the demo-session spec), plus:

```python
class SongStatus(BaseModel):
    id: str; title: str; stage: Stage; stagesDone: list[Stage]
    error: str | None; retryable: bool; failedStage: Stage | None
    model: str | None; durationSec: float | None
    timings: dict[str, float]        # measured seconds per finished stage
    manifest: SessionManifest | None # only when ready
```

On disk per song: `status.json` (SongStatus), `meta.json` (`model`, `input_ext`, `file_sha256`, `title`), `input.<ext>`, `stems/<name>.flac`.

Measured on the demo mix (2 Dec 2026, RTX 4050 Laptop GPU, from `docs/measurements/pipeline.md`): full 79.6 s mix separated in 2.64 s on CUDA (30.1x realtime), 30 s excerpt 15.47 s on CPU (1.94x); stems same length with lag 0; drums 0.992 and bass 0.972 correlation with their sources; chord accuracy 98.8% on separated stems (100.0% with ground-truth beats); tempo 84.0 vs 84.0 BPM; key A minor reported; peak process RSS 3,145.5 MB.

## Correctness Properties

Property 1: Segments are ordered, contiguous and consistent
*For any* step grid (1 to 60 steps with gaps of 0.01 to 3 s), any state sequence over the 25 states, any confidences in [0, 1] and any minimum length, `build_segments` returns segments that start at the first boundary, end at the last, touch with no gaps or overlaps, never repeat a label in neighbours, have label/root/quality/pitch classes that agree, have confidence in [0, 1], and (when there is more than one) are all at least the minimum length.
**Validates: Requirements 6.3, 6.4**

Property 2: Segment labels come from the input
*For any* step sequence, every output label is the label of some input state.
**Validates: Requirements 6.3**

Property 3: Step grid is strictly increasing and covers the song
*For any* sorted beat list (values −5 to 400 s) and duration, `step_boundaries` starts at 0, ends at the duration (within 1 ms) and is strictly increasing.
**Validates: Requirements 6.1, 6.4**

Property 4: Tempo is robust to jitter and missed beats
*For any* tempo from 60 to 180 BPM, beat count from 16 to 400, per-beat jitter within ±12 ms, onset-hop quantisation and up to 10 missing beats, `tempo_from_beats` is within 1% of the true tempo.
**Validates: Requirements 5.1, 5.2**

## Error Handling

- Validation errors return specific `detail` strings (extension, size limit in MB, duration limit in minutes, "couldn't be decoded as audio", unknown model with the valid list).
- Pipeline errors: out-of-memory (GPU or host) and generic exceptions are retryable with a stage-specific message; stems of unequal length are non-retryable. Deleting a song mid-queue raises `JobCancelled`, which the worker logs and skips. The worker thread never dies on an exception.
- Uncertain analysis is reported in the data: no tempo and no beats for silence, warnings for irregular beats, low-confidence chords, withheld key, experimental six-stem model.
- A missing stem file on a ready song returns 404 with "delete the song and upload it again".

## Testing Strategy

- `tests/test_analysis.py` (pytest + Hypothesis): Properties 1 to 4, plus template, emission, Viterbi, click-track rhythm, synthetic progression, detuned (+40 cents) recording and key tests.
- `tests/test_api.py`: the full API with `DoubleSeparator` (a test double that splits the input into fixed fractions) injected through `create_app`; real analysis, storage and worker. Covers validation, happy path to a ready manifest (four and six stems), caching, stem download, path traversal, delete, failure and retry, restart recovery, MP3 and M4A (skipped if FFmpeg is missing).
- `tests/test_demo_manifest.py`: the shared manifest model against the demo.
- `tests/test_separation_slow.py` (marker `slow`, excluded from `npm run verify`): real htdemucs on a 10 s slice of the demo mix.
- `scripts/measure_pipeline.py`: measurement run against ground truth; produces numbers, asserts no thresholds.
- `frontend/e2e/pipeline.spec.ts`: upload through the UI to a running backend; opt-in with `PIPELINE_E2E=1`, skipped by default.
- Not run: `htdemucs_6s` on real audio, and `docker build` of the Dockerfile.
