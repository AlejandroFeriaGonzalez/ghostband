"""The single in-process worker (concurrency 1) and the upload -> stems -> analysis -> manifest pipeline."""

from __future__ import annotations

import logging
import queue
import threading
import time
import traceback
from collections.abc import Callable
from typing import Protocol

import numpy as np

from app import ANALYSIS_VERSION
from app.analysis import analyse_harmony, analyse_rhythm
from app.audio_io import peaks, read_audio, write_audio
from app.models import SessionManifest, SongStatus, Stage, StemInfo, StemKind
from app.separation import MODEL_LABELS, SeparationResult
from app.storage import Storage

log = logging.getLogger("ghostband.worker")

PEAKS_PER_SECOND = 50

# Stems are labelled truthfully: with four stems, keys and guitars end up in "other".
STEM_LABELS: dict[str, dict[str, str]] = {
    "htdemucs": {
        "drums": "Drums",
        "bass": "Bass",
        "other": "Other (keys, guitars, synths)",
        "vocals": "Vocals",
    },
    "htdemucs_6s": {
        "drums": "Drums",
        "bass": "Bass",
        "other": "Other (synths, everything else)",
        "vocals": "Vocals",
        "guitar": "Guitar (experimental)",
        "piano": "Piano (experimental)",
    },
}
STEM_KINDS: dict[str, StemKind] = {
    "drums": "drums",
    "bass": "bass",
    "other": "other",
    "vocals": "vocals",
    "guitar": "guitar",
    "piano": "piano",
}
NON_HARMONIC_STEMS = {"drums", "vocals"}

STAGE_TEXT = {
    Stage.queued: "waiting in the queue",
    Stage.separating: "separating instruments",
    Stage.analysing_rhythm: "analysing rhythm",
    Stage.detecting_chords: "detecting chords",
    Stage.preparing: "preparing your band",
}


class SeparatorLike(Protocol):
    model_name: str

    @property
    def device(self) -> str: ...

    def separate_array(self, audio: np.ndarray, sr: int) -> SeparationResult: ...


SeparatorFactory = Callable[[str], SeparatorLike]


class JobCancelled(Exception):
    """The song was deleted while it was waiting."""


class PipelineError(Exception):
    def __init__(self, message: str, retryable: bool) -> None:
        super().__init__(message)
        self.message = message
        self.retryable = retryable


def describe_error(exc: BaseException, stage: Stage) -> PipelineError:
    """Specific, human-readable error text for the processing screen."""
    if isinstance(exc, PipelineError):
        return exc
    name = type(exc).__name__
    what = STAGE_TEXT.get(stage, str(stage))
    if name == "OutOfMemoryError" or "out of memory" in str(exc).lower():
        return PipelineError(
            f"Ran out of {'GPU ' if name == 'OutOfMemoryError' else ''}memory while {what}. "
            "Close other programs using the GPU and retry, or upload a shorter song.",
            retryable=True,
        )
    if isinstance(exc, MemoryError):
        return PipelineError(f"Ran out of memory while {what}. Retry with a shorter song.", retryable=True)
    return PipelineError(f"Something went wrong while {what} ({name}: {exc}). You can retry.", retryable=True)


