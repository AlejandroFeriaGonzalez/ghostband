"""FastAPI app.  Run:  uv run uvicorn app.main:app --port 8000

Endpoints
  GET    /api/health
  POST   /api/songs                      multipart: file (required), model (optional: htdemucs | htdemucs_6s)
  GET    /api/songs/{id}                 SongStatus (+ SessionManifest when ready)
  GET    /api/songs/{id}/stems/{name}    FLAC
  POST   /api/songs/{id}/retry           re-queue a failed, retryable job
  DELETE /api/songs/{id}
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
import subprocess
import tempfile
import unicodedata
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path

import soundfile as sf
from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from app import ANALYSIS_VERSION, __version__
from app.config import Settings, get_settings
from app.models import Health, SongStatus, Stage, UploadAccepted
from app.separation import MODEL_LABELS, Separator
from app.storage import InvalidName, SongMeta, Storage, song_id_for
from app.worker import SeparatorFactory, SeparatorLike, Worker, new_status

log = logging.getLogger("ghostband.api")

# Formats libsndfile decodes directly; .m4a (AAC) is converted to WAV with FFmpeg if it is on PATH.
SOUNDFILE_EXTENSIONS = {".mp3", ".wav", ".flac", ".ogg"}
FFMPEG_EXTENSIONS = {".m4a"}
ALLOWED_EXTENSIONS = SOUNDFILE_EXTENSIONS | FFMPEG_EXTENSIONS
CHUNK = 1 << 20


def _title_from_filename(name: str | None) -> str:
    """Display text only: never used in a path."""
    stem = Path(name or "").stem if name else ""
    clean = "".join(ch for ch in unicodedata.normalize("NFC", stem) if unicodedata.category(ch)[0] != "C")
    clean = re.sub(r"\s+", " ", clean.replace("_", " ")).strip()
    return clean[:120] or "Untitled song"


def _http(status: int, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail=message)


def _decode_check(path: Path, max_duration: float) -> float:
    """Content check: libsndfile must parse the header and decode the first second. Returns duration."""
    try:
        info = sf.info(str(path))
        if info.frames <= 0 or info.samplerate <= 0:
            raise ValueError("no audio frames")
        with sf.SoundFile(str(path)) as f:
            f.read(frames=min(info.frames, info.samplerate), dtype="float32")
    except Exception as exc:
        raise _http(415, "This file couldn't be decoded as audio. Upload an MP3, WAV, FLAC, OGG or M4A file.") from exc
    duration = info.frames / info.samplerate
    if duration < 1.0:
        raise _http(422, f"The recording is only {duration:.2f} s long; upload at least a few seconds of music.")
    if duration > max_duration:
        raise _http(
            422,
            f"The song is {duration / 60:.1f} minutes long; the limit is {max_duration / 60:.1f} minutes. "
            "Trim it and upload again.",
        )
    return duration


def _convert_with_ffmpeg(src: Path, dst: Path) -> None:
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise _http(415, "M4A uploads need FFmpeg on the server, which isn't installed. Upload an MP3 or WAV instead.")
    try:
        subprocess.run(
            [
                ffmpeg,
                "-nostdin",
                "-v",
                "error",
                "-y",
                "-i",
                str(src),
                "-vn",
                "-acodec",
                "pcm_s16le",
                "-f",
                "wav",
                str(dst),
            ],
            check=True,
            capture_output=True,
            timeout=180,
        )
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        raise _http(415, "This file couldn't be decoded as audio. Upload an MP3, WAV, FLAC, OGG or M4A file.") from exc


def default_separator_factory(settings: Settings) -> SeparatorFactory:
    def make(model: str) -> SeparatorLike:
        return Separator(model, settings.device)

    return make


def create_app(settings: Settings | None = None, separator_factory: SeparatorFactory | None = None) -> FastAPI:
    settings = settings or get_settings()
    storage = Storage(settings.songs_dir)
    worker = Worker(storage, separator_factory or default_separator_factory(settings))
    max_bytes = settings.max_upload_mb * 1024 * 1024

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        # Resolve the device once at startup (imports torch) so /api/health stays fast.
        app.state.device = worker.separator(settings.model_name).device
        worker.start()
        try:
            yield
        finally:
            worker.stop()

    app = FastAPI(title="GhostBand API", version=__version__, lifespan=lifespan)
    app.state.settings = settings
    app.state.storage = storage
    app.state.worker = worker
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_origins),
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def reject_oversized(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        # Refuse obviously oversized uploads before the body is spooled to disk.
        length = request.headers.get("content-length")
        if request.method == "POST" and length and length.isdigit() and int(length) > max_bytes + CHUNK:
            return JSONResponse(status_code=413, content={"detail": _too_big_message(settings)})
        return await call_next(request)

    def load(song_id: str) -> SongStatus:
        try:
            status = storage.load_status(song_id)
        except InvalidName as exc:
            raise _http(400, "Invalid song id.") from exc
        if status is None:
            raise _http(404, "No song with this id. It may have been deleted.")
        return status

    @app.get("/api/health", response_model=Health)
    def health() -> Health:
        return Health(
            status="ok",
            version=__version__,
            device=app.state.device,
            model=settings.model_name,
            maxDurationSec=settings.max_duration_sec,
            maxUploadMb=settings.max_upload_mb,
        )

    @app.post("/api/songs", response_model=UploadAccepted, status_code=202)
    def upload(response: Response, file: UploadFile = File(...), model: str = Form("htdemucs")) -> UploadAccepted:  # noqa: B008
        if model not in MODEL_LABELS:
            raise _http(422, f"Unknown separation model {model!r}. Choose one of: {', '.join(MODEL_LABELS)}.")
        ext = Path(file.filename or "").suffix.lower()
        if ext not in ALLOWED_EXTENSIONS:
            shown = ext or "(none)"
            raise _http(415, f"Unsupported file type {shown}. Upload an MP3, WAV, FLAC, OGG or M4A file.")

        tmp_dir = Path(tempfile.mkdtemp(prefix="up-", dir=storage.incoming))
        try:
            raw = tmp_dir / f"upload{ext}"
            digest = hashlib.sha256()
            size = 0
            with raw.open("wb") as out:
                while chunk := file.file.read(CHUNK):
                    size += len(chunk)
                    if size > max_bytes:
                        raise _http(413, _too_big_message(settings))
                    digest.update(chunk)
                    out.write(chunk)
            if size == 0:
                raise _http(400, "The uploaded file is empty.")
            decoded, stored_ext = raw, ext
            if ext in FFMPEG_EXTENSIONS:
                decoded, stored_ext = tmp_dir / "decoded.wav", ".wav"
                _convert_with_ffmpeg(raw, decoded)
            duration = _decode_check(decoded, settings.max_duration_sec)

            file_sha = digest.hexdigest()
            song_id = song_id_for(file_sha, model, ANALYSIS_VERSION)
            with storage.lock:
                existing = storage.load_status(song_id)
                if existing is not None and existing.stage == Stage.ready:
                    response.status_code = 200
                    return UploadAccepted(id=song_id, cached=True)
                if existing is not None and existing.stage != Stage.failed:
                    return UploadAccepted(id=song_id, cached=False)  # already queued or processing
                song_dir = storage.song_dir(song_id)
                song_dir.mkdir(parents=True, exist_ok=True)
                storage.clear_outputs(song_id)
                for old in song_dir.glob("input.*"):
                    old.unlink()
                os.replace(decoded, song_dir / f"input{stored_ext}")
                title = _title_from_filename(file.filename)
                storage.save_meta(
                    song_id, SongMeta(model=model, input_ext=stored_ext, file_sha256=file_sha, title=title)
                )
                storage.save_status(new_status(song_id, title, model, round(duration, 3)))
            worker.enqueue(song_id)
            log.info("queued %s (%s, %.1f s, %s)", song_id, model, duration, ext)
            return UploadAccepted(id=song_id, cached=False)
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    @app.get("/api/songs/{song_id}", response_model=SongStatus)
    def get_song(song_id: str) -> SongStatus:
        return load(song_id)

    @app.get("/api/songs/{song_id}/stems/{name}")
    def get_stem(song_id: str, name: str) -> FileResponse:
        status = load(song_id)
        if status.stage != Stage.ready or status.manifest is None:
            raise _http(409, "This song isn't ready yet.")
        if name not in {s.id for s in status.manifest.stems}:
            raise _http(404, "This song has no stem with that name.")
        try:
            path = storage.stem_path(song_id, name)
        except InvalidName as exc:
            raise _http(400, "Invalid stem name.") from exc
        if not path.is_file():
            raise _http(404, "The stem file is missing on the server; delete the song and upload it again.")
        return FileResponse(path, media_type="audio/flac", filename=f"{name}.flac")

    @app.post("/api/songs/{song_id}/retry", response_model=UploadAccepted, status_code=202)
    def retry(song_id: str) -> UploadAccepted:
        with storage.lock:
            status = load(song_id)
            if status.stage != Stage.failed:
                raise _http(409, "Only failed songs can be retried.")
            if not status.retryable:
                raise _http(409, "This error can't be fixed by retrying; upload a different file.")
            storage.clear_outputs(song_id)
            fresh = new_status(song_id, status.title, status.model or settings.model_name, status.durationSec)
            storage.save_status(fresh)
        worker.enqueue(song_id)
        return UploadAccepted(id=song_id, cached=False)

    @app.delete("/api/songs/{song_id}", status_code=204)
    def delete(song_id: str) -> Response:
        with storage.lock:
            load(song_id)
            if worker.is_processing(song_id):
                raise _http(409, "This song is being processed right now; delete it once it is ready or has failed.")
            storage.delete(song_id)
        return Response(status_code=204)

    return app


def _too_big_message(settings: Settings) -> str:
    return f"The file is larger than the {settings.max_upload_mb} MB upload limit."


app = create_app()
