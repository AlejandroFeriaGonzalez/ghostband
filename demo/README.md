# The demo session

"Lantern Hollow" is GhostBand's built-in session behind **Try the demo**. It is original music synthesised entirely by `scripts/generate_demo.py` (no samples, no third-party audio), and the UI labels it as a prepared demonstration. It is also the ground truth for the backend measurements and the fixture for the end-to-end tests.

| | |
|---|---|
| Length | 79.64 s (77.1 s of music + 2.5 s reverb tail) |
| Tempo / metre | 84 BPM, 4/4, swung eighths (58 %) |
| Key | A minor (Am F Dm E, chorus F G C Am, harmonic-minor E for the eerie pull) |
| Stems | drums, bass, keys (FM electric piano: the part to play), lead (pad + theremin-like voice) |
| Format | 44.1 kHz stereo 16-bit FLAC, sample-aligned, 14.29 MB total with the manifest |

Regenerate (deterministic, fixed seed; the FLACs come out byte-identical):

```powershell
npm run demo:generate
```

This writes `frontend/public/demo/{manifest.json,drums,bass,keys,lead}.flac` and `demo/out/mix.wav` (the sum of the stems, gitignored, used by `scripts/measure_pipeline.py`).

## Manifest format

`manifest.json` is the same `SessionManifest` shape the backend returns for uploads (`GET /api/songs/{id}` → `manifest`). It is defined in `frontend/src/manifest/types.ts` and `backend/app/models.py` and validated on both sides (`validate.test.ts`, `test_demo_manifest.py`).

```jsonc
{
  "schemaVersion": 1,
  "id": "demo-lantern-hollow",
  "title": "Lantern Hollow",
  "source": "demo",                 // "demo" | "upload"
  "durationSec": 79.642857,
  "sampleRate": 44100,
  "tempoBpm": 84.0,                 // or null
  "key": { "tonic": 9, "mode": "minor", "label": "A minor", "confidence": 1.0 },  // or null
  "beats": [0.0, 0.714286, ...],    // seconds, strictly increasing
  "chords": [                       // ordered, non-overlapping
    { "start": 0.0, "end": 2.857143, "label": "Am", "root": 9, "quality": "min",
      "pitchClasses": [9, 0, 4], "confidence": 1.0 },
    { "start": 77.142857, "end": 79.642857, "label": "N", "root": null, "quality": null,
      "pitchClasses": [], "confidence": 1.0 }
  ],
  "stems": [
    { "id": "keys", "name": "Keys (electric piano)", "kind": "keys", "url": "keys.flac", "peaks": [0.0, 0.12, ...] }
  ],
  "peaksPerSecond": 50,             // peaks = max |sample| per 1/50 s bucket, 0..1
  "analysisVersion": "ground-truth (synthesised by scripts/generate_demo.py)",
  "separationModel": null,
  "warnings": []
}
```

Rules the validators enforce: `pitchClasses` must equal the triad of `root` + `quality` (major = root, +4, +7; minor = root, +3, +7); `"N"` has no root, quality or pitch classes; `kind` is one of `drums bass other vocals keys lead piano guitar`; stem ids are unique. Chords with `confidence < 0.5` are shown as uncertain and never become checkpoints.

## Dropping in your own stems (e.g. exported from FL Studio)

No code changes are needed:

1. Export each instrument as its own file from the **same start point** (bar 1, beat 1) and the **same length** (FL Studio: *File → Export → WAV*, with *Split mixer tracks* enabled). Use 44.1 or 48 kHz.
2. Convert to FLAC so they stay sample-accurate in the browser (MP3 adds encoder padding that shifts audio against the chords):
   ```powershell
   ffmpeg -i drums.wav -c:a flac drums.flac
   ```
3. Put the FLACs in `frontend/public/demo/` (or a copy of that folder) and write `manifest.json` by hand or from your DAW's markers: the chord list with start/end in seconds, the beat times (for a fixed tempo: `i * 60 / bpm`), `tempoBpm`, and one `stems` entry per file with `url` relative to the manifest.
4. Peaks are optional for playback but drawn as waveforms. Compute them with the same helper the backend uses:
   ```powershell
   uv run --directory backend python -c "from app.audio_io import read_audio, peaks; import json,sys; a,sr=read_audio(__import__('pathlib').Path(sys.argv[1])); print(json.dumps(peaks(a,sr,50)))" ..\frontend\public\demo\drums.flac
   ```
5. Run `npm run verify`. `test_demo_manifest.py` checks the manifest and that the stems are sample-aligned. Some of its assertions are specific to the generated demo (60–90 s, 70–95 BPM, the four stem ids), so relax them if your song differs.
