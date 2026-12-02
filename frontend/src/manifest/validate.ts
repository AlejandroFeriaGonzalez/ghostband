import { MANIFEST_SCHEMA_VERSION, type ChordSegment, type SessionManifest } from './types';
import { triadPitchClasses } from '../music/theory';

const STEM_KINDS = new Set(['drums', 'bass', 'other', 'vocals', 'keys', 'lead', 'piano', 'guitar']);

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Checks one chord segment's label/root/quality/pitchClasses agree with each other. */
export function chordSegmentErrors(c: ChordSegment, i: number): string[] {
  const errs: string[] = [];
  if (!isNum(c.start) || !isNum(c.end) || c.end <= c.start) errs.push(`chords[${i}]: end must be > start`);
  if (!isNum(c.confidence) || c.confidence < 0 || c.confidence > 1) errs.push(`chords[${i}]: confidence out of 0..1`);
  if (c.label === 'N') {
    if (c.root !== null || c.quality !== null || c.pitchClasses.length !== 0) errs.push(`chords[${i}]: "N" must have no root/quality/pitchClasses`);
    return errs;
  }
  if (c.root === null || c.quality === null || !Number.isInteger(c.root) || c.root < 0 || c.root > 11) {
    errs.push(`chords[${i}]: label ${c.label} needs root 0..11 and quality`);
    return errs;
  }
  const expected = triadPitchClasses(c.root, c.quality).slice().sort((a, b) => a - b);
  const got = [...c.pitchClasses].sort((a, b) => a - b);
  if (expected.join(',') !== got.join(',')) errs.push(`chords[${i}]: pitchClasses ${got} do not match ${c.label}`);
  return errs;
}

/** Returns a list of problems; empty means the manifest is usable. */
export function validateManifest(m: unknown): string[] {
  const errs: string[] = [];
  if (typeof m !== 'object' || m === null) return ['manifest is not an object'];
  const s = m as SessionManifest;
  if (s.schemaVersion !== MANIFEST_SCHEMA_VERSION) errs.push(`schemaVersion must be ${MANIFEST_SCHEMA_VERSION}`);
  if (typeof s.id !== 'string' || !s.id) errs.push('id missing');
  if (typeof s.title !== 'string') errs.push('title missing');
  if (s.source !== 'demo' && s.source !== 'upload') errs.push('source must be demo|upload');
  if (!isNum(s.durationSec) || s.durationSec <= 0) errs.push('durationSec must be > 0');
  if (!isNum(s.sampleRate) || s.sampleRate <= 0) errs.push('sampleRate must be > 0');
  if (s.tempoBpm !== null && !isNum(s.tempoBpm)) errs.push('tempoBpm must be number|null');
  if (!isNum(s.peaksPerSecond) || s.peaksPerSecond <= 0) errs.push('peaksPerSecond must be > 0');
  if (!Array.isArray(s.beats)) errs.push('beats must be an array');
  else
    for (let i = 1; i < s.beats.length; i++)
      if (!(s.beats[i]! > s.beats[i - 1]!)) {
        errs.push(`beats must be strictly increasing (index ${i})`);
        break;
      }
  if (!Array.isArray(s.chords)) errs.push('chords must be an array');
  else {
    s.chords.forEach((c, i) => errs.push(...chordSegmentErrors(c, i)));
    for (let i = 1; i < s.chords.length; i++)
      if (s.chords[i]!.start < s.chords[i - 1]!.end - 1e-6) errs.push(`chords[${i}] overlaps previous segment`);
  }
  if (!Array.isArray(s.stems) || s.stems.length === 0) errs.push('stems must be a non-empty array');
  else {
    const ids = new Set<string>();
    s.stems.forEach((st, i) => {
      if (!st.id || ids.has(st.id)) errs.push(`stems[${i}]: id missing or duplicate`);
      ids.add(st.id);
      if (!STEM_KINDS.has(st.kind)) errs.push(`stems[${i}]: unknown kind ${st.kind}`);
      if (typeof st.url !== 'string' || !st.url) errs.push(`stems[${i}]: url missing`);
      if (!Array.isArray(st.peaks)) errs.push(`stems[${i}]: peaks must be an array`);
    });
  }
  if (!Array.isArray(s.warnings)) errs.push('warnings must be an array');
  return errs;
}