class Worker:
    def __init__(self, storage: Storage, separator_factory: SeparatorFactory) -> None:
        self.storage = storage
        self._factory = separator_factory
        self._separators: dict[str, SeparatorLike] = {}
        self._queue: queue.Queue[str | None] = queue.Queue()
        self._thread: threading.Thread | None = None
        self._current: str | None = None
        self._state_lock = threading.Lock()

    # -- lifecycle ------------------------------------------------------------------------

    def start(self) -> None:
        self.recover()
        self._thread = threading.Thread(target=self._loop, name="ghostband-worker", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        if self._thread is not None:
            self._queue.put(None)
            self._thread.join(timeout)
            self._thread = None

    def recover(self) -> None:
        """After a restart: re-queue songs that never started; fail the ones that were interrupted."""
        for song_id in self.storage.list_ids():
            status = self.storage.load_status(song_id)
            if status is None or status.stage in (Stage.ready, Stage.failed):
                continue
            if status.stage == Stage.queued:
                self._queue.put(song_id)
            else:
                status.failedStage = status.stage
                status.stage = Stage.failed
                status.error = "Processing was interrupted because the server restarted. Retry to process it again."
                status.retryable = True
                self.storage.save_status(status)

    def separator(self, model: str) -> SeparatorLike:
        if model not in self._separators:
            self._separators[model] = self._factory(model)
        return self._separators[model]

    def enqueue(self, song_id: str) -> None:
        self._queue.put(song_id)

    def is_processing(self, song_id: str) -> bool:
        with self._state_lock:
            return self._current == song_id

    def _loop(self) -> None:
        while True:
            song_id = self._queue.get()
            if song_id is None:
                return
            # Taken under the storage lock so DELETE either sees this job as running or wins the race
            # and removes the folder before we load it (then process() raises JobCancelled).
            with self.storage.lock, self._state_lock:
                self._current = song_id
            try:
                self.process(song_id)
            except JobCancelled:
                log.info("song %s was deleted before processing", song_id)
            except Exception:  # never let the worker thread die
                log.exception("worker crashed on %s", song_id)
            finally:
                with self._state_lock:
                    self._current = None

    # -- pipeline -------------------------------------------------------------------------

    def process(self, song_id: str) -> None:
        status = self.storage.load_status(song_id)
        if status is None:
            raise JobCancelled(song_id)
        if status.stage != Stage.queued:
            return
        meta = self.storage.load_meta(song_id)
        stage = Stage.queued

        def advance(next_stage: Stage) -> None:
            nonlocal stage
            if stage not in status.stagesDone:
                status.stagesDone.append(stage)
            stage = next_stage
            status.stage = next_stage
            self.storage.save_status(status)

        try:
            advance(Stage.separating)
            t0 = time.perf_counter()
            audio, in_sr = read_audio(self.storage.input_path(song_id))
            sep = self.separator(meta.model).separate_array(audio, in_sr)
            sr = sep.sample_rate
            stems = sep.stems
            frames = {s.shape[-1] for s in stems.values()}
            if len(frames) != 1:
                raise PipelineError("Separation returned stems of different lengths; this is a bug.", False)
            n_frames = frames.pop()
            duration = n_frames / sr
            status.timings["separating"] = round(time.perf_counter() - t0, 2)

            advance(Stage.analysing_rhythm)
            t0 = time.perf_counter()
            rhythm = analyse_rhythm(audio, in_sr)
            status.timings["analysing_rhythm"] = round(time.perf_counter() - t0, 2)

            advance(Stage.detecting_chords)
            t0 = time.perf_counter()
            harmonic_names = [n for n in stems if n not in NON_HARMONIC_STEMS]
            harmonic = np.sum([stems[n] for n in harmonic_names], axis=0)
            result = analyse_harmony(harmonic, sr, rhythm, duration)
            status.timings["detecting_chords"] = round(time.perf_counter() - t0, 2)

            advance(Stage.preparing)
            t0 = time.perf_counter()
            labels = STEM_LABELS.get(meta.model, {})
            stem_infos: list[StemInfo] = []
            for name, data in stems.items():
                write_audio(self.storage.stem_path(song_id, name), data, sr)
                stem_infos.append(
                    StemInfo(
                        id=name,
                        name=labels.get(name, name.capitalize()),
                        kind=STEM_KINDS.get(name, "other"),
                        url=f"/api/songs/{song_id}/stems/{name}",
                        peaks=peaks(data, sr, PEAKS_PER_SECOND),
                    )
                )
            warnings = list(result.warnings)
            if meta.model == "htdemucs_6s":
                warnings.append("Six-stem separation is experimental; its piano stem is known to be weak.")
            manifest = SessionManifest(
                id=song_id,
                title=status.title,
                source="upload",
                durationSec=round(duration, 3),
                sampleRate=sr,
                tempoBpm=result.tempo_bpm,
                key=result.key,
                beats=result.beats,
                chords=result.chords,
                stems=stem_infos,
                peaksPerSecond=PEAKS_PER_SECOND,
                analysisVersion=ANALYSIS_VERSION,
                separationModel=MODEL_LABELS.get(meta.model, meta.model),
                warnings=warnings,
            )
            status.durationSec = manifest.durationSec
            status.timings["preparing"] = round(time.perf_counter() - t0, 2)
            status.manifest = manifest
            status.error = None
            status.retryable = False
            advance(Stage.ready)
            log.info("song %s ready: %s", song_id, status.timings)
        except Exception as exc:
            if not self.storage.song_dir(song_id).exists():
                raise JobCancelled(song_id) from exc
            err = describe_error(exc, stage)
            log.error("song %s failed while %s: %s\n%s", song_id, stage, err.message, traceback.format_exc())
            status.failedStage = stage
            status.stage = Stage.failed
            status.error = err.message
            status.retryable = err.retryable
            status.manifest = None
            self.storage.save_status(status)


def new_status(song_id: str, title: str, model: str, duration: float | None) -> SongStatus:
    return SongStatus(id=song_id, title=title, stage=Stage.queued, stagesDone=[], model=model, durationSec=duration)
