"""Synthesise GhostBand's original demo session ("Lantern Hollow").

Writes four sample-aligned stems (drums, bass, keys, lead) as 16-bit FLAC plus a manifest with the
exact chord timeline, beat grid, tempo, key and waveform peaks. Everything is generated from code
with a fixed seed, so the output is reproducible and contains no third-party audio.

Run from the repo root:  npm run demo:generate
(equivalent:            uv run --directory backend python ../scripts/generate_demo.py)

Outputs
  frontend/public/demo/manifest.json, drums.flac, bass.flac, keys.flac, lead.flac
  demo/out/mix.wav   (sum of the stems; used to measure the real pipeline against ground truth)
"""

from __future__ import annotations

import argparse
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, fftconvolve, sosfilt

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "frontend" / "public" / "demo"
MIX_DIR = ROOT / "demo" / "out"

SR = 44100
BPM = 84.0
BEAT = 60.0 / BPM
BAR = 4 * BEAT
SEED = 1031  # Halloween
TAIL_SEC = 2.5
PEAKS_PER_SECOND = 50

PC = {"C": 0, "C#": 1, "D": 2, "Eb": 3, "E": 4, "F": 5, "F#": 6, "G": 7, "Ab": 8, "A": 9, "Bb": 10, "B": 11}

# ---- Composition -------------------------------------------------------------------------------
# (chord, beats). A minor with the harmonic-minor V (E major) for the eerie pull back to Am.
VERSE = [("Am", 4), ("F", 4), ("Dm", 4), ("E", 4), ("Am", 4), ("F", 4), ("Dm", 2), ("E", 2), ("Am", 4)]
CHORUS = [("F", 4), ("G", 4), ("C", 4), ("Am", 4), ("F", 4), ("G", 4), ("E", 4), ("E", 4)]
OUTRO = [("F", 2), ("E", 2), ("Am", 8)]
FORM = [("verse1", VERSE), ("chorus", CHORUS), ("verse2", VERSE), ("outro", OUTRO)]

# Lead melodies as (midi, beats). Verse 1 has no lead (pad only).
CHORUS_LEAD = [(69, 2), (72, 2), (71, 2), (74, 2), (76, 3), (79, 1), (76, 2), (72, 2),
               (69, 2), (77, 2), (74, 2), (71, 2), (68, 2), (71, 2), (76, 4)]
VERSE2_LEAD = [(76, 2), (72, 1), (69, 1), (72, 3), (69, 1), (74, 2), (77, 1), (76, 1), (68, 3), (71, 1),
               (69, 2), (72, 1), (76, 1), (77, 2), (76, 1), (72, 1), (74, 2), (71, 2), (69, 4)]


def parse_chord(label: str) -> tuple[int, str]:
    minor = label.endswith("m")
    return PC[label[:-1] if minor else label], ("min" if minor else "maj")


def triad(root: int, quality: str) -> list[int]:
    return [root % 12, (root + (3 if quality == "min" else 4)) % 12, (root + 7) % 12]


def mtof(m: float) -> float:
    return 440.0 * 2 ** ((m - 69) / 12)


@dataclass
class ChordEvent:
    label: str
    root: int
    quality: str
    start_beat: float
    beats: float
    section: str


def timeline() -> list[ChordEvent]:
    out: list[ChordEvent] = []
    b = 0.0
    for section, chords in FORM:
        for label, beats in chords:
            r, q = parse_chord(label)
            out.append(ChordEvent(label, r, q, b, beats, section))
            b += beats
    return out


# ---- Synthesis helpers ---------------------------------------------------------------------------
rng = np.random.default_rng(SEED)


def lowpass(x: np.ndarray, hz: float, order: int = 2) -> np.ndarray:
    return sosfilt(butter(order, hz, "low", fs=SR, output="sos"), x)


def highpass(x: np.ndarray, hz: float, order: int = 2) -> np.ndarray:
    return sosfilt(butter(order, hz, "high", fs=SR, output="sos"), x)


def bandpass(x: np.ndarray, lo: float, hi: float) -> np.ndarray:
    return sosfilt(butter(2, [lo, hi], "band", fs=SR, output="sos"), x)


