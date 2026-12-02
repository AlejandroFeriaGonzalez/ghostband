"""The generated demo session is the ground truth for everything else; validate it strictly."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import soundfile as sf

from app.models import SessionManifest

DEMO = Path(__file__).resolve().parents[2] / "frontend" / "public" / "demo"


@pytest.fixture(scope="module")
def manifest() -> SessionManifest:
    path = DEMO / "manifest.json"
    if not path.exists():
        pytest.fail("demo session missing: run `npm run demo:generate` at the repo root")
    return SessionManifest.model_validate(json.loads(path.read_text(encoding="utf-8")))


def test_manifest_validates_and_meets_brief(manifest: SessionManifest) -> None:
    assert manifest.source == "demo"
    assert 60 <= manifest.durationSec <= 90
    assert manifest.tempoBpm is not None and 70 <= manifest.tempoBpm <= 95
    assert manifest.key is not None and manifest.key.mode == "minor"
    assert {s.id for s in manifest.stems} == {"drums", "bass", "keys", "lead"}


def test_chords_are_triads_lasting_at_least_two_beats(manifest: SessionManifest) -> None:
    assert manifest.tempoBpm is not None
    beat = 60.0 / manifest.tempoBpm
    chords = [c for c in manifest.chords if c.label != "N"]
    assert len(chords) >= 12
    qualities = {c.quality for c in chords}
    assert qualities == {"maj", "min"}
    for c in chords:
        assert c.end - c.start >= 2 * beat - 1e-6, c


def test_chords_align_with_beat_grid(manifest: SessionManifest) -> None:
    beats = manifest.beats
    for c in manifest.chords:
        if c.label == "N":
            continue
        assert min(abs(b - c.start) for b in beats) < 1e-4


def test_stems_are_sample_aligned_flac(manifest: SessionManifest) -> None:
    lengths = set()
    for s in manifest.stems:
        info = sf.info(str(DEMO / s.url))
        assert info.format == "FLAC"
        assert info.samplerate == manifest.sampleRate
        lengths.add(info.frames)
        expected_peaks = -(-info.frames // (manifest.sampleRate // manifest.peaksPerSecond))
        assert len(s.peaks) == expected_peaks
    assert len(lengths) == 1, f"stems differ in length: {lengths}"
    (frames,) = lengths
    assert abs(frames / manifest.sampleRate - manifest.durationSec) < 1e-3


def test_payload_under_15_mb() -> None:
    total = sum(p.stat().st_size for p in DEMO.iterdir() if p.is_file())
    assert total < 15_000_000, f"demo payload {total / 1e6:.2f} MB"
