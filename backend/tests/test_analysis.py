"""Analysis tests: Hypothesis properties of the segment post-processing plus fast synthetic-signal tests."""

from __future__ import annotations

import numpy as np
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from app.analysis import (
    N_STATE,
    N_STATES,
    NOTE_NAMES,
    analyse_rhythm,
    build_segments,
    chord_label,
    chord_templates,
    detect_chords,
    emission_scores,
    estimate_key,
    posteriors,
    state_label,
    state_root_quality,
    step_boundaries,
    tempo_from_beats,
    viterbi_states,
)
from app.models import triad_pcs

SR = 22050


# ---- post-processing properties --------------------------------------------------------------


@st.composite
def step_sequences(draw: st.DrawFn) -> tuple[list[float], list[int], list[float], float]:
    n = draw(st.integers(min_value=1, max_value=60))
    gaps = draw(st.lists(st.floats(min_value=0.01, max_value=3.0), min_size=n, max_size=n))
    start = draw(st.floats(min_value=0.0, max_value=5.0))
    bounds = [start]
    for g in gaps:
        bounds.append(bounds[-1] + g)
    states = draw(st.lists(st.integers(min_value=0, max_value=N_STATES - 1), min_size=n, max_size=n))
    confs = draw(st.lists(st.floats(min_value=0.0, max_value=1.0), min_size=n, max_size=n))
    min_len = draw(st.floats(min_value=0.0, max_value=4.0))
    return bounds, states, confs, min_len


@settings(max_examples=300, deadline=None)
@given(step_sequences())
def test_segments_ordered_contiguous_and_consistent(case: tuple[list[float], list[int], list[float], float]) -> None:
    bounds, states, confs, min_len = case
    segs = build_segments(bounds, states, confs, min_len)
    assert segs, "at least one segment"
    # cover exactly [first, last] with no gaps or overlaps
    assert segs[0].start == pytest.approx(bounds[0])
    assert segs[-1].end == pytest.approx(bounds[-1])
    for a, b in zip(segs, segs[1:], strict=False):
        assert a.end == b.start
        assert a.label != b.label, "repeats must be merged"
    for s in segs:
        assert s.end > s.start
        assert 0.0 <= s.confidence <= 1.0
        if s.label == "N":
            assert s.root is None and s.quality is None and s.pitchClasses == []
        else:
            assert s.root is not None and s.quality is not None
            assert chord_label(s.root, s.quality) == s.label
            assert sorted(s.pitchClasses) == sorted(triad_pcs(s.root, s.quality))
    # nothing shorter than min_len survives unless it is the only segment
    if len(segs) > 1:
        assert all(s.end - s.start >= min_len - 1e-9 for s in segs)


@settings(max_examples=200, deadline=None)
@given(step_sequences())
def test_segment_labels_come_from_input_states(case: tuple[list[float], list[int], list[float], float]) -> None:
    bounds, states, confs, min_len = case
    labels = {state_label(s) for s in states}
    assert {s.label for s in build_segments(bounds, states, confs, min_len)} <= labels


@settings(max_examples=200, deadline=None)
@given(
    st.lists(st.floats(min_value=-5.0, max_value=400.0, allow_nan=False), max_size=80),
    st.floats(min_value=0.002, max_value=400.0),
)
def test_step_boundaries_strictly_increasing_and_cover(beats: list[float], duration: float) -> None:
    grid = step_boundaries(sorted(beats), duration)
    assert grid[0] == 0.0
    assert grid[-1] == pytest.approx(duration, abs=1e-3)
    assert all(b > a for a, b in zip(grid, grid[1:], strict=False))


def test_short_flicker_is_absorbed_into_longer_neighbour() -> None:
    # Am (2 s) | F flicker (0.2 s) | Am (2 s) | C (2 s)
    segs = build_segments([0, 2, 2.2, 4.2, 6.2], [21, 5, 21, 0], [0.9, 0.3, 0.9, 0.8], min_len=0.5)
    assert [s.label for s in segs] == ["Am", "C"]
    assert (segs[0].start, segs[0].end) == (0, 4.2)