def adsr(n: int, a: float, d: float, s: float, r: float, gate: int) -> np.ndarray:
    """Linear attack, exponential decay to sustain, exponential release after `gate` samples."""
    t = np.arange(n) / SR
    env = np.empty(n)
    a = max(a, 1e-4)
    att = t < a
    env[att] = t[att] / a
    dec = ~att
    env[dec] = s + (1 - s) * np.exp(-(t[dec] - a) / max(d, 1e-4))
    if gate < n:
        g = env[gate] if gate > 0 else 0.0
        tr = (np.arange(n - gate)) / SR
        env[gate:] = np.minimum(env[gate:], g * np.exp(-tr / max(r, 1e-4)))
    return env


def saw(freq: float | np.ndarray, n: int, max_harm: int = 40) -> np.ndarray:
    """Band-limited sawtooth by additive synthesis; freq may be an array (glides/vibrato)."""
    f = np.broadcast_to(np.asarray(freq, dtype=float), (n,))
    phase = 2 * np.pi * np.cumsum(f) / SR + rng.uniform(0, 2 * np.pi)
    out = np.zeros(n)
    top = float(np.max(f))
    for k in range(1, max_harm + 1):
        if k * top > SR * 0.45:
            break
        out += np.sin(k * phase) / k
    return out * 0.6


def place(buf: np.ndarray, sig: np.ndarray, start_sec: float, gain_l: float = 1.0, gain_r: float = 1.0) -> None:
    i = int(round(start_sec * SR))
    if i < 0:
        sig = sig[..., -i:]
        i = 0
    if i >= buf.shape[1]:
        return
    j = min(buf.shape[1], i + sig.shape[-1])
    if sig.ndim == 1:
        buf[0, i:j] += sig[: j - i] * gain_l
        buf[1, i:j] += sig[: j - i] * gain_r
    else:
        buf[:, i:j] += sig[:, : j - i]


def pan(p: float) -> tuple[float, float]:
    """Equal-power pan, p in -1..1."""
    a = (p + 1) * np.pi / 4
    return float(np.cos(a)), float(np.sin(a))


def reverb_ir(seconds: float, decay: float, damp_hz: float) -> np.ndarray:
    n = int(seconds * SR)
    t = np.arange(n) / SR
    env = np.exp(-t / decay)
    ir = np.stack([lowpass(rng.standard_normal(n), damp_hz) * env for _ in range(2)])
    ir[:, : int(0.012 * SR)] *= np.linspace(0, 1, int(0.012 * SR))  # small pre-delay smear
    return ir / np.sqrt(np.sum(ir**2, axis=1, keepdims=True))


IR = None


def add_reverb(x: np.ndarray, wet: float) -> np.ndarray:
    global IR
    if IR is None:
        IR = reverb_ir(3.2, 0.9, 5500)
    out = x.copy()
    for ch in range(2):
        out[ch] += wet * fftconvolve(x[ch], IR[ch])[: x.shape[1]]
    return out


def jitter(ms: float = 7.0) -> float:
    return float(rng.normal(0, ms / 1000 / 2))


# ---- Instruments ---------------------------------------------------------------------------------
def kick(vel: float) -> np.ndarray:
    n = int(0.5 * SR)
    t = np.arange(n) / SR
    f = 44 + 90 * np.exp(-t / 0.035)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.28)
    click = highpass(rng.standard_normal(n), 2000) * np.exp(-t / 0.004) * 0.15
    return (body + click) * vel


def snare(vel: float, soft: bool = False) -> np.ndarray:
    n = int(0.4 * SR)
    t = np.arange(n) / SR
    noise = bandpass(rng.standard_normal(n), 1200, 9000) * np.exp(-t / (0.09 if soft else 0.15))
    tone = np.sin(2 * np.pi * 185 * t) * np.exp(-t / 0.06)
    return (0.55 * noise + 0.5 * tone) * vel * (0.55 if soft else 1.0)


def hat(vel: float, open_: bool = False) -> np.ndarray:
    n = int((0.5 if open_ else 0.12) * SR)
    t = np.arange(n) / SR
    x = highpass(rng.standard_normal(n), 7000, 4) * np.exp(-t / (0.18 if open_ else 0.025))
    return x * vel * 0.35


def bass_note(midi: int, dur: float, vel: float) -> np.ndarray:
    n = int((dur + 0.25) * SR)
    gate = int(dur * SR)
    f = mtof(midi)
    tone = lowpass(saw(f, n, 20), 520, 2) * 0.8 + 0.6 * np.sin(2 * np.pi * f * np.arange(n) / SR)
    return tone * adsr(n, 0.006, 0.35, 0.55, 0.06, gate) * vel


