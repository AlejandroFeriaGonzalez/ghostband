"""Measure the real GhostBand pipeline against the demo session's ground truth.

Runs Demucs separation on demo/out/mix.wav (the exact sum of the demo stems), then the chord/beat/key
analysis, and compares everything with frontend/public/demo/manifest.json and the true stems.

Run from the repo root:
    uv run --directory backend python ../scripts/measure_pipeline.py [--cpu] [--reuse-stems]

Writes docs/measurements/pipeline.json and docs/measurements/pipeline.md.
"""

from __future__ import annotations

import argparse
import ctypes
import json
import platform
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))

from app import ANALYSIS_VERSION  # noqa: E402
from app.analysis import analyse, analyse_rhythm, detect_chords, estimate_key  # noqa: E402
from app.audio_io import read_audio, write_audio  # noqa: E402
from app.config import get_settings  # noqa: E402
from app.models import ChordSegment, SessionManifest  # noqa: E402
from app.separation import Separator  # noqa: E402

DEMO = ROOT / "frontend" / "public" / "demo"
MIX = ROOT / "demo" / "out" / "mix.wav"
OUT_DIR = ROOT / "docs" / "measurements"
STEM_CACHE = ROOT / "backend" / "data" / "measure" / "separated"
TRUE_SOURCES = ["drums", "bass", "keys", "lead"]
BEAT_TOLERANCE = 0.07  # seconds, the usual MIREX beat F-measure window


# ---- metrics ---------------------------------------------------------------------------------


def mono(x: np.ndarray) -> np.ndarray:
    return x.mean(axis=0) if x.ndim == 2 else x


def pearson(a: np.ndarray, b: np.ndarray) -> float:
    n = min(a.size, b.size)
    return float(np.corrcoef(a[:n], b[:n])[0, 1])


def xcorr_lag(ref: np.ndarray, est: np.ndarray, max_lag: int = 2048) -> int:
    """Lag (samples) of est relative to ref that maximises cross-correlation."""
    from scipy.signal import correlate

    n = min(ref.size, est.size)
    c = correlate(est[:n], ref[:n], mode="full", method="fft")
    mid = n - 1
    window = c[mid - max_lag : mid + max_lag + 1]
    return int(np.argmax(window)) - max_lag


def sdr(ref: np.ndarray, est: np.ndarray) -> float:
    n = min(ref.size, est.size)
    num = float(np.sum(ref[:n] ** 2))
    den = float(np.sum((ref[:n] - est[:n]) ** 2)) + 1e-12
    return float(10 * np.log10(num / den + 1e-12))


def label_at(chords: list[ChordSegment], times: np.ndarray) -> list[str]:
    starts = np.array([c.start for c in chords])
    idx = np.clip(np.searchsorted(starts, times, side="right") - 1, 0, len(chords) - 1)
    out = []
    for t, i in zip(times, idx, strict=True):
        c = chords[i]
        out.append(c.label if c.start <= t < c.end + 1e-9 else "N")
    return out


def root_of(label: str) -> str:
    return label[:-1] if label.endswith("m") else label


def chord_accuracy(truth: list[ChordSegment], est: list[ChordSegment], duration: float) -> dict[str, Any]:
    """Time-weighted on a 10 ms grid. Main score excludes time where the truth is "N"."""
    t = np.arange(0.0, duration, 0.01) + 0.005
    gt = label_at(truth, t)
    pr = label_at(est, t)
    voiced = [i for i, g in enumerate(gt) if g != "N"]
    unvoiced = [i for i, g in enumerate(gt) if g == "N"]
    exact = sum(gt[i] == pr[i] for i in voiced)
    root = sum(pr[i] != "N" and root_of(gt[i]) == root_of(pr[i]) for i in voiced)
    confusions: dict[str, float] = {}
    for i in voiced:
        if gt[i] != pr[i]:
            k = f"{gt[i]}->{pr[i]}"
            confusions[k] = confusions.get(k, 0.0) + 0.01
    # Are all errors just a chord change detected late/early (estimate = the neighbouring true chord)?
    neighbours = {(a.label, b.label) for a, b in zip(truth, truth[1:], strict=False)}
    neighbours |= {(b, a) for a, b in neighbours}
    boundary_only = all(tuple(k.split("->")) in neighbours for k in confusions)
    return {
        "scoredSeconds": round(len(voiced) * 0.01, 2),
        "allErrorsAreNeighbouringChords": boundary_only,
        "majMinAccuracy": round(exact / len(voiced), 4) if voiced else None,
        "rootAccuracy": round(root / len(voiced), 4) if voiced else None,
        "noChordSeconds": round(len(unvoiced) * 0.01, 2),
        "noChordRecall": round(sum(pr[i] == "N" for i in unvoiced) / len(unvoiced), 4) if unvoiced else None,
        "segmentsTruth": len(truth),
        "segmentsEstimated": len(est),
        "topConfusionsSec": dict(sorted(((k, round(v, 2)) for k, v in confusions.items()), key=lambda kv: -kv[1])[:6]),
    }


