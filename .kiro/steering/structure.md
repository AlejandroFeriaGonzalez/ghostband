---
inclusion: always
---
# GhostBand: repository structure and module boundaries

```
.kiro/                 steering, specs, hooks, agents, MCP settings (never gitignored)
docs/                  BRIEF, STATUS, DECISIONS, KIRO_USAGE, ARCHITECTURE, HUMAN_CHECKLIST, DEVPOST, VIDEO_SCRIPT
scripts/               verify.mjs (one-command build proof), generate_demo.py (synthesises the demo session)
demo/                  README for the demo session format (generated files live in frontend/public/demo/)
frontend/
  src/manifest/        session manifest types + runtime validation (shared shape with the backend)
  src/music/           pitch classes, chord names, small pure music helpers
  src/engine/adaptive/ PURE: matcher, checkpoints, adaptive reducer (state, event) -> (state, effects)
  src/engine/audio/    AudioEngine class (Web Audio), pure transport + mixing math
  src/engine/instrument/ piano (Tone.js) on its own bus, shared AudioContext
  src/engine/conductor.ts  wires input -> reducer -> effects -> AudioEngine; the only glue layer
  src/services/midi/   MIDI service (Web MIDI adapter + injectable source), computer keyboard input
  src/services/api/    backend client (base URL is a build-time setting)
  src/ui/              React components and screens; reads engine state, never owns timing
  e2e/                 Playwright tests (hero moment, studio basics, landing)
backend/
  app/                 FastAPI app: api, models (Pydantic), pipeline (separation, analysis), storage, worker
  tests/               pytest + Hypothesis
```

## Boundaries
- `engine/adaptive` imports nothing from React, DOM, Tone or Web Audio (enforced by ESLint `no-restricted-imports` / `no-restricted-globals`).
- `engine/audio` and `engine/instrument` never import from `ui/`.
- `ui/` talks to the engine only through the conductor's public API and its subscribe/getSnapshot store.
- The manifest shape is defined once per side (`frontend/src/manifest/types.ts`, `backend/app/models.py`) and the demo manifest is validated by tests on both sides.
