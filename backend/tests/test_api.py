"""API tests. The separator is replaced by a deterministic test double through create_app's
dependency injection: this exercises validation, the worker, storage, the real analysis and the
manifest without loading Demucs. The double lives only in this test file."""

from __future__ import annotations

import io
import math
import shutil
import subprocess
import threading
import time
from collections.abc import Iterator
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.models import SessionManifest, SongStatus, Stage, triad_pcs
from app.separation import SeparationResult

SR = 22050


class DoubleSeparator:
    """Test double: splits the input into fixed fractions instead of running a network."""

    def __init__(self, model_name: str, fail_times: int = 0) -> None:
        self.model_name = model_name
        self.fail_times = fail_times
        self.calls = 0

    @property
    def device(self) -> str:
        return "cpu"

    def separate_array(self, audio: np.ndarray, sr: int) -> SeparationResult:
        self.calls += 1
        if self.calls <= self.fail_times:
            raise RuntimeError("CUDA out of memory. Tried to allocate 2.00 GiB")
        x = audio if audio.shape[0] == 2 else np.repeat(audio, 2, axis=0)
        names = ["drums", "bass", "other", "vocals"]
        if self.model_name == "htdemucs_6s":
            names += ["guitar", "piano"]
        stems = {n: np.zeros_like(x) for n in names}
        stems["bass"] = 0.4 * x
        stems["other"] = 0.6 * x
        return SeparationResult(stems=stems, sample_rate=sr, model=self.model_name, device="cpu", seconds=0.0)


class UnequalStemsSeparator(DoubleSeparator):
    """Test double: returns one stem a frame shorter than the others."""

    def separate_array(self, audio: np.ndarray, sr: int) -> SeparationResult:
        res = super().separate_array(audio, sr)
        res.stems["vocals"] = res.stems["vocals"][:, :-1]
        return res


class BlockingSeparator(DoubleSeparator):
    """Test double: each separation blocks until `release` is set and records how many run at once."""

    def __init__(self, model_name: str) -> None:
        super().__init__(model_name)
        self.release = threading.Event()
        self.started = threading.Event()
        self._lock = threading.Lock()
        self.active = 0
        self.max_active = 0

    def separate_array(self, audio: np.ndarray, sr: int) -> SeparationResult:
        with self._lock:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        self.started.set()
        try:
            if not self.release.wait(timeout=30):
                raise RuntimeError("test separator was never released")
            return super().separate_array(audio, sr)
        finally:
            with self._lock:
                self.active -= 1


def song_wav(seconds_each: float = 2.0) -> bytes:
    """Am F C G triads with a click on every beat at 120 BPM."""
    prog = [(9, "min"), (5, "maj"), (0, "maj"), (7, "maj")]
    n = int(seconds_each * SR)
    t = np.arange(n) / SR
    env = np.minimum(1.0, t / 0.02) * np.exp(-t / 3.0)
    parts = []
    for root, quality in prog:
        y = np.zeros(n)
        pcs = triad_pcs(root, quality)
        for m in [36 + pcs[0], *(60 + p for p in pcs)]:
            f = 440.0 * 2 ** ((m - 69) / 12)
            y += np.sin(2 * np.pi * f * t) + 0.3 * np.sin(4 * np.pi * f * t)
        parts.append(0.06 * y * env)
    y = np.concatenate(parts)
    click = 0.5 * np.exp(-np.arange(300) / 40.0) * np.sin(2 * np.pi * 2000 * np.arange(300) / SR)
    for k in range(int(len(y) / SR / 0.5)):
        i = int(k * 0.5 * SR)
        y[i : i + 300] += click[: len(y) - i]
    buf = io.BytesIO()
    sf.write(buf, np.stack([y, y], axis=1).astype(np.float32), SR, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def silent_wav(seconds: float) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, np.zeros(int(seconds * SR), dtype=np.float32), SR, format="WAV", subtype="PCM_16")
    return buf.getvalue()


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(data_dir=tmp_path, max_upload_mb=2, max_duration_sec=20.0, cors_origins=("http://localhost:5173",))


@pytest.fixture
def separators() -> dict[str, DoubleSeparator]:
    return {}


@pytest.fixture
def client(settings: Settings, separators: dict[str, DoubleSeparator]) -> Iterator[TestClient]:
    def factory(model: str) -> DoubleSeparator:
        separators[model] = separators.get(model) or DoubleSeparator(model)
        return separators[model]

    with TestClient(create_app(settings, factory)) as c:
        yield c


def upload(client: TestClient, data: bytes, name: str = "My Song.wav", **form: str):  # type: ignore[no-untyped-def]
    return client.post("/api/songs", files={"file": (name, data, "application/octet-stream")}, data=form)


