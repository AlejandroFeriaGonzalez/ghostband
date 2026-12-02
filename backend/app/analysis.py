"""Classical DSP music analysis: beats/tempo, chords (24 triads + "N"), key.

Pipeline (chords): mono 22.05 kHz -> harmonic part (HPSS) -> tuning estimate -> CQT chroma ->
beat-synchronous median -> cosine match against 24 major/minor triad templates plus "N" ->
Viterbi smoothing (sticky transitions) -> merge repeats -> absorb segments shorter than ~1 beat.

Everything here is deterministic and free of I/O; callers pass numpy arrays.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

import numpy as np

from app.models import ChordSegment, KeyEstimate, triad_pcs

ANALYSIS_SR = 22050
HOP = 512  # chroma hop (23 ms)
BEAT_HOP = 256  # finer onset envelope for beat tracking (measured: smaller beat offset than 512)
NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]

# State space: 0..11 major triads (root = index), 12..23 minor triads (root = index - 12), 24 = "N".
N_STATE = 24
N_STATES = 25

# Viterbi self-transition probability per beat step (chords usually last several beats).
SELF_TRANSITION = 0.6
# Softmax temperature turning cosine scores into per-step posteriors.
TEMPERATURE = 0.05
# Beats quieter than this (relative to the 95th-percentile beat level) are treated as silence -> "N".
SILENCE_DB = -40.0
# Segments shorter than this fraction of the median beat period are absorbed into a neighbour.
MIN_SEGMENT_BEATS = 0.9
LOW_CONFIDENCE = 0.5

# Krumhansl-Kessler key profiles.
_KS_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_KS_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
# The key is reported only if the best profile correlation beats the runner-up by this much.
KEY_MIN_MARGIN = 0.05
KEY_MIN_CORRELATION = 0.6


# ---- labels ----------------------------------------------------------------------------------


Quality = Literal["maj", "min"]


def state_root_quality(state: int) -> tuple[int | None, Quality | None]:
    if state == N_STATE:
        return None, None
    if 0 <= state < 12:
        return state, "maj"
    if 12 <= state < 24:
        return state - 12, "min"
    raise ValueError(f"invalid chord state {state}")


def chord_label(root: int | None, quality: str | None) -> str:
    if root is None or quality is None:
        return "N"
    return NOTE_NAMES[root % 12] + ("m" if quality == "min" else "")


def state_label(state: int) -> str:
    return chord_label(*state_root_quality(state))


def chord_templates() -> np.ndarray:
    """(24, 12) L2-normalised binary triad templates; row index = state."""
    t = np.zeros((24, 12))
    for s in range(24):
        root, quality = state_root_quality(s)
        assert root is not None and quality is not None
        t[s, triad_pcs(root, quality)] = 1.0
    return t / np.linalg.norm(t, axis=1, keepdims=True)


# ---- small helpers ---------------------------------------------------------------------------


def to_mono(audio: np.ndarray) -> np.ndarray:
    a = np.asarray(audio, dtype=np.float32)
    return a.mean(axis=0) if a.ndim == 2 else a


def prepare(audio: np.ndarray, sr: int) -> np.ndarray:
    """Mono float32 at ANALYSIS_SR."""
    y = to_mono(audio)
    if sr != ANALYSIS_SR:
        import librosa

        y = librosa.resample(y, orig_sr=sr, target_sr=ANALYSIS_SR, res_type="soxr_hq")
    return np.ascontiguousarray(y, dtype=np.float32)


# ---- rhythm ----------------------------------------------------------------------------------


@dataclass
class RhythmResult:
    tempo_bpm: float | None
    beats: list[float]
    warnings: list[str] = field(default_factory=list)


def tempo_from_beats(beats: Sequence[float]) -> float:
    """BPM from a least-squares line through the beat times.

    Beat indices come from rounding against the median inter-beat interval, so a missed beat
    doesn't bend the fit. This avoids the frame quantisation of a plain median interval.
    """
    b = np.asarray(beats, dtype=float)
    ibi = np.diff(b)
    period = float(np.median(ibi))
    # Index steps come from each gap on its own (1 normally, 2 for a missed beat), so a slightly
    # wrong median period can't accumulate into wrong indices over a long song.
    idx = np.concatenate([[0.0], np.cumsum(np.maximum(1.0, np.round(ibi / period)))])
    slope = float(np.polyfit(idx, b, 1)[0]) if idx[-1] > 0 else period
    return round(60.0 / slope, 2)


def analyse_rhythm(audio: np.ndarray, sr: int) -> RhythmResult:
    """Beat tracking on the full mix; tempo from a line fit through the beats."""
    import librosa

    y = prepare(audio, sr)
    if y.size < ANALYSIS_SR or float(np.sqrt(np.mean(y**2))) < 1e-4:
        return RhythmResult(None, [], ["The recording is too short or too quiet to track beats."])
    tempo_raw, frames = librosa.beat.beat_track(y=y, sr=ANALYSIS_SR, hop_length=BEAT_HOP, units="frames")
    times = librosa.frames_to_time(frames, sr=ANALYSIS_SR, hop_length=BEAT_HOP)
    beats = sorted({round(float(t), 3) for t in times})
    warnings: list[str] = []
    if len(beats) >= 4:
        tempo: float | None = tempo_from_beats(beats)
        ibi = np.diff(beats)
        cv = float(np.std(ibi) / np.mean(ibi))
        if cv > 0.15:
            warnings.append("The beat is irregular; the beat grid and tempo may be unreliable.")
    else:
        t = float(np.atleast_1d(tempo_raw)[0])
        tempo = round(t, 2) if t > 0 else None
        warnings.append("Very few beats were detected; the beat grid is unreliable.")
    return RhythmResult(tempo, beats, warnings)


# ---- chords ----------------------------------------------------------------------------------


def step_boundaries(beats: Sequence[float], duration: float, fallback_step: float = 0.5) -> list[float]:
    """Time grid for beat-synchronous aggregation: 0, beats..., duration (strictly increasing)."""
    inner = [b for b in beats if 0.0 < b < duration - 1e-3]
    if len(inner) < 2:
        n = max(1, int(np.ceil(duration / fallback_step)))
        inner = [i * fallback_step for i in range(1, n) if i * fallback_step < duration - 1e-3]
    else:
        # Extend the grid at the median beat period before the first and after the last tracked
        # beat (beat trackers trim quiet intros/outros), so those parts get beat-sized steps too.
        period = float(np.median(np.diff(inner)))
        if period > 0.05:
            head = []
            t = inner[0] - period
            while t > period / 2:
                head.append(t)
                t -= period
            tail = []
            t = inner[-1] + period
            while t < duration - period / 2:
                tail.append(t)
                t += period
            inner = [*reversed(head), *inner, *tail]
    grid = [0.0, *inner, float(duration)]
    out = [round(grid[0], 3)]
    for t in grid[1:]:
        r = round(t, 3)
        if r > out[-1]:
            out.append(r)
    if len(out) == 1:  # duration rounds to 0: degenerate
        out.append(round(out[0] + 0.001, 3))
    return out


def emission_scores(chroma: np.ndarray, silent: np.ndarray) -> np.ndarray:
    """(25, n) scores: cosine to each triad template; "N" wins for silence or flat chroma."""
    n = chroma.shape[1]
    c = chroma / (np.linalg.norm(chroma, axis=0, keepdims=True) + 1e-9)
    scores = np.zeros((N_STATES, n))
    scores[:24] = chord_templates() @ c
    flat = np.ones(12) / np.sqrt(12)
    scores[N_STATE] = flat @ c - 0.25
    scores[N_STATE, silent] = 1.0
    if silent.any():
        scores[:24, silent] = 0.0
    return scores


def posteriors(scores: np.ndarray, temperature: float = TEMPERATURE) -> np.ndarray:
    z = scores / temperature
    z = z - z.max(axis=0, keepdims=True)
    p = np.exp(z)
    return p / p.sum(axis=0, keepdims=True)


def viterbi_states(post: np.ndarray, self_prob: float = SELF_TRANSITION) -> np.ndarray:
    import librosa

    transition = librosa.sequence.transition_loop(N_STATES, self_prob)
    return np.asarray(librosa.sequence.viterbi(post, transition), dtype=int)


def build_segments(
    boundaries: Sequence[float],
    states: Sequence[int],
    confidences: Sequence[float],
    min_len: float,
) -> list[ChordSegment]:
    """Turns per-step labels into clean segments.

    `boundaries` has len(states) + 1 strictly increasing times. Consecutive equal labels merge;
    then the shortest segment below `min_len` is repeatedly absorbed into its longer neighbour
    (so nothing shorter than `min_len` survives unless it is the only segment). Confidence is the
    time-weighted mean of the per-step confidences of the steps that kept their label.
    """
    if len(boundaries) != len(states) + 1 or not states:
        raise ValueError("need len(boundaries) == len(states) + 1 >= 2")
    # runs: [start, end, state, conf_mass, conf_time]
    runs: list[list[Any]] = []
    for i, s in enumerate(states):
        a, b = float(boundaries[i]), float(boundaries[i + 1])
        if not b > a:
            raise ValueError("boundaries must be strictly increasing")
        conf = float(np.clip(confidences[i], 0.0, 1.0))
        if runs and runs[-1][2] == s:
            runs[-1][1] = b
            runs[-1][3] += conf * (b - a)
            runs[-1][4] += b - a
        else:
            runs.append([a, b, int(s), conf * (b - a), b - a])

    def merge_equal() -> None:
        i = 0
        while i < len(runs) - 1:
            if runs[i][2] == runs[i + 1][2]:
                runs[i][1] = runs[i + 1][1]
                runs[i][3] += runs[i + 1][3]
                runs[i][4] += runs[i + 1][4]
                del runs[i + 1]
            else:
                i += 1

    while len(runs) > 1:
        lengths = [r[1] - r[0] for r in runs]
        i = int(np.argmin(lengths))
        if lengths[i] >= min_len:
            break
        if i == 0:
            j = 1
        elif i == len(runs) - 1:
            j = i - 1
        else:
            j = i - 1 if lengths[i - 1] >= lengths[i + 1] else i + 1
        lo, hi = min(i, j), max(i, j)
        keep = runs[j]
        runs[lo : hi + 1] = [[runs[lo][0], runs[hi][1], keep[2], keep[3], keep[4]]]
        merge_equal()

    out: list[ChordSegment] = []
    for start, end, s, mass, ctime in runs:
        root, quality = state_root_quality(s)
        conf = mass / ctime if ctime > 0 else 0.0
        out.append(
            ChordSegment(
                start=start,
                end=end,
                label=chord_label(root, quality),
                root=root,
                quality=quality,
                pitchClasses=triad_pcs(root, quality) if root is not None and quality is not None else [],
                confidence=round(float(np.clip(conf, 0.0, 1.0)), 3),
            )
        )
    return out


@dataclass
class ChordResult:
    chords: list[ChordSegment]
    beat_chroma: np.ndarray  # (12, n) per step, L1-normalised, silent steps zeroed
    step_durations: np.ndarray
    tuning: float
    warnings: list[str] = field(default_factory=list)


def detect_chords(
    audio: np.ndarray,
    sr: int,
    beats: Sequence[float],
    duration: float | None = None,
    *,
    use_hpss: bool = True,
) -> ChordResult:
    """Chord recognition on harmonic audio (stems without drums/vocals), synchronised to `beats`."""
    import librosa

    y = prepare(audio, sr)
    dur = float(duration) if duration is not None else y.size / ANALYSIS_SR
    warnings: list[str] = []
    grid = step_boundaries(beats, dur)
    if len(beats) < 2:
        warnings.append("No reliable beat grid; chords were analysed on a fixed 0.5 s grid.")
    if float(np.sqrt(np.mean(y**2))) < 1e-4 if y.size else True:
        seg = ChordSegment(start=0.0, end=grid[-1], label="N", root=None, quality=None, pitchClasses=[], confidence=1.0)
        warnings.append("No harmonic content was found, so no chords were detected.")
        return ChordResult([seg], np.zeros((12, 1)), np.array([grid[-1]]), 0.0, warnings)

    yh = librosa.effects.harmonic(y, margin=2.0) if use_hpss else y
    # Tuning in semitones (A440 = 0). chroma_cqt expects it in CQT bins (3 per semitone at 36 bins/octave);
    # estimating directly at 36 bins would only correct the residual within a third of a semitone.
    tuning = float(librosa.estimate_tuning(y=yh, sr=ANALYSIS_SR, bins_per_octave=12))
    chroma = librosa.feature.chroma_cqt(
        y=yh, sr=ANALYSIS_SR, hop_length=HOP, tuning=3 * tuning, bins_per_octave=36, n_octaves=7, norm=None
    )
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0]
    n_frames = chroma.shape[1]
    frame_idx = librosa.time_to_frames(np.asarray(grid), sr=ANALYSIS_SR, hop_length=HOP)
    frame_idx = np.clip(frame_idx, 0, n_frames)
    n_steps = len(grid) - 1
    step_chroma = np.zeros((12, n_steps))
    step_rms = np.zeros(n_steps)
    for k in range(n_steps):
        a = int(frame_idx[k])
        b = max(int(frame_idx[k + 1]), a + 1)
        a = min(a, n_frames - 1)
        b = min(b, n_frames)
        step_chroma[:, k] = np.median(chroma[:, a:b], axis=1)
        step_rms[k] = float(np.mean(rms[min(a, rms.size - 1) : max(b, a + 1)]))
    ref = float(np.percentile(step_rms, 95)) + 1e-12
    silent = (20 * np.log10(step_rms / ref + 1e-12) < SILENCE_DB) | (step_rms < 1e-5)

    scores = emission_scores(step_chroma, silent)
    post = posteriors(scores)
    states = viterbi_states(post)
    conf = post[states, np.arange(n_steps)]

    durations = np.diff(np.asarray(grid))
    beat_period = float(np.median(np.diff(beats))) if len(beats) >= 2 else 0.5
    chords = build_segments(grid, states.tolist(), conf.tolist(), MIN_SEGMENT_BEATS * beat_period)

    voiced = [c for c in chords if c.label != "N"]
    if voiced:
        low = sum(c.end - c.start for c in voiced if c.confidence < LOW_CONFIDENCE)
        total = sum(c.end - c.start for c in voiced)
        if low / total > 0.25:
            warnings.append(
                f"{round(100 * low / total)}% of the chord timeline has low confidence; treat those chords as guesses."
            )
    else:
        warnings.append("No chords were recognised.")
    norm_chroma = step_chroma / (step_chroma.sum(axis=0, keepdims=True) + 1e-12)
    norm_chroma[:, silent] = 0.0
    return ChordResult(chords, norm_chroma, durations, tuning, warnings)


# ---- key -------------------------------------------------------------------------------------


@dataclass
class KeyResult:
    key: KeyEstimate | None
    best_label: str
    best_correlation: float
    runner_up_label: str
    margin: float


def estimate_key(beat_chroma: np.ndarray, weights: np.ndarray | None = None) -> KeyResult:
    """Krumhansl-Schmuckler: correlate the duration-weighted chroma sum with 24 rotated profiles."""
    w = np.ones(beat_chroma.shape[1]) if weights is None else np.asarray(weights, dtype=float)
    total = beat_chroma @ w
    cands: list[tuple[float, int, str]] = []
    if float(np.sum(total)) <= 0 or float(np.std(total)) == 0:
        return KeyResult(None, "unknown", 0.0, "unknown", 0.0)
    for tonic in range(12):
        for mode, prof in (("major", _KS_MAJOR), ("minor", _KS_MINOR)):
            r = float(np.corrcoef(total, np.roll(prof, tonic))[0, 1])
            cands.append((r, tonic, mode))
    cands.sort(reverse=True)
    (r1, t1, m1), (r2, t2, m2) = cands[0], cands[1]
    label1, label2 = f"{NOTE_NAMES[t1]} {m1}", f"{NOTE_NAMES[t2]} {m2}"
    margin = r1 - r2
    key = None
    if r1 >= KEY_MIN_CORRELATION and margin >= KEY_MIN_MARGIN:
        key = KeyEstimate(tonic=t1, mode=m1, label=label1, confidence=round(float(np.clip(r1, 0, 1)), 3))  # type: ignore[arg-type]
    return KeyResult(key, label1, round(r1, 4), label2, round(margin, 4))


# ---- whole analysis --------------------------------------------------------------------------


@dataclass
class AnalysisResult:
    tempo_bpm: float | None
    beats: list[float]
    key: KeyEstimate | None
    chords: list[ChordSegment]
    warnings: list[str]
    details: dict[str, Any]


def analyse_harmony(harmonic: np.ndarray, sr: int, rhythm: RhythmResult, duration: float) -> AnalysisResult:
    """Chords and key on the harmonic stems, synchronised to an existing beat grid."""
    beats = [b for b in rhythm.beats if b < duration]
    chords = detect_chords(harmonic, sr, beats, duration)
    key = estimate_key(chords.beat_chroma, chords.step_durations)
    warnings = ["Chords are simplified to major and minor triads.", *rhythm.warnings, *chords.warnings]
    if key.key is None:
        warnings.append(
            f"Key not reported: best guess {key.best_label} was not clearly ahead of {key.runner_up_label} "
            f"(margin {key.margin:.3f})."
        )
    return AnalysisResult(
        tempo_bpm=rhythm.tempo_bpm,
        beats=beats,
        key=key.key,
        chords=chords.chords,
        warnings=warnings,
        details={
            "tuningSemitones": round(chords.tuning, 3),
            "keyBest": key.best_label,
            "keyCorrelation": key.best_correlation,
            "keyRunnerUp": key.runner_up_label,
            "keyMargin": key.margin,
        },
    )


def analyse(mix: np.ndarray, harmonic: np.ndarray, sr: int, rhythm: RhythmResult | None = None) -> AnalysisResult:
    """Whole analysis: beats on the mix, chords/key on the harmonic stems (same sample rate)."""
    duration = to_mono(mix).shape[0] / sr
    return analyse_harmony(harmonic, sr, rhythm or analyse_rhythm(mix, sr), duration)
