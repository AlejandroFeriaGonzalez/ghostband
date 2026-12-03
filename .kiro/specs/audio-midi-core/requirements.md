# Requirements Document

## Introduction

This spec covers the real-time sound and input layer (brief §7): the synchronised multitrack band engine, the player's piano, and every note input (Web MIDI, computer keyboard, on-screen keys, test injection). It lives in `frontend/src/engine/audio/`, `frontend/src/engine/instrument/`, `frontend/src/services/midi/` and `frontend/src/services/input/`. The real-time steering rules apply: one audio clock, one shared `AudioContext`, sample-accurate starts with fresh source nodes, click-free fades, MIDI hygiene and injectable inputs.

## Glossary

- **AudioEngine**: the brief's interface (`loadTracks`, `play`, `pause`, `stop`, `seek`, `getCurrentTime`, `setTrackVolume`, `setTrackMuted`, `setTrackSolo`, `dispose`) in `engine/audio/types.ts`.
- **BandEngine**: `AudioEngine` plus `context`, `duration`, `isPlaying`, `isRunning`, `playFrom`, `pauseWithFade` and `decodedBytes`; implemented by `WebAudioEngine`.
- **Band bus**: the `GainNode` every track gain feeds; it is ramped for pause, resume and seek.
- **Transport state**: `{playing, offset, startedAt, duration}` in `engine/audio/transport.ts`.
- **Lookahead**: `LOOKAHEAD_SEC` (30 ms), the delay between scheduling and starting sources.
- **Shared context**: the single `AudioContext` from `getSharedAudioContext()`.
- **Instrument**: the player's piano (`Instrument` in `engine/instrument/types.ts`), on its own bus.
- **NoteEvent**: `noteOn`, `noteOff` or `releaseAll`, tagged with a `NoteSourceKind` (`midi`, `keyboard`, `screen`, `test`) and a time `at` in seconds.
- **NoteBus**: `createNoteBus()`, the single stream all note sources emit into.
- **MidiService**: the contract in `services/midi/types.ts`, implemented by `createWebMidiService()`.

## Requirements

### Requirement 1: Sample-accurate multitrack playback

**User Story:** As a player, I want every stem of the band to start and stay together, so that the band sounds like one recording.

#### Acceptance Criteria

1. THE BandEngine SHALL decode each track to an `AudioBuffer` and route it through its own `GainNode` into the band bus, and the band bus into the context destination.
2. WHEN playback starts, resumes or seeks while playing, THE BandEngine SHALL create fresh `AudioBufferSourceNode`s for every track, all started with the same `when` and the same `offset`.
3. THE BandEngine SHALL never restart or reuse a source node.
4. WHEN a start is requested while a fade-out is still running, THE BandEngine SHALL schedule the new sources after the fade-out ends.
5. IF the context is suspended WHEN play is requested THEN THE BandEngine SHALL resume the context before starting sources, and a pause issued during that resume SHALL cancel the pending play.

### Requirement 2: Position from the audio clock

**User Story:** As a developer, I want the song position to come only from `AudioContext.currentTime` arithmetic, so that the chord guidance and the adaptive engine never drift from the audio.

#### Acceptance Criteria

1. WHILE playing, THE transport SHALL report position = offset + max(0, ctxTime − startedAt), clamped to [0, duration].
2. WHILE playing, THE reported position SHALL never decrease as the context clock advances.
3. WHEN paused, THE transport SHALL freeze the position read at the moment of the pause.
4. WHEN a seek to t is requested, THE transport SHALL clamp t to [0, duration] and keep the current play state.
5. WHEN stopped, THE transport SHALL pause and rewind to 0.
6. WHEN the position reaches the end, THE BandEngine SHALL report `isPlaying` false while `isRunning` stays true, and a later `play()` SHALL start again from 0.

### Requirement 3: No clicks

**User Story:** As a player, I want pauses, resumes and seeks to be silent transitions, so that the band waiting for me sounds intentional.

#### Acceptance Criteria

1. WHEN pausing, THE BandEngine SHALL hold the band bus's current gain, ramp it to 0 over the fade time (30 ms by default) and stop the sources at the end of the ramp.
2. WHEN starting, THE BandEngine SHALL ramp the band bus from 0 to 1 over the requested fade-in, never faster than 5 ms.
3. WHEN tracks are reloaded or the engine is disposed shortly after a pause, THE BandEngine SHALL wait for the fade-out to finish before disconnecting nodes.
4. WHEN disposed, THE BandEngine SHALL fade, stop and disconnect its own nodes without closing the shared context.

### Requirement 4: Mixer

**User Story:** As a learner, I want volume, mute and solo per stem, so that I can hear the parts I need.

#### Acceptance Criteria

1. THE mixer SHALL map volume v in [0, 1] to gain v², clamping out-of-range and non-finite input.
2. WHILE no track is soloed, THE mixer SHALL make a track audible unless it is muted.
3. WHILE any track is soloed, THE mixer SHALL make only soloed tracks audible, including soloed tracks that are muted (solo beats mute).
4. THE mixer SHALL keep every effective gain within [0, 1].
5. WHEN a volume, mute or solo changes, THE BandEngine SHALL apply the new gains with `setTargetAtTime`.