def wait_done(client: TestClient, song_id: str, timeout: float = 60.0) -> SongStatus:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        r = client.get(f"/api/songs/{song_id}")
        assert r.status_code == 200, r.text
        status = SongStatus.model_validate(r.json())
        if status.stage in (Stage.ready, Stage.failed):
            return status
        time.sleep(0.1)
    raise AssertionError("job did not finish in time")


# ---- health -----------------------------------------------------------------------------------


def test_health(client: TestClient) -> None:
    r = client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body == {
        "status": "ok",
        "version": body["version"],
        "device": "cpu",
        "model": "htdemucs",
        "maxDurationSec": 20.0,
        "maxUploadMb": 2,
    }


def test_cors_allows_configured_origin(client: TestClient) -> None:
    r = client.get("/api/health", headers={"Origin": "http://localhost:5173"})
    assert r.headers.get("access-control-allow-origin") == "http://localhost:5173"
    r = client.get("/api/health", headers={"Origin": "http://evil.example"})
    assert "access-control-allow-origin" not in r.headers


# ---- upload validation ------------------------------------------------------------------------


def test_rejects_bad_extension(client: TestClient) -> None:
    r = upload(client, song_wav(), name="notes.txt")
    assert r.status_code == 415
    assert ".txt" in r.json()["detail"]
    r = upload(client, song_wav(), name="noextension")
    assert r.status_code == 415


def test_rejects_too_big(client: TestClient) -> None:
    # Over the limit by less than the middleware slack: caught while streaming to disk.
    r = upload(client, b"\0" * (2 * 1024 * 1024 + 10), name="big.wav")
    assert r.status_code == 413
    assert "2 MB" in r.json()["detail"]
    # Far over the limit: refused from Content-Length before the body is read.
    r = upload(client, b"\0" * (4 * 1024 * 1024), name="huge.wav")
    assert r.status_code == 413


def test_rejects_too_long(client: TestClient) -> None:
    r = upload(client, silent_wav(25.0), name="long.wav")
    assert r.status_code == 422
    assert "limit" in r.json()["detail"]


def test_rejects_not_audio(client: TestClient) -> None:
    rng = np.random.default_rng(0)
    r = upload(client, rng.bytes(50_000), name="fake.mp3")
    assert r.status_code == 415
    assert "decoded" in r.json()["detail"]
    r = upload(client, b"<html>definitely not a wav</html>", name="page.wav")
    assert r.status_code == 415


def test_rejects_empty_and_unknown_model(client: TestClient) -> None:
    assert upload(client, b"", name="empty.wav").status_code == 400
    r = upload(client, song_wav(), model="htdemucs_ft")
    assert r.status_code == 422
    assert "htdemucs_6s" in r.json()["detail"]


def test_rejected_uploads_leave_nothing_behind(client: TestClient, settings: Settings) -> None:
    upload(client, b"junk" * 100, name="x.wav")
    upload(client, silent_wav(25.0), name="long.wav")
    leftovers = [p for p in settings.songs_dir.rglob("*") if p.is_file()]
    assert leftovers == []


# ---- happy path -------------------------------------------------------------------------------


