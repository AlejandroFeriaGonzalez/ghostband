# How Kiro was used

The whole build ran in **Kiro CLI 3.8.1** (V3 agent harness, started with all tools trusted, Windows 11 / PowerShell 5.1), in one session that started 2 Dec 2026 22:50 UTC. This log records only what happened, with paths and commits. Commit hashes refer to `git log` on `main`.

## Steering (`.kiro/steering/`)
| File | Inclusion | What it does |
|---|---|---|
| `product.md` | always | vision, the hero moment, modes, the nothing-fake rule, scope and exclusions, deadline |
| `tech.md` | always | pinned stack, Windows/PowerShell gotchas (`npm.cmd`, no `&&`, never bare `python`), every command |
| `structure.md` | always | folder layout and module boundaries (e.g. `engine/adaptive` imports no React/DOM/audio) |
| `realtime-rules.md` | `fileMatch` on `frontend/src/engine/**`, `frontend/src/services/midi/**` | nine binding rules: one audio clock, one AudioContext, fresh source nodes, ramps, no React in timing paths, pure reducers, no LLM, MIDI hygiene, testability |

**How loading was confirmed:** in this CLI session, Kiro injected each file into the agent's context as an "Included Rules" block right after it was created. `realtime-rules.md` was injected only once the agent started editing files under `frontend/src/engine/` (the `fileMatch` worked); `tech.md` appeared as soon as it was written. The boundary rule in `structure.md` is also enforced mechanically by ESLint (`frontend/eslint.config.js`: `no-restricted-imports` / `no-restricted-globals` on `src/engine/adaptive/**`).

## Custom agent (`.kiro/agents/engine-reviewer.md`)
A read-only reviewer with `realtime-rules.md`, `structure.md`, `product.md` and the two engine specs as resources. It checks diffs rule by rule and ends with `ENGINE_REVIEW: PASS|FAIL`.
- **Run 1** (by the audio/MIDI sub-agent, before commit `82cadd8`): found 3 bugs, all fixed with regression tests: a click when loading/disposing within 30 ms of a pause (sources disconnected before their fade ended), a stuck synth note because `PolySynth.releaseAll` does not mark voices released, and stuck keys on macOS because no keyup arrives while Cmd is held.
- **Run 2** (on `frontend/src/engine/conductor.ts`, after `ce81493`): found that the end of the song was detected only if a 10 ms tick landed in the last 10 ms, so the reducer could stay `PLAYING` forever at the end. Fixed by adding `BandEngine.isRunning` and checking after the tick; covered by the e2e test *end of song: playback completes* (commit `9b2b508`). It also flagged same-pitch-on-two-sources note-offs and a dead first click after blur on the on-screen piano; both fixed in `9b2b508`.
- **Run 3** (on the practice loop and instrument swap, commit `c7d1d11`): one rule violation and six correctness bugs. A loop ending at the song end could stop the song or leave the reducer `PLAYING` over a silent, stopped transport (the wrap used `seek`, which does nothing once the transport has ended); a wrap could leave the status stuck in `RESUMING`; a seek past the loop end was undone by the next tick; the chord right after the loop end was counted as a hit but never as a miss; `setLoop` validated before clamping. On the instrument swap: a swap during the first load showed the wrong instrument name, and the first piano never got its volume set, so a swapped-in one was 2.8 dB quieter. It also found that the property P8 had silently become vacuous: my loop-wrap detection reset the pass on *every* checkpoint wait. All fixed in `0580ec8`. The loop fixes have regression tests in `reducer.test.ts` ('practice loop edge cases (engine review)'); the two instrument fixes are covered only by the existing e2e 'settings: switch to the electric piano'. Not fixed: swapping instruments can cut piano release tails (minor, noted in DECISIONS).

