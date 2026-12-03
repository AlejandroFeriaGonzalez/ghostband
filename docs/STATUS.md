# Status

**Last update:** 3 Dec 2026, 01:35 UTC · **Milestone:** M6 (polish) in progress; M0–M5 done (`hero-ready`, `pipeline-ready` tagged) · **Code freeze:** 4 Dec 12:00 UTC

## Resume here
1. Read this file, then `.kiro/specs/*/tasks.md` for open `[ ]` tasks.
2. `npm.cmd run verify` must be green before any commit.
3. Next steps (in order): optional features from brief §10 (decision log below), final screenshot pass, final report at the top of this file, tag `submission-ready`.

## Verified, and by which test
| Feature | Proof |
|---|---|
| Hero moment: band waits at a missed change, position holds, wrong chord keeps waiting, right chord resumes from the checkpoint | `frontend/e2e/hero.spec.ts` "Adaptive: the band waits for the right chord…" |
| Playing in time never stops the band; skip works | `hero.spec.ts` "playing in time never stops the band; skip always works" |
| MIDI disconnect while waiting: keeps waiting, hint shown, on-screen keys work | `hero.spec.ts` "MIDI disconnect while waiting…" |
| Matcher and state machine invariants | `frontend/src/engine/adaptive/*.test.ts` (fast-check P1–P10 + edge cases from brief §6) |
| Jam: play / pause / seek / mute; ghost track default | `frontend/e2e/smoke.spec.ts` "studio in Jam…" |
| Learn feedback without pausing | `smoke.spec.ts` "Learn: guidance and per-chord feedback…" |
| End of song and restart | `smoke.spec.ts` "end of song…" |
| Landing + honest no-backend note | `smoke.spec.ts` "landing…" |
| Audio engine sync (same `when`/offset, fresh nodes, ramps), mixing, MIDI parsing, keyboard, note bus | `frontend/src/engine/audio/*.test.ts`, `src/services/**/*.test.ts` |
| Demo session: aligned stems, manifest, payload < 15 MB | `backend/tests/test_demo_manifest.py`, `frontend/src/manifest/validate.test.ts` |
| Analysis post-processing, tempo, key; API validation and happy path | `backend/tests/test_analysis.py` (Hypothesis), `test_api.py` |
| Real Demucs separation | `backend/tests/test_separation_slow.py` (`uv run pytest -m slow`) |
| Real upload → separation → analysis → studio through the UI | `frontend/e2e/pipeline.spec.ts` (manual: needs backend), passed 3 Dec ~00:20 UTC |
| Hosted static build under `/ghostband/`, no test handle shipped | `scripts/check-build.mjs` (in verify) + `frontend/e2e/hosted.spec.ts` (manual), passed 3 Dec ~01:00 UTC |
| Pipeline accuracy vs ground truth | `scripts/measure_pipeline.py` → `docs/measurements/pipeline.md` (98.8 % chords) |

Test counts at this update: frontend 112 unit/property tests, 7 e2e in verify (+3 manual specs); backend 41 fast tests + 1 slow.

## Hand checks
- Not yet: physical MiniLab 3, listening test of the demo mix (see `docs/HUMAN_CHECKLIST.md`).

## Cut or deferred
- **Playback speed**: see `docs/DECISIONS.md` (it would shift pitch or need a new time-stretch DSP component).
- MCP server config: blocked by a Kiro permission rule; Playwright used directly.

## Measured numbers
See `README.md` "Measured results" and `docs/measurements/pipeline.md`.
