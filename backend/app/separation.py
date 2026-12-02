"""Source separation with Demucs, called through its Python API.

We never use Demucs' own file I/O (it goes through torchaudio, whose I/O layer has changed);
audio is read and written with soundfile in app.audio_io.

CLI (feasibility / timing):  uv run python -m app.separation input.wav out_dir [--model htdemucs]
"""

from __future__ import annotations

import argparse
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from app.audio_io import read_audio, to_stereo, write_audio
from app.config import configure_model_cache, get_settings

MODEL_LABELS = {
    "htdemucs": "Demucs v4 htdemucs (4 stems)",
    "htdemucs_6s": "Demucs v4 htdemucs_6s (6 stems, experimental)",
}


@dataclass
class SeparationResult:
    stems: dict[str, np.ndarray]  # name -> (2, samples) float32
    sample_rate: int
    model: str
    device: str
    seconds: float


class Separator:
    """Loads the model once and reuses it. Thread-safe: one separation at a time."""

    def __init__(self, model_name: str = "htdemucs", device: str = "auto") -> None:
        self.model_name = model_name
        self._device_pref = device
        self._model: Any = None
        self._device: str | None = None
        self._lock = threading.Lock()

    @property
    def device(self) -> str:
        if self._device is None:
            import torch

            if self._device_pref == "auto":
                self._device = "cuda" if torch.cuda.is_available() else "cpu"
            else:
                self._device = self._device_pref
        return self._device

    def load(self) -> Any:
        if self._model is None:
            configure_model_cache(get_settings())
            from demucs.pretrained import get_model

            model = get_model(self.model_name)
            model.eval()
            self._model = model
        return self._model

    @property
    def sources(self) -> list[str]:
        return list(self.load().sources)

    @property
    def samplerate(self) -> int:
        return int(self.load().samplerate)

    def separate_array(
        self, audio: np.ndarray, sr: int, progress: Callable[[float], None] | None = None
    ) -> SeparationResult:
        import torch
        from demucs.apply import apply_model

        with self._lock:
            model = self.load()
            if sr != model.samplerate:
                import librosa

                audio = librosa.resample(audio, orig_sr=sr, target_sr=model.samplerate, res_type="soxr_hq")
                sr = int(model.samplerate)
            audio = to_stereo(audio.astype(np.float32))
            started = time.perf_counter()
            wav = torch.from_numpy(np.ascontiguousarray(audio))
            ref = wav.mean(0)
            mean, std = ref.mean(), ref.std() + 1e-8
            wav = (wav - mean) / std
            with torch.no_grad():
                out = apply_model(
                    model,
                    wav[None],
                    device=self.device,
                    shifts=1,
                    split=True,
                    overlap=0.25,
                    progress=False,
                    num_workers=0,
                )[0]
            out = out * std + mean
            stems = {name: out[i].cpu().numpy().astype(np.float32) for i, name in enumerate(model.sources)}
            if self.device == "cuda":
                torch.cuda.empty_cache()
            elapsed = time.perf_counter() - started
            if progress:
                progress(1.0)
            return SeparationResult(
                stems=stems, sample_rate=sr, model=self.model_name, device=self.device, seconds=elapsed
            )

    def separate_file(self, path: Path) -> SeparationResult:
        audio, sr = read_audio(path)
        return self.separate_array(audio, sr)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("out_dir", type=Path)
    parser.add_argument("--model", default="htdemucs")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--max-seconds", type=float, default=None, help="only separate the first N seconds")
    args = parser.parse_args()

    sep = Separator(args.model, args.device)
    t0 = time.perf_counter()
    sep.load()
    load_s = time.perf_counter() - t0
    audio, sr = read_audio(args.input)
    if args.max_seconds:
        audio = audio[:, : int(args.max_seconds * sr)]
    duration = audio.shape[1] / sr
    result = sep.separate_array(audio, sr)
    for name, stem in result.stems.items():
        write_audio(args.out_dir / f"{name}.flac", stem, result.sample_rate)
    print(
        f"model={result.model} device={result.device} audio={duration:.1f}s "
        f"load={load_s:.1f}s separate={result.seconds:.1f}s realtime_factor={duration / result.seconds:.1f}x"
    )


if __name__ == "__main__":
    main()
