"""Real Demucs on a slice of the demo mix. Slow (loads the model): run with `uv run pytest -m slow`."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from app.audio_io import read_audio
from app.separation import Separator

ROOT = Path(__file__).resolve().parents[2]
MIX = ROOT / "demo" / "out" / "mix.wav"
DEMO = ROOT / "frontend" / "public" / "demo"


@pytest.mark.slow
def test_htdemucs_on_demo_slice_is_aligned_and_matches_sources() -> None:
    if not MIX.exists():
        pytest.skip("demo/out/mix.wav missing: run npm run demo:generate")
    mix, sr = read_audio(MIX)
    start, stop = 10 * sr, 20 * sr
    res = Separator("htdemucs").separate_array(mix[:, start:stop], sr)
    assert res.sample_rate == sr
    assert set(res.stems) == {"drums", "bass", "other", "vocals"}
    for stem in res.stems.values():
        assert stem.shape == (2, stop - start)
    for name in ("drums", "bass"):
        truth = read_audio(DEMO / f"{name}.flac")[0][:, start:stop].mean(axis=0)
        est = res.stems[name].mean(axis=0)
        assert float(np.corrcoef(truth, est)[0, 1]) > 0.8
