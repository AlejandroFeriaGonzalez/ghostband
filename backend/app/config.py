"""Runtime settings, read from environment variables (see ../.env.example)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    return int(raw) if raw else default


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    return float(raw) if raw else default


@dataclass(frozen=True)
class Settings:
    data_dir: Path = field(default_factory=lambda: Path(os.environ.get("GHOSTBAND_DATA_DIR", BACKEND_DIR / "data")))
    max_upload_mb: int = field(default_factory=lambda: _env_int("GHOSTBAND_MAX_UPLOAD_MB", 60))
    # Default kept at 420 s from measured separation speed (docs/measurements/pipeline.md): htdemucs ran at
    # ~30x realtime on the dev GPU (420 s -> ~14 s) and ~1.9x realtime on the dev CPU (420 s -> ~3.7 min).
    # Small CPU container hosts should lower it with GHOSTBAND_MAX_DURATION_SEC.
    max_duration_sec: float = field(default_factory=lambda: _env_float("GHOSTBAND_MAX_DURATION_SEC", 420.0))
    model_name: str = field(default_factory=lambda: os.environ.get("GHOSTBAND_MODEL", "htdemucs"))
    device: str = field(default_factory=lambda: os.environ.get("GHOSTBAND_DEVICE", "auto"))
    cors_origins: tuple[str, ...] = field(
        default_factory=lambda: tuple(
            o.strip()
            for o in os.environ.get(
                "GHOSTBAND_CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173"
            ).split(",")
            if o.strip()
        )
    )

    @property
    def songs_dir(self) -> Path:
        return self.data_dir / "songs"

    @property
    def models_dir(self) -> Path:
        return self.data_dir / "models"


def get_settings() -> Settings:
    return Settings()


def configure_model_cache(settings: Settings) -> None:
    """Keep downloaded model weights inside the repo's (gitignored) data folder."""
    settings.models_dir.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("TORCH_HOME", str(settings.models_dir))