### Requirement 5: Track loading errors and memory

**User Story:** As a user, I want a specific error when a stem cannot be loaded, so that I know what went wrong.

#### Acceptance Criteria

1. IF a track cannot be fetched THEN THE BandEngine SHALL reject with a `TrackLoadError` of code `fetch` naming the track id.
2. IF a track cannot be decoded THEN THE BandEngine SHALL reject with a `TrackLoadError` of code `decode`.
3. IF tracks differ in length or sample rate THEN THE BandEngine SHALL reject with a `TrackLoadError` of code `mismatch` that names both tracks and their lengths.
4. THE BandEngine SHALL report the decoded size of all buffers through `decodedBytes()`.

### Requirement 6: One shared AudioContext and measured latency

**User Story:** As a player, I want the piano and the band on one clock, and the real latency numbers, so that I can trust what I hear and tune it.

#### Acceptance Criteria

1. THE System SHALL create one shared `AudioContext` lazily, with latency hint `interactive` unless another hint is given.
2. WHILE a shared context is open, THE System SHALL return the existing context even if a different hint is requested; a new hint SHALL take effect only after `closeSharedAudioContext()`.
3. THE System SHALL report `baseLatency` and `outputLatency` exactly as the browser gives them, and `null` when the browser does not report them.

### Requirement 7: The player's piano

**User Story:** As a player, I want a convincing, responsive piano that keeps sounding while the band waits, so that playing feels like playing.

#### Acceptance Criteria

1. THE Instrument SHALL play the self-hosted Salamander Grand Piano subset (CC BY 3.0, with `ATTRIBUTION.txt`) once loaded, and a synth piano until then.
2. IF the samples fail to load or time out THEN THE Instrument SHALL keep the synth voice and `load()` SHALL still resolve.
3. THE Instrument SHALL map MIDI velocity to gain on a squared curve with a floor, and treat velocity 0 as note-off.
4. WHEN a held key is struck again, THE Instrument SHALL release the previous strike before the new one.
5. WHEN `releaseAll` is called, THE Instrument SHALL release every sounding voice, including each synth note individually.
6. THE Instrument SHALL run on the shared context with its own output bus, so that pausing the band bus never silences it.
7. WHERE the player chooses the electric piano in Settings, THE System SHALL release the current instrument's notes, switch to an FM electric-piano voice on the same shared context and own bus, and show "Electric piano" as the instrument name; WHEN the player switches back, THE System SHALL load the grand piano again.

### Requirement 8: Web MIDI input

**User Story:** As a keyboard player, I want my MIDI keyboard to work without setup and never leave stuck notes, so that I can just play.

#### Acceptance Criteria

1. IF the browser has no `requestMIDIAccess` THEN THE MidiService SHALL report status `unsupported`.
2. IF MIDI permission is denied THEN THE MidiService SHALL report status `denied` with a message saying how to allow it.
3. WHEN access is granted, THE MidiService SHALL go from `requesting` to `ready` and list the input devices.
4. THE MidiService SHALL accept note messages on all 16 channels, treat note-on with velocity 0 as note-off, and ignore other or malformed messages without throwing.
5. WHEN connected with no device id, THE MidiService SHALL listen to every input, including inputs plugged in later.
6. WHEN a listened device is unplugged, THE MidiService SHALL emit `releaseAll` with reason `disconnect` and stop delivering events from it; WHEN it is plugged back in, THE MidiService SHALL re-attach.
7. WHEN `disconnect()` or `dispose()` is called while notes are held, THE MidiService SHALL emit `releaseAll` and stop delivering events.
8. THE MidiService SHALL stamp each event with `at` = `event.timeStamp / 1000`.
9. THE Studio settings SHALL offer a device picker listing every input, with "All inputs" as the default.
10. WHEN tested with a physical controller (Arturia MiniLab 3), THE MidiService SHALL deliver its notes as a generic controller.

### Requirement 9: Keyboard, on-screen keys and the note bus

**User Story:** As a player without a MIDI keyboard, I want to play with the computer keyboard or the mouse, so that I can still use every mode.

#### Acceptance Criteria

1. THE keyboard input SHALL map the home row by physical key code (`KeyA` = C of the current octave, `KeyW` = C#, up to `Quote`), with Z and X shifting the octave within 2 to 5 so that C2 to C6 are reachable.
2. THE keyboard input SHALL ignore key repeat, keys typed into form fields and shortcuts with Ctrl, Meta or Alt.
3. WHEN the octave changes while keys are held, THE keyboard input SHALL release each held note at the pitch it started on.
4. WHEN the window loses focus or Meta is released, THE keyboard input SHALL release every held note.
5. THE NoteBus SHALL track held notes per source, expand a source's `releaseAll` into one `noteOff` per held note followed by the `releaseAll`, and drop note-offs for notes the source does not hold.
6. WHEN the window loses focus, THE NoteBus blur handler SHALL release every source, and a throwing listener SHALL not stop other listeners.
7. THE on-screen piano SHALL emit notes through the same NoteBus as every other source.