def beat_metrics(truth: list[float], est: list[float], tempo_truth: float, tempo_est: float | None) -> dict[str, Any]:
    used: set[int] = set()
    offsets = []
    for b in truth:
        cands = [(abs(e - b), j) for j, e in enumerate(est) if j not in used and abs(e - b) <= BEAT_TOLERANCE]
        if cands:
            d, j = min(cands)
            used.add(j)
            offsets.append(est[j] - b)
    hits = len(offsets)
    precision = hits / len(est) if est else 0.0
    recall = hits / len(truth) if truth else 0.0
    f = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "tempoTruthBpm": tempo_truth,
        "tempoEstimatedBpm": tempo_est,
        "tempoErrorBpm": round(tempo_est - tempo_truth, 3) if tempo_est is not None else None,
        "tempoErrorPct": round(100 * (tempo_est - tempo_truth) / tempo_truth, 3) if tempo_est is not None else None,
        "beatsTruth": len(truth),
        "beatsEstimated": len(est),
        "beatFMeasure70ms": round(f, 4),
        "beatPrecision": round(precision, 4),
        "beatRecall": round(recall, 4),
        "meanBeatOffsetMs": round(1000 * float(np.mean(offsets)), 2) if offsets else None,
        "meanAbsBeatOffsetMs": round(1000 * float(np.mean(np.abs(offsets))), 2) if offsets else None,
    }