def test_build_segments_rejects_bad_input() -> None:
    with pytest.raises(ValueError):
        build_segments([0, 1], [0, 1], [1, 1], 0.5)
    with pytest.raises(ValueError):
        build_segments([0, 1, 1], [0, 1], [1, 1], 0.5)


# ---- labels and templates ---------------------------------------------------------------------


def test_state_labels_use_project_spelling() -> None:
    labels = [state_label(s) for s in range(N_STATES)]
    assert labels[:12] == NOTE_NAMES
    assert labels[12:24] == [n + "m" for n in NOTE_NAMES]
    assert labels[N_STATE] == "N"
    assert state_root_quality(13) == (1, "min") and state_label(13) == "C#m"


def test_templates_pick_the_right_triad_from_clean_chroma() -> None:
    t = chord_templates()
    for s in range(24):
        root, quality = state_root_quality(s)
        assert root is not None and quality is not None
        chroma = np.zeros((12, 1))
        chroma[triad_pcs(root, quality), 0] = 1.0
        assert int(np.argmax(t @ chroma[:, 0])) == s


def test_emissions_silence_and_flat_chroma_are_no_chord() -> None:
    chroma = np.zeros((12, 3))
    chroma[[0, 4, 7], 0] = 1.0  # C major
    chroma[:, 1] = 1.0  # flat noise
    silent = np.array([False, False, True])
    post = posteriors(emission_scores(chroma, silent))
    assert post.shape == (N_STATES, 3)
    assert np.allclose(post.sum(axis=0), 1.0)
    assert int(np.argmax(post[:, 0])) == 0
    assert int(np.argmax(post[:, 1])) == N_STATE
    assert int(np.argmax(post[:, 2])) == N_STATE


def test_viterbi_removes_a_single_noisy_step() -> None:
    chroma = np.zeros((12, 9))
    chroma[[9, 0, 4], :] = 1.0  # Am everywhere ...
    chroma[[9, 0, 4], 4] = [0.6, 1.0, 1.0]  # ... one step leaning to C major
    chroma[7, 4] = 0.7
    states = viterbi_states(posteriors(emission_scores(chroma, np.zeros(9, dtype=bool))))
    assert set(states.tolist()) == {21}


# ---- tempo ------------------------------------------------------------------------------------


def test_tempo_from_beats_is_exact_and_tolerates_a_missed_beat() -> None:
    period = 60 / 84
    beats = [0.3 + i * period for i in range(40)]
    assert tempo_from_beats(beats) == pytest.approx(84.0, abs=0.01)
    del beats[17]
    assert tempo_from_beats(beats) == pytest.approx(84.0, abs=0.01)


@settings(max_examples=200, deadline=None)
@given(
    st.floats(min_value=60.0, max_value=180.0),
    st.integers(min_value=16, max_value=400),
    st.lists(st.floats(min_value=-0.012, max_value=0.012), min_size=400, max_size=400),
    st.sets(st.integers(min_value=1, max_value=398), max_size=10),
)
def test_tempo_from_jittered_beats_with_gaps(bpm: float, n: int, jitter: list[float], missing: set[int]) -> None:
    # Regression: frame-quantised beats (period off by ~1%) used to accumulate index errors over
    # ~100 beats and report 82.9 BPM for the 84 BPM demo.
    period = 60.0 / bpm
    frame = 256 / 22050  # beat times come quantised to the onset-envelope hop
    beats = [
        round((i * period + jitter[i] + 0.012) / frame) * frame for i in range(n) if i not in missing or i in (0, n - 1)
    ]
    assert tempo_from_beats(beats) == pytest.approx(bpm, rel=0.01)


def click_track(bpm: float, seconds: float) -> np.ndarray:
    y = np.zeros(int(seconds * SR), dtype=np.float32)
    click = (np.exp(-np.arange(400) / 60.0) * np.sin(2 * np.pi * 1500 * np.arange(400) / SR)).astype(np.float32)
    t = 0.25
    while t < seconds - 0.05:
        i = int(t * SR)
        y[i : i + click.size] += click[: y.size - i]
        t += 60.0 / bpm
    return y


