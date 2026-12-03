# Design Document

## Overview

The demo session ("Lantern Hollow (GhostBand demo)") is generated, not recorded. `scripts/generate_demo.py` composes an 84 BPM piece in A minor (Am F Dm E, with the harmonic-minor E major for an eerie pull back to Am), renders four stems with NumPy/SciPy synthesis, and writes the manifest from the same composition data. The chord timeline in the manifest is therefore exact by construction: it is computed from the score, never analysed from the audio.

Measured output of the current generator (from the committed `manifest.json`): duration 79.642857 s, 44,100 Hz, 84 BPM, key A minor, 29 chord segments (28 triads plus a trailing `"N"`), 109 beats, 3,983 peaks per stem at 50 per second. Payload 14.29 MB (recorded in `docs/DECISIONS.md`; `test_payload_under_15_mb` enforces the limit).

## Architecture

```mermaid
flowchart LR
  score["Composition data\nVERSE / CHORUS / OUTRO\nmelodies, BPM, seed 1031"] --> render["render()\ndrums, bass, keys, lead"]
  render --> fx["add_reverb + normalise\nmix peak ~ -1 dBFS"]
  fx --> flac["frontend/public/demo/*.flac\n16-bit FLAC"]
  fx --> mix["demo/out/mix.wav"]
  score --> man["build_manifest()\nchords, beats, key, peaks"]
  fx --> man
  man --> json["frontend/public/demo/manifest.json"]
  json --> fe["frontend: loadDemoSession()\nvalidateManifest()"]
  json --> be["backend tests:\nSessionManifest.model_validate"]
  mix --> meas["scripts/measure_pipeline.py\nbackend slow test"]
```

The generator runs through uv (`uv run --directory backend python ../scripts/generate_demo.py`) so it uses the backend's pinned NumPy, SciPy and soundfile.

## Components and Interfaces

### `scripts/generate_demo.py`

- `timeline() -> list[ChordEvent]`: flattens `FORM` (verse1, chorus, verse2, outro) into chord events with `start_beat` and `beats`.
- Instruments: `kick`, `snare`, `hat` (noise and sine synthesis), `bass_note` (band-limited saw plus sine through a low-pass), `ep_note` (FM electric piano with a tine partial), `pad_note` (three detuned saws), `theremin` (sine voice with portamento and delayed vibrato).
- `render()`: places notes with `place()`, using 58% swing on hats, Gaussian timing jitter (`jitter()`), velocity variation, drum fills every 8 bars, smooth voice leading for keys (`voicing()`), per-stem reverb from one generated impulse response, a fade on the final bar and fixed stem levels. Returns stems, chords and song length.
- `peaks(x)`: max |sample| across channels per `SR // PEAKS_PER_SECOND` bucket, rounded to 3 decimals.
- `build_manifest(stems, chords, song_sec)`: one segment per chord event, merging consecutive equal labels, plus a trailing `"N"` segment for the 2.5 s reverb tail.
- `main()`: writes the four FLAC stems (PCM_16), `demo/out/mix.wav` and compact `manifest.json`, and prints the payload size.

### `frontend/src/manifest/`

- `types.ts`: `SessionManifest`, `StemInfo`, `ChordSegment`, `KeyEstimate`, `StemKind`, `MANIFEST_SCHEMA_VERSION = 1`. Mirrors `backend/app/models.py`.
- `validate.ts`: `validateManifest(m): string[]` (empty array means valid) and `chordSegmentErrors(c, i)`.

### `frontend/src/services/api/client.ts`

- `DEMO_MANIFEST_URL = BASE_URL + "demo/manifest.json"`.
- `loadDemoSession()`: fetches the manifest, runs `validateManifest`, throws `Demo manifest is invalid: ...` on errors, and resolves stem URLs relative to the manifest URL (so the demo works under a GitHub Pages sub-path).

### `backend/app/models.py`

- `SessionManifest` (Pydantic, `extra="forbid"`), with validators for chord consistency (`ChordSegment._consistent`) and ordering (`SessionManifest._ordered`).

## Data Models

```text
SessionManifest
  schemaVersion: 1
  id: "demo-lantern-hollow"
  title: "Lantern Hollow (GhostBand demo)"
  source: "demo" | "upload"
  durationSec: float            # stem length / sampleRate
  sampleRate: int               # 44100
  tempoBpm: float | null        # 84.0
  key: {tonic, mode, label, confidence} | null    # A minor, 1.0
  beats: float[]                # i * 60/84, strictly increasing
  chords: ChordSegment[]        # ordered, non-overlapping
  stems: StemInfo[]             # {id, name, kind, url: "keys.flac", peaks}
  peaksPerSecond: int           # 50
  analysisVersion: "ground-truth (synthesised by scripts/generate_demo.py)"
  separationModel: null
  warnings: []
```

Stem names in the demo: Drums, Bass, Keys (electric piano), Ghost lead & pad.

## Correctness Properties

These invariants are checked against the generated files, not with randomised inputs:

- Every stem has the same frame count, sample rate and FLAC format, and the frame count matches `durationSec` (`test_stems_are_sample_aligned_flac`).
- Every triad segment starts on a beat (`test_chords_align_with_beat_grid`) and lasts at least two beats (`test_chords_are_triads_lasting_at_least_two_beats`).
- The demo manifest validates against the backend model (`test_manifest_validates_and_meets_brief`) and against the frontend validator at load time (every e2e test opens the demo through `loadDemoSession`).
- The payload stays below 15 MB (`test_payload_under_15_mb`).

## Error Handling

- `test_demo_manifest.py` fails with "demo session missing: run `npm run demo:generate`" when the manifest is absent.
- `loadDemoSession` throws a specific error on HTTP failure (`Could not load the demo session (<status>)`) or invalid manifest; `StudioRoute` shows it with "Back" and "Open the demo" links.
- `WebAudioEngine.loadTracks` rejects stems of different lengths with a `TrackLoadError('mismatch')` (see audio-midi-core), so a hand-edited demo with misaligned stems fails loudly.

## Testing Strategy

- `backend/tests/test_demo_manifest.py` (pytest, part of `npm run verify`): brief constraints on duration, tempo, key, stems, chords, beat alignment, FLAC alignment, peaks length and payload size.
- `backend/tests/test_separation_slow.py` (marked `slow`, excluded from verify, run with `uv run pytest -m slow`): real htdemucs on seconds 10 to 20 of `mix.wav`.
- Playwright e2e (`frontend/e2e/*.spec.ts`): every test opens `#/demo`, which loads and validates the manifest in the browser.
- Gap: `validateManifest` has no unit test of its own. The frontend side is checked only indirectly, through the e2e tests loading the valid demo manifest; its rejection paths are untested.
- Manual: listening to the demo for musical quality.