def process_memory_mb() -> dict[str, float] | None:
    if platform.system() == "Windows":

        class PMC(ctypes.Structure):
            _fields_ = [
                ("cb", ctypes.c_ulong),
                ("PageFaultCount", ctypes.c_ulong),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        pmc = PMC()
        pmc.cb = ctypes.sizeof(PMC)
        windll = ctypes.windll  # type: ignore[attr-defined]
        windll.kernel32.GetCurrentProcess.restype = ctypes.c_void_p
        get_info = windll.psapi.GetProcessMemoryInfo
        get_info.argtypes = [ctypes.c_void_p, ctypes.POINTER(PMC), ctypes.c_ulong]
        handle = windll.kernel32.GetCurrentProcess()
        if not get_info(handle, ctypes.byref(pmc), pmc.cb):
            return None
        return {"rssMb": round(pmc.WorkingSetSize / 2**20, 1), "peakRssMb": round(pmc.PeakWorkingSetSize / 2**20, 1)}
    try:
        import resource

        peak_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return {"peakRssMb": round(peak_kb / 1024, 1)}
    except Exception:
        return None


# ---- runs ------------------------------------------------------------------------------------


def timed_separation(sep: Separator, audio: np.ndarray, sr: int) -> tuple[dict[str, np.ndarray], dict[str, Any]]:
    import torch

    cuda = sep.device == "cuda"
    if cuda:
        torch.cuda.synchronize()
        torch.cuda.reset_peak_memory_stats()
    t0 = time.perf_counter()
    res = sep.separate_array(audio, sr)
    if cuda:
        torch.cuda.synchronize()
    wall = time.perf_counter() - t0
    dur = audio.shape[1] / sr
    info: dict[str, Any] = {
        "device": sep.device,
        "audioSeconds": round(dur, 3),
        "wallSeconds": round(wall, 2),
        "realtimeFactor": round(dur / wall, 2),
    }
    if cuda:
        info["peakGpuMemoryAllocatedMb"] = round(torch.cuda.max_memory_allocated() / 2**20, 1)
        info["peakGpuMemoryReservedMb"] = round(torch.cuda.max_memory_reserved() / 2**20, 1)
    return res.stems, info


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cpu", action="store_true", help="also time a 30 s excerpt on the CPU")
    ap.add_argument("--reuse-stems", action="store_true", help="reuse separated stems from a previous run (no timing)")
    ap.add_argument("--model", default="htdemucs")
    args = ap.parse_args()

    manifest = SessionManifest.model_validate(json.loads((DEMO / "manifest.json").read_text(encoding="utf-8")))
    mix, sr = read_audio(MIX)
    true = {}
    for name in TRUE_SOURCES:
        true[name], tsr = read_audio(DEMO / f"{name}.flac")
        assert tsr == sr
    duration = mix.shape[1] / sr
    results: dict[str, Any] = {
        "measuredAt": datetime.now(UTC).isoformat(timespec="seconds"),
        "analysisVersion": ANALYSIS_VERSION,
        "model": args.model,
        "input": {"file": "demo/out/mix.wav", "sampleRate": sr, "seconds": round(duration, 3), "frames": mix.shape[1]},
        "machine": {"platform": platform.platform(), "python": platform.python_version()},
        "maxDurationSec": get_settings().max_duration_sec,
    }
    import torch

    results["machine"]["torch"] = torch.__version__
    if torch.cuda.is_available():
        results["machine"]["gpu"] = torch.cuda.get_device_name(0)

    # ---- separation ----
    sep = Separator(args.model)
    timings: dict[str, Any] = {}
    if args.reuse_stems and all((STEM_CACHE / f"{n}.flac").exists() for n in ("drums", "bass", "other", "vocals")):
        stems = {n: read_audio(STEM_CACHE / f"{n}.flac")[0] for n in ("drums", "bass", "other", "vocals")}
        timings["note"] = "stems reused from a previous run; separation not re-timed"
    else:
        t0 = time.perf_counter()
        sep.load()
        timings["modelLoadSeconds"] = round(time.perf_counter() - t0, 2)
        timings["modelLoadNote"] = "weights already cached on disk (no download)"
        excerpt = mix[:, : 30 * sr]
        _, timings["excerpt30sFirstCall"] = timed_separation(sep, excerpt, sr)
        stems, timings["fullMix"] = timed_separation(sep, mix, sr)
        _, timings["excerpt30sWarm"] = timed_separation(sep, excerpt, sr)
        for n, a in stems.items():
            write_audio(STEM_CACHE / f"{n}.flac", a, sr)
        if args.cpu:
            cpu = Separator(args.model, device="cpu")
            cpu.load()
            _, timings["excerpt30sCpu"] = timed_separation(cpu, excerpt, sr)
            timings["excerpt30sCpu"]["threads"] = torch.get_num_threads()
    results["separationTimings"] = timings

    # ---- (a) length + alignment ----
    sep_sum = sum(stems.values())
    assert isinstance(sep_sum, np.ndarray)
    alignment: dict[str, Any] = {
        "inputFrames": mix.shape[1],
        "stemFrames": {n: int(a.shape[1]) for n, a in stems.items()},
        "allSameLengthAsInput": all(a.shape[1] == mix.shape[1] for a in stems.values()),
        "lagSumOfStemsVsMixSamples": xcorr_lag(mono(mix), mono(sep_sum)),
        "sdrSumOfStemsVsMixDb": round(sdr(mono(mix), mono(sep_sum)), 2),
    }

    # ---- (b) correlation matrix ----
    tm = {n: mono(a) for n, a in true.items()}
    tm["keys+lead"] = tm["keys"] + tm["lead"]
    corr: dict[str, dict[str, float]] = {}
    best: dict[str, str] = {}
    lags: dict[str, int] = {}
    for sname, s in stems.items():
        sm = mono(s)
        corr[sname] = {tname: round(pearson(sm, t), 4) for tname, t in tm.items()}
        single = {k: v for k, v in corr[sname].items() if k in TRUE_SOURCES}
        best[sname] = max(single, key=lambda k: single[k])
        lags[sname] = xcorr_lag(tm[best[sname]], sm)
    alignment["lagVsBestTrueSourceSamples"] = lags
    results["alignment"] = alignment
    results["correlation"] = {
        "method": "Pearson correlation of mono waveforms, full length",
        "matrix": corr,
        "bestTrueSource": best,
        "sdrDb": {
            "drums_vs_drums": round(sdr(tm["drums"], mono(stems["drums"])), 2),
            "bass_vs_bass": round(sdr(tm["bass"], mono(stems["bass"])), 2),
            "other_vs_keys+lead": round(sdr(tm["keys+lead"], mono(stems["other"])), 2),
        },
        "vocalsStemRmsDbfs": round(20 * np.log10(float(np.sqrt(np.mean(mono(stems["vocals"]) ** 2))) + 1e-12), 1),
    }

    # ---- (c)(d) analysis ----
    t0 = time.perf_counter()
    rhythm = analyse_rhythm(mix, sr)
    t_rhythm = time.perf_counter() - t0
    harmonic_sep = sum(a for n, a in stems.items() if n not in ("drums", "vocals"))
    assert isinstance(harmonic_sep, np.ndarray)
    t0 = time.perf_counter()
    an_sep = analyse(mix, harmonic_sep, sr, rhythm=rhythm)
    t_chords = time.perf_counter() - t0
    harmonic_true = true["bass"] + true["keys"] + true["lead"]
    an_true = analyse(mix, harmonic_true, sr, rhythm=rhythm)
    # Upper bound with the ground-truth beat grid as well (isolates chord errors from beat errors).
    gt_grid = detect_chords(harmonic_true, sr, manifest.beats, duration)
    gt_grid_key = estimate_key(gt_grid.beat_chroma, gt_grid.step_durations)

    results["chords"] = {
        "scoring": "time-weighted on a 10 ms grid; label must match root and major/minor quality; time where the "
        'ground truth is "N" is excluded from the main score and reported separately as noChordRecall',
        "separatedStems": chord_accuracy(manifest.chords, an_sep.chords, duration),
        "trueHarmonicStems": chord_accuracy(manifest.chords, an_true.chords, duration),
        "trueHarmonicStemsTrueBeats": chord_accuracy(manifest.chords, gt_grid.chords, duration),
        "estimatedTimelineSeparated": [
            {"start": round(c.start, 3), "end": round(c.end, 3), "label": c.label, "confidence": c.confidence}
            for c in an_sep.chords
        ],
    }
    results["rhythm"] = beat_metrics(manifest.beats, rhythm.beats, float(manifest.tempoBpm or 0), rhythm.tempo_bpm)
    results["key"] = {
        "truth": manifest.key.label if manifest.key else None,
        "separatedStems": {"reported": an_sep.key.label if an_sep.key else None, **an_sep.details},
        "trueHarmonicStems": {"reported": an_true.key.label if an_true.key else None, **an_true.details},
        "trueHarmonicStemsTrueBeatsBest": gt_grid_key.best_label,
    }
    results["analysisTimings"] = {"rhythmSeconds": round(t_rhythm, 2), "chordsAndKeySeconds": round(t_chords, 2)}
    results["warningsSeparated"] = an_sep.warnings
    mem = process_memory_mb()
    if mem:
        results["processMemory"] = mem

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "pipeline.json").write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    (OUT_DIR / "pipeline.md").write_text(render_md(results), encoding="utf-8")
    print(render_md(results))


