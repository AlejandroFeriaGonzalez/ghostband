# GhostBand backend for a CPU container host.
#   docker build -t ghostband-backend backend
#   docker run -p 8000:8000 -e GHOSTBAND_CORS_ORIGINS=https://<user>.github.io -v ghostband-data:/data ghostband-backend
# uv.lock resolves torch/torchaudio from the PyTorch CPU index on linux/x86_64 (see pyproject.toml).
# CPU separation is several times slower than the GPU numbers in docs/measurements/pipeline.md;
# consider lowering GHOSTBAND_MAX_DURATION_SEC on small hosts.

FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/app/.venv \
    PATH="/app/.venv/bin:${PATH}" \
    GHOSTBAND_DATA_DIR=/data \
    GHOSTBAND_DEVICE=cpu \
    TORCH_HOME=/opt/torch

# FFmpeg is only needed for .m4a uploads (MP3/WAV/FLAC/OGG decode through libsndfile).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:0.11.3 /uv /uvx /bin/

WORKDIR /app

# Dependencies first (cached layer), then the app.
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --frozen --no-dev --no-install-project

COPY app ./app
RUN uv sync --frozen --no-dev

# Bake the default model weights into the image so the first upload doesn't download them.
RUN mkdir -p /opt/torch \
    && python -c "from demucs.pretrained import get_model; get_model('htdemucs')" \
    && useradd --create-home --uid 10001 ghostband \
    && mkdir -p /data \
    && chown -R ghostband /data /opt/torch

USER ghostband
VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4)" || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
