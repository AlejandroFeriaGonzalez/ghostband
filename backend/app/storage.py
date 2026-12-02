"""Local filesystem storage: one folder per song under settings.songs_dir.

    <songs_dir>/<id>/status.json   SongStatus (includes the manifest once ready)
    <songs_dir>/<id>/meta.json     model, input extension, file hash (server-side bookkeeping)
    <songs_dir>/<id>/input.<ext>   the uploaded file (extension from our allow-list, never the client name)
    <songs_dir>/<id>/stems/<stem>.flac

Song ids are hex digests we compute; every id and stem name is validated against a strict pattern
before it touches a path, and resolved paths are checked to stay inside the song folder.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from app.models import SongStatus

SONG_ID_RE = re.compile(r"^[0-9a-f]{32}$")
STEM_NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")


class InvalidName(ValueError):
    """A song id or stem name that doesn't match our patterns (e.g. a path traversal attempt)."""


def song_id_for(file_sha256: str, model: str, analysis_version: str) -> str:
    """Cache key: same file + same model + same analysis version -> same song id."""
    return hashlib.sha256(f"{file_sha256}|{model}|{analysis_version}".encode()).hexdigest()[:32]


def check_song_id(song_id: str) -> str:
    if not SONG_ID_RE.fullmatch(song_id):
        raise InvalidName("invalid song id")
    return song_id


def check_stem_name(name: str) -> str:
    if not STEM_NAME_RE.fullmatch(name):
        raise InvalidName("invalid stem name")
    return name


@dataclass
class SongMeta:
    model: str
    input_ext: str
    file_sha256: str
    title: str


class Storage:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)
        self.incoming = self.root / ".incoming"
        self.incoming.mkdir(exist_ok=True)
        self._lock = threading.RLock()

    @property
    def lock(self) -> threading.RLock:
        return self._lock

    def song_dir(self, song_id: str) -> Path:
        path = (self.root / check_song_id(song_id)).resolve()
        if path.parent != self.root.resolve():
            raise InvalidName("invalid song id")
        return path

    def exists(self, song_id: str) -> bool:
        return (self.song_dir(song_id) / "status.json").is_file()

    def input_path(self, song_id: str) -> Path:
        meta = self.load_meta(song_id)
        return self.song_dir(song_id) / f"input{meta.input_ext}"

    def stems_dir(self, song_id: str) -> Path:
        return self.song_dir(song_id) / "stems"

    def stem_path(self, song_id: str, stem: str) -> Path:
        base = self.stems_dir(song_id)
        path = (base / f"{check_stem_name(stem)}.flac").resolve()
        if path.parent != base.resolve():
            raise InvalidName("invalid stem name")
        return path

    # -- status / meta --------------------------------------------------------------------

    # Reads and writes of status.json are serialised: on Windows, replacing a file that another thread
    # is reading fails or briefly makes it invisible (a test caught a spurious 404 this way).

    def load_status(self, song_id: str) -> SongStatus | None:
        path = self.song_dir(song_id) / "status.json"
        with self._lock:
            if not path.is_file():
                return None
            text = path.read_text(encoding="utf-8")
        return SongStatus.model_validate_json(text)

    def save_status(self, status: SongStatus) -> None:
        d = self.song_dir(status.id)
        text = status.model_dump_json(indent=1)
        with self._lock:
            d.mkdir(parents=True, exist_ok=True)
            _atomic_write(d / "status.json", text)

    def load_meta(self, song_id: str) -> SongMeta:
        with self._lock:
            raw = json.loads((self.song_dir(song_id) / "meta.json").read_text(encoding="utf-8"))
        return SongMeta(**raw)

    def save_meta(self, song_id: str, meta: SongMeta) -> None:
        d = self.song_dir(song_id)
        with self._lock:
            d.mkdir(parents=True, exist_ok=True)
            _atomic_write(d / "meta.json", json.dumps(asdict(meta), indent=1))

    def list_ids(self) -> list[str]:
        return sorted(p.name for p in self.root.iterdir() if p.is_dir() and SONG_ID_RE.fullmatch(p.name))

    def delete(self, song_id: str) -> bool:
        d = self.song_dir(song_id)
        if not d.exists():
            return False
        shutil.rmtree(d)
        return True

    def clear_outputs(self, song_id: str) -> None:
        """Removes stems from an earlier failed attempt before a retry."""
        shutil.rmtree(self.stems_dir(song_id), ignore_errors=True)


def _atomic_write(path: Path, text: str) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    for attempt in range(20):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:  # Windows: a scanner or indexer may hold the target open briefly
            if attempt == 19:
                raise
            time.sleep(0.05)