def render_md(r: dict[str, Any]) -> str:
    t = r["separationTimings"]
    lines = [
        "# Pipeline measurements",
        "",
        f"Generated by `scripts/measure_pipeline.py` at {r['measuredAt']} on {r['machine'].get('gpu', 'CPU')} "
        f"(torch {r['machine']['torch']}, {r['machine']['platform']}). Raw numbers: `pipeline.json`.",
        f"Input: `{r['input']['file']}`, the exact sum of the four demo stems ({r['input']['seconds']} s, "
        f"{r['input']['sampleRate']} Hz). Model: `{r['model']}`. Analysis: `{r['analysisVersion']}`.",
        "",
        "## Separation timing",
        "",
        "| run | device | audio (s) | wall (s) | realtime factor | peak GPU alloc (MB) |",
        "|---|---|---|---|---|---|",
    ]
    for key, name in (
        ("excerpt30sFirstCall", "30 s excerpt, first call"),
        ("fullMix", "full mix"),
        ("excerpt30sWarm", "30 s excerpt, warm"),
        ("excerpt30sCpu", "30 s excerpt, CPU"),
    ):
        if key in t:
            x = t[key]
            lines.append(
                f"| {name} | {x['device']} | {x['audioSeconds']} | {x['wallSeconds']} | {x['realtimeFactor']}x | "
                f"{x.get('peakGpuMemoryAllocatedMb', '-')} |"
            )
    if "modelLoadSeconds" in t:
        lines += ["", f"Model load: {t['modelLoadSeconds']} s ({t['modelLoadNote']})."]
    if "note" in t:
        lines += ["", f"Note: {t['note']}."]
    a = r["alignment"]
    c = r["correlation"]
    lines += [
        "",
        "## Stems: length, alignment, correlation",
        "",
        f"- Same length as input: **{a['allSameLengthAsInput']}** ({a['inputFrames']} frames).",
        f"- Cross-correlation lag of each stem vs its best true source (samples): {a['lagVsBestTrueSourceSamples']}; "
        f"sum of stems vs mix: {a['lagSumOfStemsVsMixSamples']} (SDR of the re-summed stems vs the mix "
        f"{a['sdrSumOfStemsVsMixDb']} dB).",
        f"- Vocals stem level: {c['vocalsStemRmsDbfs']} dBFS RMS (the demo has no vocals).",
        "",
        "| separated \\ true | " + " | ".join(next(iter(c["matrix"].values())).keys()) + " | best |",
        "|---|" + "---|" * (len(next(iter(c["matrix"].values()))) + 1),
    ]
    for s, row in c["matrix"].items():
        lines.append(f"| {s} | " + " | ".join(f"{v:.3f}" for v in row.values()) + f" | **{c['bestTrueSource'][s]}** |")
    lines += ["", f"SDR (dB): {c['sdrDb']}", "", "## Chords", "", r["chords"]["scoring"] + ".", ""]
    lines += [
        "| input | maj/min accuracy | root accuracy | N recall | segments (est / truth) |",
        "|---|---|---|---|---|",
    ]
    for key, name in (
        ("separatedStems", "separated stems (bass + other), tracked beats"),
        ("trueHarmonicStems", "true stems (bass + keys + lead), tracked beats"),
        ("trueHarmonicStemsTrueBeats", "true stems, ground-truth beats"),
    ):
        x = r["chords"][key]
        lines.append(
            f"| {name} | **{100 * x['majMinAccuracy']:.1f}%** | {100 * x['rootAccuracy']:.1f}% | "
            f"{x['noChordRecall']} | {x['segmentsEstimated']} / {x['segmentsTruth']} |"
        )
    rh = r["rhythm"]
    k = r["key"]
    lines += [
        "",
        "## Rhythm and key",
        "",
        f"- Tempo: estimated {rh['tempoEstimatedBpm']} BPM vs truth {rh['tempoTruthBpm']} "
        f"(error {rh['tempoErrorBpm']} BPM, {rh['tempoErrorPct']}%).",
        f"- Beats: F-measure {rh['beatFMeasure70ms']} at +/-70 ms ({rh['beatsEstimated']} estimated, "
        f"{rh['beatsTruth']} true), mean offset {rh['meanBeatOffsetMs']} ms.",
        f"- Key (separated stems): reported {k['separatedStems']['reported']!r}, best {k['separatedStems']['keyBest']} "
        f"r={k['separatedStems']['keyCorrelation']}, runner-up {k['separatedStems']['keyRunnerUp']}, "
        f"margin {k['separatedStems']['keyMargin']}; truth {k['truth']}.",
        f"- Analysis time: rhythm {r['analysisTimings']['rhythmSeconds']} s, chords + key "
        f"{r['analysisTimings']['chordsAndKeySeconds']} s.",
    ]
    if "processMemory" in r:
        lines.append(f"- Process memory: {r['processMemory']}.")
    sep_c = r["chords"]["separatedStems"]
    lines += [
        "",
        "## Notes",
        "",
        f"- The demo has no vocals, so the separated vocals stem is near-silence ({c['vocalsStemRmsDbfs']} dBFS RMS) "
        "and its best-match column is not meaningful.",
        f"- Largest chord errors on separated stems (seconds, truth->estimate): {sep_c['topConfusionsSec']}. "
        + (
            "Every error labels time with the adjacent true chord, i.e. a change detected slightly off; "
            if sep_c["allErrorsAreNeighbouringChords"]
            else "Not all errors are boundary shifts. "
        )
        + f"tracked beats land {rh['meanBeatOffsetMs']} ms late on average, and with ground-truth beats the score "
        f"is {100 * r['chords']['trueHarmonicStemsTrueBeats']['majMinAccuracy']:.1f}%.",
    ]
    if "fullMix" in t:
        limit = r.get("maxDurationSec")
        if limit:
            gpu = limit / t["fullMix"]["realtimeFactor"]
            proj = f"- Extrapolated from these realtime factors, a {limit:.0f} s upload (the default limit) needs about {gpu:.0f} s of separation on this GPU"
            if "excerpt30sCpu" in t:
                proj += f" and about {limit / t['excerpt30sCpu']['realtimeFactor']:.0f} s on this machine's CPU"
            lines.append(proj + " (projection, not a measured run).")
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    main()
