import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { collectEvidence, matchChord, type ChordTarget, type EvidenceNote } from './matcher';

const Am: ChordTarget = { root: 9, third: 0, fifth: 4 };
const opts = { windowOpenedAt: 10, relaxed: false };
const notes = (midis: number[], at = 10.1): EvidenceNote[] => midis.map((midi) => ({ midi, struckAt: at }));

describe('matchChord (examples)', () => {
  it('root position triad is correct', () => {
    expect(matchChord(Am, notes([57, 60, 64]), opts)).toBe('correct');
  });
  it('inversion in another octave is correct', () => {
    expect(matchChord(Am, notes([72, 76, 81]), opts)).toBe('correct');
  });
  it('two of three notes is incomplete', () => {
    expect(matchChord(Am, notes([57, 60]), opts)).toBe('incomplete');
  });
  it('a foreign pitch class is incorrect even with the full triad', () => {
    expect(matchChord(Am, notes([57, 60, 64, 67]), opts)).toBe('incorrect');
  });
  it('no notes is none', () => {
    expect(matchChord(Am, [], opts)).toBe('none');
  });
  it('stale notes (all struck before the window opened) are none', () => {
    expect(matchChord(Am, notes([57, 60, 64], 9.0), opts)).toBe('none');
  });
  it('one fresh note plus held stale notes can complete the chord', () => {
    const ev = [...notes([57, 60], 9.0), ...notes([64], 10.2)];
    expect(matchChord(Am, ev, opts)).toBe('correct');
  });
  it('relaxed mode accepts root + third', () => {
    expect(matchChord(Am, notes([57, 60]), { ...opts, relaxed: true })).toBe('correct');
    expect(matchChord(Am, notes([57, 64]), { ...opts, relaxed: true })).toBe('incomplete');
  });
});

describe('collectEvidence', () => {
  it('includes held notes and notes struck within the evidence window', () => {
    const ev = collectEvidence({ 57: 1.0 }, [{ midi: 60, struckAt: 1.7 }, { midi: 64, struckAt: 1.2 }], 2.0, 0.4);
    expect(ev.map((n) => n.midi).sort()).toEqual([57, 60]);
  });
  it('keeps the latest strike time for a repeated note', () => {
    const ev = collectEvidence({ 57: 1.0 }, [{ midi: 57, struckAt: 1.9 }], 2.0, 0.4);
    expect(ev).toEqual([{ midi: 57, struckAt: 1.9 }]);
  });
});

// ---- Properties (derived from .kiro/specs/adaptive-engine/requirements.md, R2) ----
const pcArb = fc.integer({ min: 0, max: 11 });
const qualityArb = fc.constantFrom<'maj' | 'min'>('maj', 'min');
const targetArb = fc.tuple(pcArb, qualityArb).map(([root, q]): ChordTarget => ({
  root,
  third: (root + (q === 'maj' ? 4 : 3)) % 12,
  fifth: (root + 7) % 12,
}));
/** A playable voicing: some subset of the target's pitch classes placed in arbitrary octaves, with duplicates. */
const evidenceArb = (target: ChordTarget) =>
  fc
    .array(fc.tuple(fc.constantFrom(target.root, target.third, target.fifth), fc.integer({ min: 2, max: 7 })), {
      minLength: 1,
      maxLength: 8,
    })
    .map((xs) => xs.map(([pc, oct]) => 12 * oct + pc));

describe('matchChord (properties)', () => {
  it('P1: result is unchanged by octave shifts of any note', () => {
    fc.assert(
      fc.property(
        targetArb.chain((t) => fc.tuple(fc.constant(t), evidenceArb(t), fc.array(fc.integer({ min: -2, max: 2 }), { minLength: 8, maxLength: 8 }))),
        ([t, midis, shifts]) => {
          const a = matchChord(t, notes(midis), opts);
          const shifted = midis.map((m, i) => m + 12 * shifts[i]!);
          expect(matchChord(t, notes(shifted), opts)).toBe(a);
        },
      ),
    );
  });

  it('P2: result is unchanged by note order (inversions) and duplicated notes', () => {
    fc.assert(
      fc.property(
        targetArb.chain((t) => fc.tuple(fc.constant(t), evidenceArb(t))),
        fc.integer({ min: 0, max: 7 }),
        ([t, midis], dupIdx) => {
          const a = matchChord(t, notes(midis), opts);
          const reversed = [...midis].reverse();
          const dup = [...midis, midis[dupIdx % midis.length]! + 12];
          expect(matchChord(t, notes(reversed), opts)).toBe(a);
          expect(matchChord(t, notes(dup), opts)).toBe(a);
        },
      ),
    );
  });

  it('P3: evidence containing a foreign pitch class is never correct', () => {
    fc.assert(
      fc.property(
        targetArb.chain((t) => fc.tuple(fc.constant(t), evidenceArb(t))),
        pcArb,
        fc.integer({ min: 2, max: 7 }),
        fc.boolean(),
        ([t, midis], foreign, oct, relaxed) => {
          fc.pre(![t.root, t.third, t.fifth].includes(foreign));
          const r = matchChord(t, notes([...midis, 12 * oct + foreign]), { ...opts, relaxed });
          expect(r).toBe('incorrect');
        },
      ),
    );
  });

  it('P4: any voicing covering all three pitch classes (and nothing else) is correct', () => {
    fc.assert(
      fc.property(targetArb, fc.array(fc.integer({ min: 2, max: 7 }), { minLength: 3, maxLength: 3 }), (t, octs) => {
        const midis = [t.root, t.third, t.fifth].map((pc, i) => 12 * octs[i]! + pc);
        expect(matchChord(t, notes(midis), opts)).toBe('correct');
      }),
    );
  });

  it('P5: with no note struck after the window opened, the result is none', () => {
    fc.assert(
      fc.property(
        targetArb.chain((t) => fc.tuple(fc.constant(t), evidenceArb(t))),
        fc.double({ min: 0, max: 9.99, noNaN: true }),
        ([t, midis], at) => {
          expect(matchChord(t, notes(midis, at), opts)).toBe('none');
        },
      ),
    );
  });
});
