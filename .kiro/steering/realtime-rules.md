---
inclusion: fileMatch
fileMatchPattern: ["frontend/src/engine/**", "frontend/src/services/midi/**"]
---
# Real-time rules (engine and MIDI code)

These rules protect the hero moment. Breaking one is a bug even if tests pass.

1. **One audio clock.** Song position comes only from `AudioContext.currentTime` arithmetic inside `AudioEngine` (`position = offset + (ctx.currentTime - startedAt)`), never from timers, `Date`, or React state.
2. **One AudioContext**, shared by the band and the instrument. The instrument has its own bus, so pausing the band never silences the player.
3. **Sample-accurate starts.** Every play/resume creates fresh `AudioBufferSourceNode`s, all started with the same `when` and the same `offset`. Never reuse or restart a source node.
4. **No clicks.** Pause/resume ramp the band bus gain (about 30 ms out, short fade in). Never hard-stop at full gain.
5. **Timing never depends on React.** No `useEffect`/`setState` in a timing path. The UI reads position in `requestAnimationFrame` and renders; it does not drive the engine clock.
6. **Pure musical logic.** The matcher, checkpoint builder and adaptive reducer are pure, deterministic functions `(state, event) -> (state, effects)`. Time arrives as event data. No `window`, `document`, `setTimeout`, `performance`, `Date` or audio APIs in `engine/adaptive/`.
7. **No LLM** in any real-time decision.
8. **MIDI hygiene.** Note-on with velocity 0 is note-off. Accept all channels. Release every held note on disconnect and on window blur so nothing sticks.
9. **Testability.** Input sources are injectable; dev/test builds expose `window.__ghostband` for injecting notes and reading engine state. Real Web MIDI is a thin adapter over the same interface.
