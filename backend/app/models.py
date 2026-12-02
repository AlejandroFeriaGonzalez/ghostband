"""Pydantic models. `SessionManifest` mirrors frontend/src/manifest/types.ts exactly."""

from __future__ import annotations

from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

MANIFEST_SCHEMA_VERSION = 1

StemKind = Literal["drums", "bass", "other", "vocals", "keys", "lead", "piano", "guitar"]


def triad_pcs(root: int, quality: str) -> list[int]:
    return [root % 12, (root + (3 if quality == "min" else 4)) % 12, (root + 7) % 12]


class StemInfo(BaseModel):
    id: str = Field(min_length=1)
    name: str
    kind: StemKind
    url: str = Field(min_length=1)
    peaks: list[float]


class ChordSegment(BaseModel):
    start: float = Field(ge=0)
    end: float
    label: str
    root: int | None = Field(default=None, ge=0, le=11)
    quality: Literal["maj", "min"] | None = None
    pitchClasses: list[int]
    confidence: float = Field(ge=0, le=1)

    @model_validator(mode="after")
    def _consistent(self) -> ChordSegment:
        if self.end <= self.start:
            raise ValueError("chord end must be > start")
        if self.label == "N":
            if self.root is not None or self.quality is not None or self.pitchClasses:
                raise ValueError('"N" must have no root, quality or pitch classes')
            return self
        if self.root is None or self.quality is None:
            raise ValueError(f"chord {self.label} needs root and quality")
        if sorted(self.pitchClasses) != sorted(triad_pcs(self.root, self.quality)):
            raise ValueError(f"pitchClasses do not match {self.label}")
        return self


class KeyEstimate(BaseModel):
    tonic: int = Field(ge=0, le=11)
    mode: Literal["major", "minor"]
    label: str
    confidence: float = Field(ge=0, le=1)


class SessionManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schemaVersion: Literal[1] = 1
    id: str = Field(min_length=1)
    title: str
    source: Literal["demo", "upload"]
    durationSec: float = Field(gt=0)
    sampleRate: int = Field(gt=0)
    tempoBpm: float | None
    key: KeyEstimate | None
    beats: list[float]
    chords: list[ChordSegment]
    stems: list[StemInfo] = Field(min_length=1)
    peaksPerSecond: int = Field(gt=0)
    analysisVersion: str
    separationModel: str | None
    warnings: list[str]

    @model_validator(mode="after")
    def _ordered(self) -> SessionManifest:
        for prev_beat, beat in zip(self.beats, self.beats[1:], strict=False):
            if not beat > prev_beat:
                raise ValueError("beats must be strictly increasing")
        for prev_chord, chord in zip(self.chords, self.chords[1:], strict=False):
            if chord.start < prev_chord.end - 1e-6:
                raise ValueError("chord segments overlap or are out of order")
        ids = [s.id for s in self.stems]
        if len(ids) != len(set(ids)):
            raise ValueError("duplicate stem ids")
        return self


class Stage(StrEnum):
    queued = "queued"
    separating = "separating"
    analysing_rhythm = "analysing_rhythm"
    detecting_chords = "detecting_chords"
    preparing = "preparing"
    ready = "ready"
    failed = "failed"


STAGE_ORDER = [
    Stage.queued,
    Stage.separating,
    Stage.analysing_rhythm,
    Stage.detecting_chords,
    Stage.preparing,
    Stage.ready,
]


class SongStatus(BaseModel):
    id: str
    title: str
    stage: Stage
    stagesDone: list[Stage]
    error: str | None = None
    retryable: bool = False
    # Stage that was running when the job failed (None unless stage == failed).
    failedStage: Stage | None = None
    # Separation model id used for this song, e.g. "htdemucs".
    model: str | None = None
    durationSec: float | None = None
    # Measured wall-clock seconds per finished stage (shown honestly, never estimated).
    timings: dict[str, float] = Field(default_factory=dict)
    manifest: SessionManifest | None = None


class UploadAccepted(BaseModel):
    id: str
    cached: bool


class Health(BaseModel):
    status: Literal["ok"]
    version: str
    device: str
    model: str
    maxDurationSec: float
    maxUploadMb: int
