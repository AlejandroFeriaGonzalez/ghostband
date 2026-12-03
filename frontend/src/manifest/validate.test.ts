import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { validateManifest } from './validate';
import type { SessionManifest } from './types';

const demo = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../public/demo/manifest.json'), 'utf8')) as SessionManifest;

describe('validateManifest', () => {
  it('accepts the generated demo session', () => {
    expect(validateManifest(demo)).toEqual([]);
  });

  it('rejects chords whose pitch classes do not match the label', () => {
    const bad = structuredClone(demo);
    bad.chords[0]!.pitchClasses = [0, 4, 7];
    expect(validateManifest(bad).join()).toMatch(/do not match/);
  });

  it('rejects overlapping chord segments and non-increasing beats', () => {
    const bad = structuredClone(demo);
    bad.chords[1]!.start = bad.chords[0]!.end - 0.5;
    bad.beats[3] = bad.beats[2]!;
    const errs = validateManifest(bad).join('\n');
    expect(errs).toMatch(/overlaps/);
    expect(errs).toMatch(/strictly increasing/);
  });

  it('rejects a "no chord" segment that carries pitch classes, duplicate stems and a wrong schema', () => {
    const bad = structuredClone(demo);
    const n = bad.chords.findIndex((c) => c.label === 'N');
    bad.chords[n]!.pitchClasses = [1];
    bad.stems.push({ ...bad.stems[0]! });
    bad.schemaVersion = 2;
    const errs = validateManifest(bad).join('\n');
    expect(errs).toMatch(/"N" must have no/);
    expect(errs).toMatch(/duplicate/);
    expect(errs).toMatch(/schemaVersion/);
  });

  it('rejects non-objects', () => {
    expect(validateManifest(null)).toEqual(['manifest is not an object']);
  });
});
