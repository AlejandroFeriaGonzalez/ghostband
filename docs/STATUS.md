# Status

## Final report (3 Dec 2026, 01:30 UTC)

All milestones M0–M7 are done, about 34 hours before the code freeze (4 Dec 12:00 UTC). `npm run verify` is green locally and on GitHub Actions (runs 47007001089 and 47011243239). Tags: `hero-ready` (ce81493), `pipeline-ready` (9b2b508), `submission-ready` (this commit).

### What works, and which test proves it
| Feature | Proof |
|---|---|
| **Hero moment:** in Adaptive the band stops at a missed chord change, the position holds, a wrong chord keeps it waiting, the right chord resumes from the checkpoint | `frontend/e2e/hero.spec.ts` "Adaptive: the band waits for the right chord and resumes from the checkpoint" |
| Playing in time never stops the band; skip works | `hero.spec.ts` "playing in time never stops the band; skip always works" |
| MIDI disconnect while waiting: still waiting, hint shown, on-screen keys still work | `hero.spec.ts` "MIDI disconnect while waiting…" |
| Matcher and state machine: rules and edge cases from brief §6, invariants over random event sequences | `frontend/src/engine/adaptive/*.test.ts` (fast-check P1–P10, practice loop edge cases) |
| Jam play/pause/seek/mute, Learn feedback without pausing, end of song, loop, electric piano, timeline seek, shortcuts, ghost track UI, relaxed matching | `frontend/e2e/smoke.spec.ts`, `frontend/e2e/studio.spec.ts` |
| Audio engine sync (one `when`/offset, fresh nodes, ramps), mixing, ghost gain, the player's piano is untouched by band pauses | `frontend/src/engine/audio/*.test.ts`, `src/engine/conductor.test.ts` |
| MIDI parsing (velocity 0 = note-off, all channels), hot-plug, keyboard input, note bus | `frontend/src/services/**/*.test.ts` (with a simulated MIDI device) |
| Demo session: 79.6 s, 84 BPM, A minor, 4 sample-aligned FLAC stems, 14.29 MB | `backend/tests/test_demo_manifest.py`, `frontend/src/manifest/validate.test.ts` |
| Backend: validation, caching, stages, 409s, one-at-a-time worker, analysis properties and warnings | `backend/tests/test_api.py`, `test_analysis.py` (Hypothesis) |
| Real pipeline accuracy ≥ 85 % on the demo mix (measured 98.82 %) | `backend/tests/test_chord_accuracy_slow.py` (`uv run pytest -m slow`) |
| Upload → Demucs → analysis → studio through the UI | `frontend/e2e/pipeline.spec.ts` (manual, needs the backend; passed 3 Dec ~00:20 UTC) |
| Hosted static build under `/ghostband/`, no backend, no test handle shipped | `scripts/check-build.mjs` (in verify) + `frontend/e2e/hosted.spec.ts` (manual; passed) |

### Measured numbers
Chord accuracy 98.8 % on separated stems (100 % with true beats); tempo 84.0 BPM (truth 84.0); key A minor; stem correlation drums 0.992, bass 0.972, other ↔ keys + lead 0.969; 0-sample alignment lag; htdemucs 30x realtime on the RTX 4050 (2.64 s for 79.6 s), 1.9x on the CPU; htdemucs_6s 12.4x; 45 s upload processed in 18.4 s cold, 5.4 s warm; 122.3 MB of decoded stems in the browser for the demo. Sources: `docs/measurements/pipeline.md`, README "Measured results".

### What was cut
- **Playback speed**: changing the rate changes pitch and would break chord matching; a time-stretch was out of scope (`docs/DECISIONS.md`).
- (MCP is no longer cut: you added .kiro/settings/mcp.json on 4 Dec and the Playwright MCP server was used for a live review; see docs/KIRO_USAGE.md.)
- Nothing from the must-ship list was cut.

### What you must check by hand (details in `docs/HUMAN_CHECKLIST.md`)
1. Listen to the demo mix (the agent can't hear).
2. Arturia MiniLab 3 test, including unplugging it while the band waits.
3. `/hooks` and `/config` in a resumed Kiro session to confirm the hooks load.
4. Save the Kiro session archive, enable GitHub Pages and run the deploy workflow, make the repo public, record the video, submit on Devpost.

### Riskiest thing to look at first
**(Now checked: the MiniLab 3 works.)** The real Web MIDI adapter on real hardware. Everything else in the hero path is covered by automated tests, but MIDI is only tested against a simulated device and through injected notes. Headless Chromium denies MIDI access, so no automated run has ever seen a physical keyboard. Do checklist step 2 before recording the video. If notes don't arrive, check the header chip and Settings → MIDI keyboard; the computer keyboard and on-screen keys feed the same path as a fallback.

Second: the demo mix's musical quality has never been heard by a person.

---

## Resume here (for a later session)
1. Read this file, then `.kiro/specs/*/tasks.md` for open `[ ]` tasks (all remaining ones are manual, hardware, Docker or screenshot-only).
2. `npm.cmd run verify` must be green before any commit. After the freeze, only fix bugs.

## Submitted
- Devpost: https://devpost.com/software/ghostband (submitted by the human on 4 Dec, before the 22:00 UTC deadline).

## Hosted
- Frontend: https://alejandroferiagonzalez.github.io/ghostband/ (deployed by the human; bundle checked 4 Dec: backend URL baked in, no test handle, bass and drums present, demo manifest served).
- Backend: https://ghostband-backend-245581455688.us-central1.run.app (Cloud Run, CPU, deployed by the human; `/api/health` ok, CORS allows the Pages origin).
- `frontend/e2e/pipeline.spec.ts` passed against both live URLs on 4 Dec: real upload of a 45 s excerpt, separation 48.6 s on CPU.

## Hand checks
- 4 Dec ~01:10 UTC: **Arturia MiniLab 3 works** with the real Web MIDI adapter (reported by the human). Unplugging it while the band waits has not been reported yet.
- Demo mix listening test: not reported yet.
- 4 Dec: `/hooks` lists the 4 hooks and `/mcp list` shows `playwright` running with 25 tools (screenshots from the human).
- 4 Dec: doubled sound with MIDI traced to a second open tab (the agent's MCP browser); one sound per note after closing it (confirmed by the human).

## Test counts
Frontend 121 unit/property tests, 13 Playwright e2e in verify (+3 manual specs: pipeline, hosted, screenshots). Backend 48 fast tests + 2 slow.