- **Run 4** (on the synth bass and drums, commit `3ba0a5d`): three violations. (A) In Adaptive, one strike could resolve two checkpoints when the next window opened in the same step, so a hit just after a change also cleared a close following change (probe: Am|F|C|G at 0.5 s each, one hit at 0.55 s, band played through C). Fixed by stopping after a hit; regression test 'one strike resolves at most one checkpoint' fails on the old code and passes on the new. (B) Two drums on the same Tone synth in one audio callback threw, and the note never reached the reducer; fixed with a per-synth start time and a `try/finally` so the reducer always gets the note; the drums e2e now hits six drums at once. That e2e caught that the first fix was not enough: it failed intermittently because two hats still shared one MetalSynth with 1 ms spacing. Final fix: separate closed and open hat synths, 4 ms spacing, and a skipped hit is logged as a warning instead of throwing. Verify then passed twice in a row. (C) Swapping instruments cut ringing notes; the old instrument now fades out before it is freed. Also: switching match mode now clears an old judgement. The synth bass transpose passed.

## Sub-agents (parallel work)
| When | Agents run in parallel | Outcome |
|---|---|---|
| M0 | `introspect` | Current V3 formats for steering, hooks (`"version": "v1"`, PascalCase triggers, Stop-hook exit-code semantics), agents, MCP, specs, `/chat save`. Used to write every file under `.kiro/`. |
| M2–M3 | `general-task-execution` x2: **backend pipeline** (analysis, FastAPI, worker, Dockerfile, measurement script) and **frontend real-time core** (audio engine, Tone.js piano, Web MIDI, keyboard input) | Both landed in `82cadd8`. The backend agent ran the real Demucs measurement (98.8 % chord accuracy) and found and fixed a tempo-estimation drift bug; the frontend agent verified the Salamander piano licence from two primary sources before downloading samples. |
| After M6 features | `general-task-execution` **test closer** + `engine-reviewer` in parallel | The test closer wrote tests for open spec tasks (backend 409s, unequal stem lengths, one-song-at-a-time, rhythm and low-confidence warnings, a slow test asserting chord accuracy >= 85 % on the real pipeline: 98.82 %, a conductor test with a fake AudioContext showing band pauses never touch the instrument) and updated task status; at the same time the reviewer checked the loop (Run 3 above). Commit `0580ec8`. |
| After M5 | `general-task-execution` x2: **spec writer** and **design critic** | The spec writer produced the five specs and cross-checked 186 cited test names against the test files (`dc8a694`). The design critic sampled pixel colours from the screenshots and found 15 concrete problems (e.g. target keys at 1.3:1 contrast, the band dimmest at the moment it should come back, the waiting card far from the held playhead). The fixes are in `e1b45c0`. |

## Specs (`.kiro/specs/`)
Five specs in Kiro's requirements / design / tasks format: `demo-session`, `audio-midi-core`, `adaptive-engine`, `analysis-pipeline`, `studio-ux`. **Honest note on order:** the brief's milestones put working code first, so the specs were written after the first implementation, from the brief plus the code, and are used as the acceptance checklist and task tracker from then on. Each `[x]` task names the test that covers it; untested or manual items (MiniLab 3 hardware test, Docker build, real Web MIDI in a browser) stay `[ ]`.

## Property-based testing
- **fast-check** (`frontend/src/engine/adaptive/matcher.test.ts` P1–P5, `reducer.property.test.ts` P6–P10): octave/inversion/duplicate invariance, a foreign pitch class is never `correct`, stale notes never count, random event sequences never produce an invalid state (`stateErrors`), the band never leaves waiting without a correct match or an explicit user action, at most one pause per checkpoint per pass, resume position equals the checkpoint time, Jam/Learn never pause for a chord. No product bug was found by these properties. One counterexample showed a property that was too strict: after adding loop actions to the generator, P9 failed with `seek(0.02)` issued while `CHORD_RECOGNIZED` (seed -1560122738): a user seek legitimately restarts elsewhere, so P9 now checks only automatic resumes. They also exposed a weak generator: a "generator sanity" test showed random scenarios never reached `COMPLETED`, so long-advance actions were added to make the other properties meaningful.
- **Hypothesis** (`backend/tests/test_analysis.py`): segment post-processing yields ordered, non-overlapping, label-consistent segments; tempo from frame-quantised, jittered beats with missed beats. **Counterexample:** run against the first tempo estimator, Hypothesis found `bpm=130.875, n=44` (no jitter, nothing missing) estimated as 132.37 BPM: beat times quantised to analysis frames biased the median interval and drifted over many beats. The real-pipeline measurement had shown the same bug as 83.35 BPM on the 84 BPM demo. Fixed with a gap-by-gap index count and a line fit; the demo now measures 84.0 BPM.