def test_upload_to_ready_manifest(client: TestClient, settings: Settings) -> None:
    data = song_wav()
    r = upload(client, data, name="../../etc/My Song.wav")
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["cached"] is False
    song_id = body["id"]
    assert len(song_id) == 32 and all(c in "0123456789abcdef" for c in song_id)

    status = wait_done(client, song_id)
    assert status.stage == Stage.ready, status.error
    assert status.stagesDone == [
        Stage.queued,
        Stage.separating,
        Stage.analysing_rhythm,
        Stage.detecting_chords,
        Stage.preparing,
    ]
    assert set(status.timings) == {"separating", "analysing_rhythm", "detecting_chords", "preparing"}
    assert status.title == "My Song"  # display text only; the client path is not used on disk
    assert status.model == "htdemucs"

    m = status.manifest
    assert m is not None
    SessionManifest.model_validate(m.model_dump())
    assert m.source == "upload" and m.id == song_id and m.title == "My Song"
    assert m.sampleRate == SR and m.durationSec == pytest.approx(8.0, abs=1e-3)
    assert m.peaksPerSecond == 50
    assert m.analysisVersion and m.separationModel and "htdemucs" in m.separationModel
    assert [s.id for s in m.stems] == ["drums", "bass", "other", "vocals"]
    names = {s.id: s.name for s in m.stems}
    assert names["other"] == "Other (keys, guitars, synths)" and names["vocals"] == "Vocals"
    for s in m.stems:
        assert s.url == f"/api/songs/{song_id}/stems/{s.id}"
        assert len(s.peaks) == math.ceil(8.0 * SR / (SR // 50))
    assert m.tempoBpm == pytest.approx(120.0, rel=0.03)
    assert [c.label for c in m.chords] == ["Am", "F", "C", "G"]
    assert m.chords[-1].end == pytest.approx(m.durationSec, abs=1e-3)
    assert any("triads" in w for w in m.warnings)

    # nothing outside the song folder, and no client-supplied name on disk
    files = sorted(p.relative_to(settings.songs_dir).as_posix() for p in settings.songs_dir.rglob("*") if p.is_file())
    assert files == [
        f"{song_id}/input.wav",
        f"{song_id}/meta.json",
        f"{song_id}/status.json",
        *(f"{song_id}/stems/{n}.flac" for n in ("bass", "drums", "other", "vocals")),
    ]

    # same file + model + analysis version -> cached
    r = upload(client, data, name="renamed.wav")
    assert r.status_code == 200 and r.json() == {"id": song_id, "cached": True}
    # a different model is a different cache entry
    r = upload(client, data, name="renamed.wav", model="htdemucs_6s")
    assert r.status_code == 202 and r.json()["id"] != song_id
    six = wait_done(client, r.json()["id"])
    assert six.stage == Stage.ready and six.manifest is not None
    assert {s.id for s in six.manifest.stems} == {"drums", "bass", "other", "vocals", "guitar", "piano"}
    assert any("experimental" in w for w in six.manifest.warnings)


def test_stem_download_and_validation(client: TestClient) -> None:
    song_id = upload(client, song_wav()).json()["id"]
    assert wait_done(client, song_id).stage == Stage.ready
    r = client.get(f"/api/songs/{song_id}/stems/other")
    assert r.status_code == 200
    assert r.headers["content-type"] == "audio/flac"
    audio, sr = sf.read(io.BytesIO(r.content))
    assert sr == SR and audio.shape == (8 * SR, 2)

    assert client.get(f"/api/songs/{song_id}/stems/piano").status_code == 404  # not in this manifest
    assert client.get(f"/api/songs/{song_id}/stems/status").status_code == 404
    for bad in ("..%2Fstatus.json", "..%2F..%2Fmeta", "%2e%2e%2fstatus.json"):
        r = client.get(f"/api/songs/{song_id}/stems/{bad}")
        assert r.status_code in (400, 404), (bad, r.status_code)
        assert b"stage" not in r.content


def test_path_traversal_on_song_id_is_rejected(client: TestClient) -> None:
    for bad in ("..%2F..%2Fpyproject.toml", "%2e%2e", "ABCDEF0123456789ABCDEF0123456789", "0" * 31, "0" * 33):
        r = client.get(f"/api/songs/{bad}")
        assert r.status_code in (400, 404), (bad, r.status_code)
        r = client.delete(f"/api/songs/{bad}")
        assert r.status_code in (400, 404, 405), (bad, r.status_code)
    assert client.get("/api/songs/" + "0" * 32).status_code == 404


def test_delete(client: TestClient, settings: Settings) -> None:
    song_id = upload(client, song_wav()).json()["id"]
    assert wait_done(client, song_id).stage == Stage.ready
    assert client.delete(f"/api/songs/{song_id}").status_code == 204
    assert client.get(f"/api/songs/{song_id}").status_code == 404
    assert client.get(f"/api/songs/{song_id}/stems/bass").status_code == 404
    assert client.delete(f"/api/songs/{song_id}").status_code == 404
    assert not (settings.songs_dir / song_id).exists()


def test_failure_is_specific_and_retryable(settings: Settings) -> None:
    double = DoubleSeparator("htdemucs", fail_times=1)
    with TestClient(create_app(settings, lambda model: double)) as client:
        song_id = upload(client, song_wav()).json()["id"]
        status = wait_done(client, song_id)
        assert status.stage == Stage.failed
        assert status.failedStage == Stage.separating
        assert status.retryable is True
        assert status.error is not None and "memory" in status.error and "separating instruments" in status.error
        assert status.manifest is None
        assert client.post(f"/api/songs/{song_id}/retry").status_code == 202
        assert wait_done(client, song_id).stage == Stage.ready
        assert client.post(f"/api/songs/{song_id}/retry").status_code == 409


def test_unequal_stem_lengths_fail_the_song_as_not_retryable(settings: Settings) -> None:
    with TestClient(create_app(settings, UnequalStemsSeparator)) as client:
        song_id = upload(client, song_wav()).json()["id"]
        status = wait_done(client, song_id)
        assert status.stage == Stage.failed
        assert status.failedStage == Stage.separating
        assert status.retryable is False
        assert status.error is not None and "different lengths" in status.error
        assert status.manifest is None
        assert not list((settings.songs_dir / song_id).glob("stems/*.flac"))
        r = client.post(f"/api/songs/{song_id}/retry")
        assert r.status_code == 409 and "retrying" in r.json()["detail"]
        assert client.get(f"/api/songs/{song_id}/stems/drums").status_code == 409


def wait_stage(client: TestClient, song_id: str, stage: Stage, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if SongStatus.model_validate(client.get(f"/api/songs/{song_id}").json()).stage == stage:
            return
        time.sleep(0.02)
    raise AssertionError(f"song {song_id} never reached {stage}")


def test_only_one_song_is_processed_at_a_time(settings: Settings) -> None:
    sep = BlockingSeparator("htdemucs")
    with TestClient(create_app(settings, lambda model: sep)) as client:
        try:
            first = upload(client, song_wav(2.0)).json()["id"]
            second = upload(client, song_wav(2.5)).json()["id"]
            assert first != second
            assert sep.started.wait(10)
            wait_stage(client, first, Stage.separating)
            time.sleep(0.5)  # time for a second worker, if there were one, to pick up the next song
            second_status = SongStatus.model_validate(client.get(f"/api/songs/{second}").json())
            assert second_status.stage == Stage.queued
            assert sep.active == 1
        finally:
            sep.release.set()
        assert wait_done(client, first).stage == Stage.ready
        assert wait_done(client, second).stage == Stage.ready
    assert sep.max_active == 1
    assert sep.calls == 2


def test_409_for_delete_while_processing_and_for_stems_not_ready(settings: Settings) -> None:
    sep = BlockingSeparator("htdemucs")
    with TestClient(create_app(settings, lambda model: sep)) as client:
        try:
            busy = upload(client, song_wav(2.0)).json()["id"]
            queued = upload(client, song_wav(2.5)).json()["id"]
            assert sep.started.wait(10)
            wait_stage(client, busy, Stage.separating)

            r = client.delete(f"/api/songs/{busy}")
            assert r.status_code == 409 and "being processed" in r.json()["detail"]
            assert (settings.songs_dir / busy).is_dir()
            for song_id in (busy, queued):
                r = client.get(f"/api/songs/{song_id}/stems/drums")
                assert r.status_code == 409 and "isn't ready" in r.json()["detail"]
        finally:
            sep.release.set()
        assert wait_done(client, busy).stage == Stage.ready
        assert client.get(f"/api/songs/{busy}/stems/drums").status_code == 200
        assert client.delete(f"/api/songs/{busy}").status_code == 204


def test_finished_songs_survive_a_restart(settings: Settings) -> None:
    def factory(model: str) -> DoubleSeparator:
        return DoubleSeparator(model)

    with TestClient(create_app(settings, factory)) as client:
        song_id = upload(client, song_wav()).json()["id"]
        assert wait_done(client, song_id).stage == Stage.ready
    with TestClient(create_app(settings, factory)) as client:
        status = SongStatus.model_validate(client.get(f"/api/songs/{song_id}").json())
        assert status.stage == Stage.ready and status.manifest is not None
        assert client.get(f"/api/songs/{song_id}/stems/drums").status_code == 200


def test_interrupted_job_is_failed_and_retryable_after_restart(settings: Settings) -> None:
    def factory(model: str) -> DoubleSeparator:
        return DoubleSeparator(model)

    with TestClient(create_app(settings, factory)) as client:
        song_id = upload(client, song_wav()).json()["id"]
        wait_done(client, song_id)
    # Simulate a crash mid-separation by rewinding the stored status.
    path = settings.songs_dir / song_id / "status.json"
    status = SongStatus.model_validate_json(path.read_text(encoding="utf-8"))
    status.stage, status.stagesDone, status.manifest = Stage.separating, [Stage.queued], None
    path.write_text(status.model_dump_json(), encoding="utf-8")
    with TestClient(create_app(settings, factory)) as client:
        after = SongStatus.model_validate(client.get(f"/api/songs/{song_id}").json())
        assert after.stage == Stage.failed and after.retryable and "restarted" in (after.error or "")


def test_mp3_upload_is_accepted(client: TestClient) -> None:
    buf = io.BytesIO()
    y = sf.read(io.BytesIO(song_wav()), dtype="float32")[0]
    sf.write(buf, y, SR, format="MP3")
    r = upload(client, buf.getvalue(), name="song.mp3")
    assert r.status_code == 202, r.text
    assert wait_done(client, r.json()["id"]).stage == Stage.ready


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="FFmpeg not on PATH")
def test_m4a_upload_is_converted(client: TestClient, tmp_path: Path) -> None:
    src = tmp_path / "in.wav"
    src.write_bytes(song_wav())
    dst = tmp_path / "out.m4a"
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(src), "-c:a", "aac", str(dst)], check=True)
    r = upload(client, dst.read_bytes(), name="song.m4a")
    assert r.status_code == 202, r.text
    assert wait_done(client, r.json()["id"]).stage == Stage.ready