def test_rhythm_on_click_track() -> None:
    r = analyse_rhythm(click_track(100.0, 12.0), SR)
    assert r.tempo_bpm == pytest.approx(100.0, rel=0.02)
    assert len(r.beats) >= 15
    assert all(b > a for a, b in zip(r.beats, r.beats[1:], strict=False))


def test_rhythm_on_silence_reports_uncertainty() -> None:
    r = analyse_rhythm(np.zeros(SR * 3, dtype=np.float32), SR)
    assert r.tempo_bpm is None and r.beats == [] and r.warnings


def test_regular_click_track_has_no_rhythm_warnings() -> None:
    assert analyse_rhythm(click_track(100.0, 12.0), SR).warnings == []


def test_too_few_beats_warns_that_the_grid_is_unreliable() -> None:
    # Two clicks in 1.5 s: the tracker finds fewer than four beats.
    y = np.zeros(int(1.5 * SR), dtype=np.float32)
    click = (np.exp(-np.arange(400) / 60.0) * np.sin(2 * np.pi * 1500 * np.arange(400) / SR)).astype(np.float32)
    for t in (0.3, 1.0):
        y[int(t * SR) : int(t * SR) + click.size] += click
    r = analyse_rhythm(y, SR)
    assert len(r.beats) < 4
    assert r.warnings == ["Very few beats were detected; the beat grid is unreliable."]


def test_irregular_beats_warn_that_grid_and_tempo_may_be_unreliable(monkeypatch: pytest.MonkeyPatch) -> None:
    # librosa's tracker regularises real click tracks (tempo jumps, accelerandi and random clicks all
    # came out with an inter-beat coefficient of variation below 0.12 when tried), so the tracker's
    # output is replaced here to exercise the warning rule itself: CV of the inter-beat intervals > 0.15.
    import librosa

    from app.analysis import BEAT_HOP

    times = np.cumsum([0.5] + [0.3, 0.9] * 10)  # CV = 0.5
    frames = np.round(times * SR / BEAT_HOP).astype(int)
    monkeypatch.setattr(librosa.beat, "beat_track", lambda **_: (np.array([100.0]), frames))
    r = analyse_rhythm(click_track(100.0, 12.0), SR)
    assert len(r.beats) == len(times)
    assert r.tempo_bpm is not None
    assert r.warnings == ["The beat is irregular; the beat grid and tempo may be unreliable."]

    steady = np.round(np.arange(0.5, 11.0, 0.6) * SR / BEAT_HOP).astype(int)
    monkeypatch.setattr(librosa.beat, "beat_track", lambda **_: (np.array([100.0]), steady))
    assert analyse_rhythm(click_track(100.0, 12.0), SR).warnings == []


# ---- chords on synthetic triads ---------------------------------------------------------------


def triad_audio(chords: list[tuple[int, str]], seconds_each: float) -> np.ndarray:
    """Harmonic-rich triads (root in the bass), with a gentle envelope per chord."""
    n = int(seconds_each * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.02) * np.exp(-t / 3.0)
    out = []
    for root, quality in chords:
        pcs = triad_pcs(root, quality)
        y = np.zeros(n)
        midis = [36 + pcs[0]] + [60 + ((p - pcs[0]) % 12) + pcs[0] for p in pcs]
        for m in midis:
            f = 440.0 * 2 ** ((m - 69) / 12)
            for h, a in ((1, 1.0), (2, 0.4), (3, 0.2)):
                y += a * np.sin(2 * np.pi * f * h * t)
        out.append(y * env)
    return (0.1 * np.concatenate(out)).astype(np.float32)


def test_detect_chords_on_synthetic_progression() -> None:
    prog = [(9, "min"), (5, "maj"), (2, "min"), (4, "maj"), (0, "maj"), (7, "maj")]
    seconds_each = 2.0
    y = triad_audio(prog, seconds_each)
    beats = [i * 0.5 for i in range(1, int(len(prog) * seconds_each / 0.5))]
    res = detect_chords(y, SR, beats, len(prog) * seconds_each)
    labels = [c.label for c in res.chords]
    assert labels == ["Am", "F", "Dm", "E", "C", "G"]
    for c, i in zip(res.chords, range(len(prog)), strict=True):
        assert c.start == pytest.approx(i * seconds_each, abs=1e-6)
        assert c.confidence > 0.5