## Hooks (`.kiro/hooks/`)
Standalone `"version": "v1"` files. Every command calls `node scripts/hooks/run.mjs <task>` because Kiro does not document which shell runs hook commands on Windows.
| File | Trigger | Runs |
|---|---|---|
| `engine-tests.json` | `PostFileSave`, `frontend/src/(engine\|services)/**/*.ts(x)` | vitest on engine + services (about 1 s) |
| `ts-check.json` | `PostFileSave`, `frontend/**/*.ts(x)` | ESLint on the saved file + `tsc -b --noEmit` |
| `py-check.json` | `PostFileSave`, `backend/**/*.py` | ruff on the file + fast pytest |
| `verify-on-stop.json` | `Stop` | `node scripts/verify.mjs`; exit 1 makes Kiro continue the turn with the failure |

**Confirmation status:** each command was run from PowerShell with a fake STDIN event and returned exit 0 (`[hook engine-tests] vitest engine+services ok`, etc.). Hooks load at session start, and these were created mid-session, so they have **not yet been seen firing inside Kiro**. The human checklist asks for `/hooks` in a new session to confirm.

## MCP
**Playwright MCP server** (`@playwright/mcp`, config in `.kiro/settings/mcp.json`, written by the human on 4 Dec because a Kiro permission rule blocked the agent from writing files under `.kiro/settings/`).
- **Correction to an earlier entry:** this log first said no MCP server was used. A `playwright` MCP server was in fact listed in the agent's tools for the whole session; the agent didn't notice and used Playwright directly instead. It is not clear from inside the session whether that server came from the new workspace file or from client-level config; `/mcp` in a new session settles it (checklist step 3).
- **Used for (4 Dec ~00:53 UTC):** a live review of the running dev build: `browser_navigate` to the demo, `browser_evaluate` driving `window.__ghostband` (Adaptive, count-in with Am, then no input: the band held at exactly 2.857143 s, the F change, for over a second), and `browser_take_screenshot` of the waiting state at 1440×900.
- **What it caught:** in the chord strip the "hit after wait" outcome tag wrapped to a second line and was clipped. Fixed by shortening it to "after wait" and making tags single-line with an ellipsis; re-checked through `browser_evaluate` (tag width 71/71 px, one line). It also showed 48 browser warnings "The AudioContext was not allowed to start" before the first click; that is the browser's autoplay policy (the MCP browser has no autoplay flag) and the context reports `running` after the first gesture, so it was left as is.
- The automated screenshot and console checks in `npm run verify` still use Playwright directly (`frontend/e2e/*.spec.ts` fail on any console error).
## Skills and Powers
No installed skill or Power matched this stack closely enough to be worth using; none was used. (A `context7-mcp` skill was available for library docs; the Tone.js and Web Audio questions were settled by reading the installed packages' sources and types instead.)

## Background Workflows
Available in 3.8.1 only after enabling `chat.enableWorkflows` and restarting the CLI, which would have ended this unattended session. Not used. Long runs (PyTorch install, Demucs feasibility, separation timings) ran as background processes instead.

## One-command proof
`npm run verify` (`scripts/verify.mjs`) runs ESLint, `tsc`, vitest/fast-check, ruff, mypy, pytest/Hypothesis, the hosted-build check and the Playwright e2e suite from PowerShell. Every milestone commit was made on a green verify.

**GitHub Actions** (`.github/workflows/ci.yml`) runs the same `node scripts/verify.mjs` on ubuntu-latest with CPU PyTorch; first run 47007001089 passed in 2 min 10 s.
