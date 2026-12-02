"""Audio file I/O via soundfile (we deliberately avoid torchaudio's changing I/O layer)."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import soundfile as sf


def read_audio(path: Path, target_sr: int | None = None) -> tuple[np.ndarray, int]:
    """Returns float32 audio shaped (channels, samples) and its sample rate."""
    data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    audio = np.ascontiguousarray(data.T)
    if target_sr is not None and sr != target_sr:
        import librosa

        audio = librosa.resample(audio, orig_sr=sr, target_sr=target_sr, res_type="soxr_hq").astype(np.float32)
        sr = target_sr
    return audio, sr


def to_stereo(audio: np.ndarray) -> np.ndarray:
    if audio.shape[0] == 1:
        return np.repeat(audio, 2, axis=0)
    if audio.shape[0] > 2:
        return audio[:2]
    return audio


def write_audio(path: Path, audio: np.ndarray, sr: int, fmt: str = "FLAC") -> None:
    """Writes (channels, samples) float audio as 16-bit FLAC (lossless, sample-accurate in browsers)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(audio, -1.0, 1.0)
    sf.write(str(path), clipped.T, sr, format=fmt, subtype="PCM_16")


def peaks(audio: np.ndarray, sr: int, per_second: int) -> list[float]:
    """Max |sample| per bucket across channels, rounded for a compact manifest."""
    mono = np.max(np.abs(audio), axis=0) if audio.ndim == 2 else np.abs(audio)
    bucket = max(1, sr // per_second)
    n = int(np.ceil(mono.shape[0] / bucket))
    padded = np.zeros(n * bucket, dtype=np.float32)
    padded[: mono.shape[0]] = mono
    vals = padded.reshape(n, bucket).max(axis=1)
    return [round(float(v), 3) for v in vals]
