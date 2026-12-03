---
inclusion: always
---
# GhostBand: tech stack and commands

Windows 11, PowerShell 5.1. No `&&` in commands (use `;`). `npm.ps1` is blocked by execution policy, so call `npm.cmd` / `npx.cmd` in PowerShell, or use the Node scripts. Never call bare `python` or `pip` (on this machine `python` is a Store alias); always `uv run`.

## Frontend (`frontend/`)
- Vite 8.4, React 19.3, TypeScript 5.9 (strict, `noUncheckedIndexedAccess`), ESLint 10 flat config + typescript-eslint 8 + react-hooks 7.
- Tone.js 15.1 (piano only), Web Audio (band engine), Web MIDI.
- Vitest 5.1 + fast-check 4.11 (unit and property tests), Playwright 1.65 (Chromium, browsers inside `node_modules`, `PLAYWRIGHT_BROWSERS_PATH=0`).
- Fonts: Space Grotesk, Inter, JetBrains Mono via @fontsource-variable (OFL).

## Backend (`backend/`)
- Python 3.11 (uv-pinned), FastAPI, Pydantic 2, uvicorn.
- PyTorch 2.5.1 + torchaudio 2.5.1: CUDA 12.4 wheels on Windows (`pytorch-cu124` index), CPU wheels on Linux (`pytorch-cpu` index), selected in `pyproject.toml` `[tool.uv.sources]`.
- Demucs 4.0.1 called through `demucs.apply.apply_model` (never its file I/O); soundfile for all audio I/O; librosa 0.11 + SciPy for beats, chroma, Viterbi.
- pytest + Hypothesis, ruff, mypy. Tests that load the real model are marked `slow` and excluded by default.

## Commands (repo root)
| What | Command |
|---|---|
| Prove the build | `npm run verify` (lint, types, unit/property tests both sides, hosted build check, Playwright e2e) |
| Fast check (no e2e) | `npm run verify:fast` |
| Frontend dev server | `npm run dev` (http://localhost:5173, talks to http://localhost:8000) |
| Backend | `npm run backend` (uvicorn on :8000) |
| Regenerate the demo | `npm run demo:generate` |
| Measure the pipeline | `uv run --directory backend python ../scripts/measure_pipeline.py` |
| Screenshots | `cd frontend; $env:SCREENSHOTS='1'; npx.cmd playwright test screenshots` |
| Real upload e2e | backend + dev running, then `cd frontend; $env:PIPELINE_E2E='1'; npx.cmd playwright test pipeline` |
| Slow backend test | `cd backend; uv run pytest -m slow` |