def test_detect_chords_on_silence_is_no_chord_with_warning() -> None:
    res = detect_chords(np.zeros(SR * 4, dtype=np.float32), SR, [0.5, 1.0, 1.5, 2.0], 4.0)
    assert [c.label for c in res.chords] == ["N"]
    assert res.warnings


def pitch_class_audio(chords: list[list[int]], seconds_each: float) -> np.ndarray:
    """Any set of pitch classes (around middle C), harmonic-rich, one block per entry."""
    n = int(seconds_each * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.02) * np.exp(-t / 3.0)
    out = []
    for pcs in chords:
        y = np.zeros(n)
        for p in pcs:
            f = 440.0 * 2 ** ((60 + p - 69) / 12)
            for h, a in ((1, 1.0), (2, 0.4), (3, 0.2)):
                y += a * np.sin(2 * np.pi * f * h * t)
        out.append(y * env)
    return (0.1 * np.concatenate(out)).astype(np.float32)


def test_low_confidence_warning_when_over_a_quarter_of_the_timeline_is_uncertain() -> None:
    # Augmented triads (C E G#, D F# A#) match six major/minor triads equally well, so every
    # step's posterior stays below LOW_CONFIDENCE (0.5).
    beats = [i * 0.5 for i in range(1, 16)]
    res = detect_chords(pitch_class_audio([[0, 4, 8], [2, 6, 10]] * 2, 2.0), SR, beats, 8.0)
    voiced = [c for c in res.chords if c.label != "N"]
    assert voiced and all(c.confidence < 0.5 for c in voiced)
    assert res.warnings == ["100% of the chord timeline has low confidence; treat those chords as guesses."]

    # Clean triads on the same grid: confident, no warning.
    clean = detect_chords(pitch_class_audio([[9, 0, 4], [5, 9, 0], [0, 4, 7], [7, 11, 2]], 2.0), SR, beats, 8.0)
    assert [c.label for c in clean.chords] == ["Am", "F", "C", "G"]
    assert clean.warnings == []


def test_detuned_recording_is_still_recognised() -> None:
    # +40 cents: the tuning estimate must pull the chroma back onto the semitone grid.
    prog = [(9, "min"), (5, "maj"), (0, "maj"), (7, "maj")]
    y = triad_audio(prog, 2.0)
    import librosa

    shifted = librosa.effects.pitch_shift(y, sr=SR, n_steps=0.4)
    res = detect_chords(shifted, SR, [i * 0.5 for i in range(1, 16)], 8.0)
    assert [c.label for c in res.chords] == ["Am", "F", "C", "G"]
    assert 0.25 < res.tuning < 0.55


# ---- key --------------------------------------------------------------------------------------


def chord_chroma(chords: list[tuple[int, str]]) -> np.ndarray:
    c = np.zeros((12, len(chords)))
    for i, (r, q) in enumerate(chords):
        c[triad_pcs(r, q), i] = 1.0 / 3
    return c


def test_key_of_a_clear_minor_progression() -> None:
    prog = [(9, "min"), (5, "maj"), (2, "min"), (4, "maj")] * 4 + [(9, "min")] * 4
    res = estimate_key(chord_chroma(prog))
    assert res.key is not None and res.key.label == "A minor" and res.key.tonic == 9 and res.key.mode == "minor"
    assert res.margin >= 0.05


def test_key_withheld_when_ambiguous() -> None:
    # C, Eb, F# and A major in equal measure: the chroma is symmetric under a minor-third rotation,
    # so four keys tie exactly and nothing should be reported.
    res = estimate_key(chord_chroma([(0, "maj"), (3, "maj"), (6, "maj"), (9, "maj")] * 4))
    assert res.margin < 1e-6
    assert res.key is None


def test_key_of_silence_is_none() -> None:
    assert estimate_key(np.zeros((12, 4))).key is None
