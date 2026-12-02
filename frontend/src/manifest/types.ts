// Session manifest: the single data shape shared by the built-in demo and the backend's
// GET /api/songs/{id} response (field `manifest`). Mirrors backend/app/models.py.

export const MANIFEST_SCHEMA_VERSION = 1;

export type StemKind = 'drums' | 'bass' | 'other' | 'vocals' | 'keys' | 'lead' | 'piano' | 'guitar';

export interface StemInfo {
  /** Stable id, used in URLs and mixer state, e.g. "drums". */
  id: string;
  /** Human label shown in the mixer, e.g. "Other (keys, guitars)". */
  name: string;
  kind: StemKind;
  /** URL relative to the manifest location (demo) or absolute API path (backend). */
  url: string;
  /** Peak envelope (max |sample| per bucket, 0..1) at `peaksPerSecond` buckets per second. */
  peaks: number[];
}

export interface ChordSegment {
  start: number;
  end: number;
  /** "Am", "F", ... or "N" for no chord. */
  label: string;
  /** Root pitch class 0..11, null for "N". */
  root: number | null;
  quality: 'maj' | 'min' | null;
  /** Pitch classes of the chord (empty for "N"). */
  pitchClasses: number[];
  /** 0..1. Ground truth is 1. */
  confidence: number;
}

export interface KeyEstimate {
  tonic: number;
  mode: 'major' | 'minor';
  label: string;
  confidence: number;
}

export interface SessionManifest {
  schemaVersion: number;
  id: string;
  title: string;
  /** "demo" = prepared demonstration bundled with the app; "upload" = analysed by the backend. */
  source: 'demo' | 'upload';
  durationSec: number;
  sampleRate: number;
  tempoBpm: number | null;
  key: KeyEstimate | null;
  beats: number[];
  chords: ChordSegment[];
  stems: StemInfo[];
  peaksPerSecond: number;
  analysisVersion: string;
  separationModel: string | null;
  /** Honest caveats about the analysis, shown in the UI. */
  warnings: string[];
}
