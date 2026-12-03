"""Chord accuracy of the real pipeline on the demo mix (analysis-pipeline requirement 6.7).

Uploads demo/out/mix.wav through the API with the real Demucs separator (no test double), waits for
the worker to finish, and scores the manifest's chords against the demo's ground-truth chords with
the same time-weighted metric as scripts/measure_pipeline.py. Slow: run with `uv run pytest -m slow`.
"""

from __future__ import annotations

import importlib.util
import json
import time
from pathlib import Path
from types import ModuleType

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.models import SessionManifest, SongStatus, Stage

ROOT = Path(__file__).resolve().parents[2]
MIX = ROOT / "demo" / "out" / "mix.wav"
DEMO_MANIFEST = ROOT / "frontend" / "public" / "demo" / "manifest.json"
MIN_ACCURACY = 0.85


def measure_module() -> ModuleType:
    spec = importlib.util.spec_from_file_location("measure_pipeline", ROOT / "scripts" / "measure_pipeline.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.slow
def test_chord_accuracy_on_demo_mix_is_at_least_85_percent(tmp_path: Path) -> None:
    if not MIX.exists():
        pytest.skip("demo/out/mix.wav missing: run npm run demo:generate")
    truth = SessionManifest.model_validate(json.loads(DEMO_MANIFEST.read_text(encoding="utf-8")))
    settings = Settings(data_dir=tmp_path, max_upload_mb=60, max_duration_sec=420.0)

    with TestClient(create_app(settings)) as client:  # default factory: the real Demucs separator
        r = client.post("/api/songs", files={"file": ("mix.wav", MIX.read_bytes(), "audio/wav")})
        assert r.status_code == 202, r.text
        song_id = r.json()["id"]
        deadline = time.monotonic() + 600
        while True:
            status = SongStatus.model_validate(client.get(f"/api/songs/{song_id}").json())
            if status.stage in (Stage.ready, Stage.failed) or time.monotonic() > deadline:
                break
            time.sleep(0.5)

    assert status.stage == Stage.ready, status.error
    assert status.manifest is not None
    scores = measure_module().chord_accuracy(truth.chords, status.manifest.chords, truth.durationSec)
    print(f"chord accuracy on the demo mix: {scores}")
    assert scores["scoredSeconds"] > 60
    assert scores["majMinAccuracy"] >= MIN_ACCURACY
