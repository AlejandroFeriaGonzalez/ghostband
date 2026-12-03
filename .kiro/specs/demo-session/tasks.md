# Implementation Plan

- [ ] 1. Demo generator (`scripts/generate_demo.py`)
  - [x] 1.1 Compose the piece: 84 BPM, A minor, Am F Dm E verse, F G C Am chorus, outro, every chord at least two beats, fixed seed 1031
    - Covered by test_demo_manifest.py `test_manifest_validates_and_meets_brief` and `test_chords_are_triads_lasting_at_least_two_beats`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_
  - [x] 1.2 Render four sample-aligned stems (drums, bass, keys, lead) as 16-bit FLAC with envelopes, swing, timing jitter, reverb and fixed levels
    - Covered by test_demo_manifest.py `test_stems_are_sample_aligned_flac`
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 1.3 Keep the payload under 15 MB (14.29 MB recorded in docs/DECISIONS.md)
    - Covered by test_demo_manifest.py `test_payload_under_15_mb`
    - _Requirements: 2.4_
  - [ ] 1.4 Human listening review of the rendered mix for musical quality
    - Manual. No automated test can judge "pleasant to listen to"
    - _Requirements: 1.1_

- [x] 2. Manifest output
  - [x] 2.1 Write chord segments from the score, aligned to the beat grid, with merged repeats, triad pitch classes, confidence 1.0 and a trailing "N" for the reverb tail
    - Covered by test_demo_manifest.py `test_chords_align_with_beat_grid` and `test_manifest_validates_and_meets_brief` (which runs the backend `SessionManifest` validators)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.6_
  - [x] 2.2 Write per-stem peaks at 50 buckets per second
    - Covered by test_demo_manifest.py `test_stems_are_sample_aligned_flac` (checks the peak count per stem)
    - _Requirements: 3.5_

- [x] 3. Shared manifest schema
  - [x] 3.1 Backend `SessionManifest` model with chord-consistency and ordering validators
    - Covered by test_demo_manifest.py `test_manifest_validates_and_meets_brief` and test_api.py `test_upload_to_ready_manifest`
    - _Requirements: 4.1, 4.2, 4.3_
  - [x] 3.2 Frontend `types.ts` and `validateManifest`, called by `loadDemoSession` and `sessionFromStatus`
    - Valid path covered indirectly by every Playwright test that opens `#/demo`, e.g. smoke.spec.ts 'studio in Jam: play advances the clock, pause freezes it, seek moves it, mute toggles'
    - _Requirements: 4.4_
  - [x] 3.3 Unit tests for `validateManifest` rejection paths (overlap, wrong pitch classes, non-increasing beats, duplicate stem ids)
    - Covered by validate.test.ts 'accepts the generated demo session', 'rejects chords whose pitch classes do not match the label', 'rejects overlapping chord segments and non-increasing beats', 'rejects a "no chord" segment that carries pitch classes, duplicate stems and a wrong schema', 'rejects non-objects'
    - _Requirements: 4.2, 4.3_
  - [x] 3.4 Write `demo/README.md` explaining the manifest format and how to drop in stems exported from FL Studio
    - demo/README.md exists with "Manifest format" and "Dropping in your own stems (e.g. exported from FL Studio)" sections (brief §5; a document, checked by reading it, not by a test)
    - _Requirements: 4.5_

- [ ] 4. Demo in the app
  - [x] 4.1 Load the demo from static files under the app base URL and label it "Prepared demonstration"
    - Covered by smoke.spec.ts 'studio in Jam: play advances the clock, pause freezes it, seek moves it, mute toggles', which runs against the static test build with no backend
    - _Requirements: 5.1, 5.3_
  - [ ] 4.2 Never substitute the demo for an upload's results
    - Code: `App.tsx` routes `#/demo` and `#/song/<id>` separately; `StudioRoute` shows an error instead of falling back. No automated test asserts the no-substitution rule
    - _Requirements: 5.2_

- [x] 5. Ground truth for the backend
  - [x] 5.1 Write `demo/out/mix.wav` as the sum of the stems
    - Used by `scripts/measure_pipeline.py` and test_separation_slow.py; existence checked by `test_htdemucs_on_demo_slice_is_aligned_and_matches_sources` (skips if missing; it did not skip)
    - _Requirements: 6.1_
  - [x] 5.2 Real htdemucs on a 10 s slice of the mix correlates above 0.8 with the true drums and bass
    - Covered by test_separation_slow.py `test_htdemucs_on_demo_slice_is_aligned_and_matches_sources`. Marked slow and excluded from `npm run verify`; passed when run with `uv run pytest -m slow` while writing this spec
    - _Requirements: 6.2_