def ep_note(midi: int, dur: float, vel: float) -> np.ndarray:
    """FM electric piano: sine carrier, decaying modulator index, plus a quiet tine partial."""
    n = int((dur + 0.6) * SR)
    gate = int(dur * SR)
    t = np.arange(n) / SR
    f = mtof(midi)
    index = (1.2 + 1.4 * vel) * np.exp(-t / 0.35)
    mod = np.sin(2 * np.pi * f * t)
    car = np.sin(2 * np.pi * f * t + index * mod)
    tine = 0.12 * np.sin(2 * np.pi * f * 7.0 * t) * np.exp(-t / 0.05)
    env = adsr(n, 0.003, 1.4, 0.0, 0.18, gate)
    return (car + tine) * env * vel * 0.32


def pad_note(midi: int, dur: float, vel: float) -> np.ndarray:
    n = int((dur + 1.4) * SR)
    gate = int(dur * SR)
    f = mtof(midi)
    x = sum(saw(f * d, n, 24) for d in (0.996, 1.0, 1.005))
    x = lowpass(x, 900, 2)
    return x * adsr(n, 0.9, 2.0, 0.8, 1.1, gate) * vel * 0.11


def theremin(notes: list[tuple[int, float]], start_sec: float, total: int) -> np.ndarray:
    """Continuous sine voice with portamento, delayed vibrato and a breathy edge."""
    if not notes:
        return np.zeros(total)
    dur = sum(b for _, b in notes) * BEAT
    n = int((dur + 1.0) * SR)
    pitch = np.full(n, float(notes[-1][0]))
    vib_amt = np.zeros(n)
    pos = 0
    prev = float(notes[0][0])
    glide = int(0.07 * SR)
    for m, beats in notes:
        ln = int(beats * BEAT * SR)
        seg = np.full(ln, float(m))
        g = min(glide, ln)
        seg[:g] = prev + (m - prev) * (1 - np.cos(np.linspace(0, np.pi, g))) / 2
        pitch[pos : pos + ln] = seg[: max(0, min(ln, n - pos))]
        ramp = np.clip((np.arange(ln) / SR - 0.25) / 0.4, 0, 1)
        vib_amt[pos : pos + ln] = ramp[: max(0, min(ln, n - pos))]
        pos += ln
        prev = float(m)
    t = np.arange(n) / SR
    pitch = pitch + 0.35 * vib_amt * np.sin(2 * np.pi * 5.4 * t)
    freq = 440.0 * 2 ** ((pitch - 69) / 12)
    phase = 2 * np.pi * np.cumsum(freq) / SR
    voice = np.sin(phase) + 0.18 * np.sin(2 * phase) + 0.05 * np.sin(3 * phase)
    breath = bandpass(rng.standard_normal(n), 800, 4000) * 0.015
    env = adsr(n, 0.12, 1.0, 1.0, 0.6, int(dur * SR))
    out = np.zeros(total)
    i = int(start_sec * SR)
    j = min(total, i + n)
    out[i:j] = ((voice + breath) * env * 0.16)[: j - i]
    return out


