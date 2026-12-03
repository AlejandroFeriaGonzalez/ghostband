# Requirements Document

## Introduction

The adaptive engine is the hero moment (brief §1, §6): in Adaptive Mode the band stops and waits at a chord change until the player plays the right chord, then resumes by itself from the downbeat of that chord. Learn Mode uses the same matcher and guidance but never stops the band; Jam Mode has no targets. The musical logic is a pure, deterministic reducer `(state, event) -> (state, effects)` in `frontend/src/engine/adaptive/` with no audio, DOM, timers or React. `frontend/src/engine/conductor.ts` is the only glue: it feeds the reducer note events and audio-clock ticks and applies its effects to the band engine. No LLM takes part in any real-time decision.

## Glossary

- **Matcher**: `matchChord(target, evidence, opts)` in `matcher.ts`, returning `none`, `incomplete`, `correct` or `incorrect`.
- **Evidence**: notes currently held plus notes struck in the last `evidenceSec` (400 ms), from `collectEvidence`.
- **Fresh note**: a note struck at or after the active checkpoint's window opened.
- **Checkpoint**: a chord change the band may wait at, built by `buildCheckpoints` in `checkpoints.ts`: `{chordIndex, label, time, windowStart, judgeEnd, target}`.
- **Window**: from `windowStart` (one beat before the change) onwards, matches count for the active checkpoint.
- **Grace**: `graceSec` (200 ms) after the change before the band stops.
- **Reducer**: `reduce(state, event)` in `reducer.ts`.
- **Effect**: `playBand`, `pauseBand`, `seekBand`, `stopBand` or `feedback`, returned by the reducer and applied by the conductor.
- **Outcome**: per-checkpoint result of a pass: `onTime`, `afterWait`, `skipped`, `incomplete`, `wrong`, `missed`.
- **Pass**: playback from a load, stop, seek or restart until the next one.
- **Conductor**: the `Conductor` class in `engine/conductor.ts`.

## Requirements

### Requirement 1: Chord matcher

**User Story:** As a player, I want my chord judged by its notes regardless of octave or inversion, and slightly rolled chords to count, so that the band hears what I meant to play.

#### Acceptance Criteria

1. THE Matcher SHALL judge evidence by pitch class, so that octave shifts, note order and duplicated notes never change the result.
2. IF the evidence is empty THEN THE Matcher SHALL return `none`.
3. WHEN the evidence covers the target triad and contains no other pitch class, THE Matcher SHALL return `correct`.
4. IF the evidence contains any pitch class outside the target THEN THE Matcher SHALL return `incorrect`, even when the full triad is present.
5. WHEN the evidence is a proper subset of the target with no wrong notes, THE Matcher SHALL return `incomplete`.
6. IF no note in the evidence was struck after the window opened THEN THE Matcher SHALL return `none`.
7. WHILE relaxed matching is on, THE Matcher SHALL accept root plus third as `correct`.
8. THE evidence SHALL contain held notes plus notes struck within the last 400 ms, with one entry per note keeping its latest strike time.

### Requirement 2: Checkpoints

**User Story:** As a player, I want the band to wait only at real, confidently detected chord changes, so that it never stops for a guess.

#### Acceptance Criteria

1. THE checkpoint builder SHALL create a checkpoint at the start of a chord segment only if its label is a major or minor triad and its confidence is at least 0.5.
2. THE checkpoint builder SHALL skip a segment with the same label as the segment before it, unless an unsupported segment or a gap of more than 50 ms separates them.
3. THE checkpoint builder SHALL never create a checkpoint for an `"N"` or low-confidence segment.
4. THE checkpoint builder SHALL open each window one beat (from the beat grid, or the tempo fallback) before the change, and never before the previous checkpoint.
5. THE checkpoint builder SHALL give each checkpoint the target pitch classes of its triad.
6. THE checkpoint builder SHALL end each Learn judging window where the next checkpoint's window opens.

### Requirement 3: Adaptive waiting and automatic resume

**User Story:** As a learner, I want the band to wait for me at a chord change and come back by itself when I play the chord, so that I never fall behind.

#### Acceptance Criteria

1. WHEN the correct chord is matched inside the window, THE Reducer SHALL resolve the checkpoint `onTime` and never pause the band.
2. IF the chord is still unmatched `graceSec` (200 ms) after the change THEN THE Reducer SHALL emit `pauseBand` with a 30 ms fade, `seekBand` to the exact change time, and enter `WAITING_FOR_CHORD`.
3. WHILE in `WAITING_FOR_CHORD`, THE Reducer SHALL hold the position at the change time and stay waiting on wrong or incomplete chords.
4. WHEN the correct chord is matched while waiting, THE Reducer SHALL enter `CHORD_RECOGNIZED` with `recognized` feedback, then after `recognizeHoldSec` (150 ms) emit `playBand` from the change time with a 60 ms fade-in and enter `RESUMING`, with no button press.
5. THE Reducer SHALL never leave `WAITING_FOR_CHORD` without a correct match, a skip, a seek, a pause, a stop or a mode change.
6. THE Reducer SHALL pause the band at most once per checkpoint per pass.
7. WHEN play is pressed in Adaptive within 50 ms before a checkpoint (including the first chord at 0), THE Reducer SHALL wait at once without starting the band, so that the player counts the band in.
8. IF a chord was played before the window opened and not re-struck THEN THE Reducer SHALL not count it.

### Requirement 4: Learn mode

