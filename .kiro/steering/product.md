---
inclusion: always
---
# GhostBand: product

> Your favorite band is missing one member: you.

GhostBand turns a song into a band you can join. It separates a recording into stems, works out the chords, removes the part the player wants to play (the **ghost track**), and lets them play that part on a MIDI keyboard while the rest of the band plays.

**Design line:** the musician doesn't adapt to the band; the band adapts to the musician.

**Audience:** beginner and intermediate keyboard players who learn songs alone, can't read sheet music, and find backing tracks unforgiving. It is a practice room, not a DAW.

## The hero moment (outranks every other feature)
In Adaptive Mode the band stops and waits at a chord change until the player plays the right chord, then resumes by itself from the downbeat of that chord. It must work every time, read in a silent screenshot ("Your band is waiting for you."), and is covered by the e2e test `frontend/e2e/hero.spec.ts`. Any feature competing with it for time loses.

## Modes
- **Jam**: band plays, player plays anything, no judgement.
- **Learn**: current/next chord, target keys, per-chord feedback (hit / incomplete / wrong), running accuracy. Band never stops.
- **Adaptive**: same guidance; chord changes are checkpoints where the band waits.
Learn and Adaptive are one feature with a "may pause the band" flag.

## Nothing fake (hard rule)
- No invented analysis results, simulated progress, or mocks presented as working features.
- Percentages only where measured; otherwise indeterminate indicators.
- The prepared demo is labelled as a prepared demonstration and is never substituted for a user's upload.
- No task marked done without a passing check. No performance or Kiro-usage claim that wasn't measured or didn't happen.

## Scope
Must ship: demo session, synced multitrack engine (mute/solo/volume/seek), piano, MIDI + keyboard/mouse fallbacks, chord strip + piano guidance, matcher, Adaptive with auto-resume, Learn, Jam, real upload → separation → analysis → studio, landing/processing/studio screens, hosted static build, tests, Kiro artefacts, submission pack.

Out of scope (do not add): LLM features, melody transcription, YouTube import, accounts, databases, recording, plugin hosting, guitar/mic input, mobile layout, continuous tempo following.

Deadline: code freeze 4 Dec 2026 12:00 UTC. Cut scope rather than slip (see docs/GHOSTBAND_BRIEF.md §10).