def voicing(root: int, quality: str, center: int = 62) -> list[int]:
    """Closest inversion of the triad around `center` (smooth voice leading)."""
    pcs = triad(root, quality)
    best: list[int] = []
    best_cost = 1e9
    for inv in range(3):
        order = pcs[inv:] + pcs[:inv]
        base = order[0] + 12 * ((center - 7) // 12)
        notes = [base]
        for p in order[1:]:
            nxt = notes[-1] + ((p - notes[-1]) % 12 or 12)
            notes.append(nxt)
        for shift in (-12, 0, 12):
            cand = [x + shift for x in notes]
            cost = abs(sum(cand) / 3 - center)
            if cost < best_cost:
                best, best_cost = cand, cost
    return best


# ---- Render --------------------------------------------------------------------------------------
def render() -> tuple[dict[str, np.ndarray], list[ChordEvent], float]:
    chords = timeline()
    total_beats = chords[-1].start_beat + chords[-1].beats
    song_sec = total_beats * BEAT
    total = int((song_sec + TAIL_SEC) * SR)
    stems = {k: np.zeros((2, total)) for k in ("drums", "bass", "keys", "lead")}

    # Drums: swung 8th hats, kick/snare backbeat, fills at section ends, quieter in verse 1.
    swing = 0.58
    n_bars = int(total_beats // 4)
    for bar in range(n_bars):
        b0 = bar * 4
        section = next(c.section for c in reversed(chords) if c.start_beat <= b0)
        loud = 1.0 if section in ("chorus", "verse2") else 0.75
        last_bar = bar == n_bars - 1
        if last_bar:
            place(stems["drums"], kick(0.9), b0 * BEAT)
            place(stems["drums"], hat(0.6, True), b0 * BEAT, *pan(0.3))
            break
        for beat in range(4):
            t = (b0 + beat) * BEAT
            if beat in (0, 2):
                place(stems["drums"], kick(0.95 * loud), t + jitter(3))
            if beat == 1 and section == "chorus" and bar % 2 == 1:
                place(stems["drums"], kick(0.6 * loud), t + 0.5 * BEAT + jitter(3))
            if beat in (1, 3):
                place(stems["drums"], snare(0.8 * loud, soft=section == "verse1"), t + jitter(4), *pan(-0.05))
            for half in (0, 1):
                ht = t + (swing * BEAT if half else 0.0)
                is_open = section == "chorus" and beat == 3 and half == 1
                v = (0.75 if half == 0 else 0.5) * loud * float(rng.uniform(0.85, 1.1))
                place(stems["drums"], hat(v, is_open), ht + jitter(5), *pan(0.35))
        if bar % 8 == 7:  # fill on the last beat of each 8-bar phrase
            for k in range(4):
                place(stems["drums"], snare(0.35 + 0.15 * k), (b0 + 3 + k * 0.25) * BEAT + jitter(3), *pan(-0.2 + 0.1 * k))

    # Bass: root on 1, a push on the and-of-2, fifth or octave on 3.
    for c in chords:
        root = 33 + ((c.root - 9) % 12)  # A1..G#2 region
        t0 = c.start_beat * BEAT
        if c.section == "outro" and c.beats >= 8:
            place(stems["bass"], bass_note(root, 4 * BEAT, 0.9), t0)
            continue
        pattern = [(0, 1.4, root, 0.95), (1.5, 0.45, root, 0.6), (2, 1.0, root + 7, 0.75), (3, 0.9, root + 12, 0.6)]
        for beat_off, beats, m, v in pattern:
            if beat_off >= c.beats:
                continue
            beats = min(beats, c.beats - beat_off)
            place(stems["bass"], bass_note(m, beats * BEAT * 0.95, v), t0 + beat_off * BEAT + jitter(4))

    # Keys (the part the player usually replaces): triads in the middle of the keyboard.
    for c in chords:
        notes = voicing(c.root, c.quality, 64)
        t0 = c.start_beat * BEAT
        if c.section == "chorus":
            hits = [(0, 1.4), (1.5, 1.0), (2.5, 1.4)] if c.beats >= 4 else [(0, 1.8)]
        elif c.section == "outro" and c.beats >= 8:
            hits = [(0, 7.0)]
        else:
            hits = [(0, 1.9), (2, 1.9)] if c.beats >= 4 else [(0, 1.9)]
        for beat_off, beats in hits:
            if beat_off >= c.beats:
                continue
            roll = 0.0
            for m in notes:
                v = float(rng.uniform(0.75, 0.95)) * (0.85 if beat_off > 0 else 1.0)
                l, r = pan(-0.25 + 0.25 * (m - notes[0]) / 7)
                place(stems["keys"], ep_note(m, beats * BEAT, v), t0 + beat_off * BEAT + roll + jitter(5), l, r)
                roll += 0.008

    # Lead: eerie pad throughout, theremin voice in the chorus and the second verse.
    for c in chords:
        loud = {"verse1": 0.5, "chorus": 1.0, "verse2": 0.7, "outro": 0.8}[c.section]
        for i, m in enumerate(voicing(c.root, c.quality, 57)):
            l, r = pan([-0.6, 0.0, 0.6][i])
            place(stems["lead"], pad_note(m, c.beats * BEAT, loud), c.start_beat * BEAT, l, r)
    start_of = {s: next(c.start_beat for c in chords if c.section == s) for s in ("chorus", "verse2")}
    for sec, mel in (("chorus", CHORUS_LEAD), ("verse2", VERSE2_LEAD)):
        v = theremin(mel, start_of[sec] * BEAT, total)
        stems["lead"][0] += v * 0.8
        stems["lead"][1] += v * 0.95

    wet = {"drums": 0.10, "bass": 0.03, "keys": 0.22, "lead": 0.40}
    stems = {k: add_reverb(v, wet[k]) for k, v in stems.items()}

    # Gentle fade on the final bar so the song ends cleanly.
    fade_from = int((song_sec - 2 * BEAT) * SR)
    fade = np.ones(total)
    fade[fade_from:] = np.linspace(1, 0, total - fade_from) ** 1.5
    level = {"drums": 0.85, "bass": 0.75, "keys": 0.75, "lead": 0.65}
    for k in stems:
        stems[k] = stems[k] / (np.max(np.abs(stems[k])) + 1e-9) * level[k] * fade
    mix = sum(stems.values())
    scale = 0.89 / float(np.max(np.abs(mix)))  # mix peak at about -1 dBFS; stems keep their ratio
    stems = {k: (v * scale).astype(np.float32) for k, v in stems.items()}
    return stems, chords, song_sec


def peaks(x: np.ndarray) -> list[float]:
    mono = np.max(np.abs(x), axis=0)
    bucket = SR // PEAKS_PER_SECOND
    n = int(np.ceil(mono.shape[0] / bucket))
    padded = np.zeros(n * bucket, dtype=np.float32)
    padded[: mono.shape[0]] = mono
    return [round(float(v), 3) for v in padded.reshape(n, bucket).max(axis=1)]


STEM_META = {
    "drums": ("Drums", "drums"),
    "bass": ("Bass", "bass"),
    "keys": ("Keys (electric piano)", "keys"),
    "lead": ("Ghost lead & pad", "lead"),
}


def build_manifest(stems: dict[str, np.ndarray], chords: list[ChordEvent], song_sec: float) -> dict:
    duration = stems["drums"].shape[1] / SR
    segs = []
    for c in chords:
        start = round(c.start_beat * BEAT, 6)
        end = round((c.start_beat + c.beats) * BEAT, 6)
        if segs and segs[-1]["label"] == c.label and abs(segs[-1]["end"] - start) < 1e-6:
            segs[-1]["end"] = end  # merge repeats, as the analysis does
            continue
        segs.append({
            "start": start, "end": end, "label": c.label, "root": c.root, "quality": c.quality,
            "pitchClasses": triad(c.root, c.quality), "confidence": 1.0,
        })
    segs.append({"start": round(song_sec, 6), "end": round(duration, 6), "label": "N", "root": None,
                 "quality": None, "pitchClasses": [], "confidence": 1.0})
    n_beats = int(round(song_sec / BEAT))
    return {
        "schemaVersion": 1,
        "id": "demo-lantern-hollow",
        "title": "Lantern Hollow (GhostBand demo)",
        "source": "demo",
        "durationSec": round(duration, 6),
        "sampleRate": SR,
        "tempoBpm": BPM,
        "key": {"tonic": 9, "mode": "minor", "label": "A minor", "confidence": 1.0},
        "beats": [round(i * BEAT, 6) for i in range(n_beats + 1)],
        "chords": segs,
        "stems": [
            {"id": k, "name": STEM_META[k][0], "kind": STEM_META[k][1], "url": f"{k}.flac", "peaks": peaks(v)}
            for k, v in stems.items()
        ],
        "peaksPerSecond": PEAKS_PER_SECOND,
        "analysisVersion": "ground-truth (synthesised by scripts/generate_demo.py)",
        "separationModel": None,
        "warnings": [],
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=OUT_DIR)
    ap.add_argument("--mix-out", type=Path, default=MIX_DIR)
    args = ap.parse_args()

    stems, chords, song_sec = render()
    args.out.mkdir(parents=True, exist_ok=True)
    args.mix_out.mkdir(parents=True, exist_ok=True)
    for k, v in stems.items():
        sf.write(str(args.out / f"{k}.flac"), np.clip(v, -1, 1).T, SR, format="FLAC", subtype="PCM_16")
    mix = np.clip(sum(stems.values()), -1, 1)
    sf.write(str(args.mix_out / "mix.wav"), mix.T, SR, subtype="PCM_16")
    manifest = build_manifest(stems, chords, song_sec)
    (args.out / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")), encoding="utf-8")
    sizes = {p.name: p.stat().st_size for p in args.out.iterdir() if p.is_file()}
    total_mb = sum(sizes.values()) / 1e6
    print(f"duration={manifest['durationSec']:.2f}s chords={len(manifest['chords'])} bpm={BPM} payload={total_mb:.2f} MB")
    for name, size in sorted(sizes.items()):
        print(f"  {name}: {size / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