**User Story:** As a learner, I want per-chord feedback while the band keeps playing, so that I can practise in time.

#### Acceptance Criteria

1. WHILE in Learn mode, THE Reducer SHALL never pause the band for a chord.
2. WHEN a correct chord is matched inside the window, THE Reducer SHALL record `onTime` and emit `hit` feedback.
3. WHEN a Learn judging window closes without a correct match, THE Reducer SHALL record `wrong` if the last judged result was incorrect, `incomplete` if it was incomplete, and `missed` otherwise, and emit matching feedback.
4. THE Reducer SHALL count outcomes in `stats` for a running accuracy.

### Requirement 5: Jam mode

**User Story:** As a player, I want a mode with no targets, so that I can play freely with the band.

#### Acceptance Criteria

1. WHILE in Jam mode, THE Reducer SHALL never open a window, judge a chord or pause the band for a chord.

### Requirement 6: A pure, deterministic state machine

**User Story:** As a developer, I want the musical logic as a pure reducer with checked invariants, so that the hero moment is testable without a sound card.

#### Acceptance Criteria

1. THE Reducer SHALL use exactly the states `IDLE`, `READY`, `PLAYING`, `WAITING_FOR_CHORD`, `CHORD_RECOGNIZED`, `RESUMING`, `PAUSED` and `COMPLETED`.
2. THE Reducer SHALL never mutate its input state and SHALL take all time from event data (`at`, `tick.position`).
3. FOR ALL event sequences, THE Reducer SHALL produce only states that pass `stateErrors`: a known status, `cpIndex` in range, one outcome slot per checkpoint, waiting only in Adaptive with an open window at exactly the checkpoint time, a resume point whenever recognised, and a non-negative position.
4. THE `engine/adaptive` folder SHALL import nothing from React, Tone, the audio or UI folders and SHALL not use `window`, `document`, `AudioContext`, `setTimeout`, `setInterval`, `performance` or `Date`.

### Requirement 7: Edge cases

**User Story:** As a player, I want the engine to behave sensibly when I seek, pause, skip, switch modes or lose my MIDI device, so that I am never stuck.

#### Acceptance Criteria

1. WHEN notes are held across a change, THE Reducer SHALL judge them with the fresh-note rule, so that releasing a wrong note while adding the right one recognises the chord.
2. WHEN consecutive chords share notes, THE Reducer SHALL not resolve the next checkpoint from stale shared notes alone.
3. WHEN the same chord returns after a gap, THE Reducer SHALL wait for it again.
4. WHEN seeking while waiting, THE Reducer SHALL drop the evidence, re-arm checkpoints from the new position and continue to the next checkpoint.
5. WHEN paused manually while waiting and then played, THE Reducer SHALL wait again at the same checkpoint without starting the band.
6. WHEN the MIDI device disconnects while waiting, THE Reducer SHALL release held notes, stay waiting, set an input hint, and still accept other input.
7. WHEN skip is pressed while waiting, THE Reducer SHALL resolve the checkpoint `skipped` and resume from the change; WHEN pressed while playing, THE Reducer SHALL resolve the next checkpoint `skipped` so the band does not wait there.
8. WHEN the mode switches from Adaptive to Learn or Jam while waiting, THE Reducer SHALL resume the band from the change; WHEN it switches to Adaptive mid-song, THE Reducer SHALL wait at the next change.
9. WHEN the song ends, THE Reducer SHALL stop the band and enter `COMPLETED`; WHEN play is pressed after that, THE Reducer SHALL reset the pass and start from 0.
10. THE Reducer SHALL treat note-on with velocity 0 as note-off.

### Requirement 8: Conductor and test handle

**User Story:** As the developer of the hero e2e test, I want the engine wired to real audio and inspectable from a browser, so that the hero moment is proven end to end.

#### Acceptance Criteria

1. THE Conductor SHALL send the reducer a `tick` every 10 ms with the position read from the band engine's audio clock, and apply every effect to the band engine (`playFrom`, `pauseWithFade`, `seek`, `stop`).
2. THE Conductor SHALL send every note to the piano before the reducer, so that the player's instrument keeps sounding while the band waits.
3. WHEN the band is playing and the position reaches the end, THE Conductor SHALL dispatch `ended`.
4. WHERE the build is a dev or test build, THE System SHALL expose `window.__ghostband` for reading engine state and injecting notes, and SHALL not expose it in the production build.
5. WHEN, in the running app in Adaptive mode, the player does not play the next chord, THE System SHALL reach `WAITING_FOR_CHORD`, hold the transport position, keep waiting on a wrong chord, and resume from the checkpoint when the right chord is injected.

### Requirement 9: Practice loop

**User Story:** As a learner stuck on one phrase, I want the band to repeat that phrase until I have it, so that I can practise a hard change without restarting the song by hand.

#### Acceptance Criteria

1. WHEN the player sets a loop (start and end in song seconds), THE Reducer SHALL store it in its state; WHEN the loop is set to null, THE Reducer SHALL clear it.
2. WHEN the position reaches the loop end while the band is playing, THE Reducer SHALL move the band back to the loop start without pausing it.
3. WHEN the loop wraps, THE Reducer SHALL re-arm the checkpoints from the loop start, so that each pass is judged again and, in Adaptive mode, waited for again, and SHALL not wait at a checkpoint at the loop end.
4. WHEN the loop is cleared during playback, THE Reducer SHALL let the song continue past the former loop end.
