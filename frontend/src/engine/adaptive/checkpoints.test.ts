import { describe, expect, it } from 'vitest';
import { buildCheckpoints, type ChordSegmentLike } from './checkpoints';

const seg = (start: number, end: number, label: string, root: number | null, quality: 'maj' | 'min' | null, confidence = 1): ChordSegmentLike => ({
  start,
  end,
  label,
  root,
  quality,
  confidence,
});
const beats = Array.from({ length: 40 }, (_, i) => i * 0.5);

describe('buildCheckpoints', () => {
  it('creates one checkpoint per chord change with a window one beat early', () => {
    const cps = buildCheckpoints([seg(0, 2, 'Am', 9, 'min'), seg(2, 4, 'F', 5, 'maj'), seg(4, 6, 'C', 0, 'maj')], beats);
    expect(cps.map((c) => [c.label, c.time, c.windowStart])).toEqual([
      ['Am', 0, -0.5],
      ['F', 2, 1.5],
      ['C', 4, 3.5],
    ]);
  });

  it('repeated identical chords are not a new checkpoint', () => {
    const cps = buildCheckpoints([seg(0, 2, 'Am', 9, 'min'), seg(2, 4, 'Am', 9, 'min'), seg(4, 6, 'F', 5, 'maj')], beats);
    expect(cps.map((c) => c.time)).toEqual([0, 4]);
  });

  it('the same chord returning after an unsupported gap is a checkpoint again', () => {
    const cps = buildCheckpoints([seg(0, 2, 'Am', 9, 'min'), seg(2, 4, 'N', null, null), seg(4, 6, 'Am', 9, 'min')], beats);
    expect(cps.map((c) => c.time)).toEqual([0, 4]);
  });

  it('uncertain segments are never checkpoints, and the next confident chord follows a gap', () => {
    const cps = buildCheckpoints(
      [seg(0, 2, 'Am', 9, 'min'), seg(2, 4, 'F', 5, 'maj', 0.2), seg(4, 6, 'F', 5, 'maj', 0.9)],
      beats,
    );
    expect(cps.map((c) => [c.label, c.time])).toEqual([
      ['Am', 0],
      ['F', 4],
    ]);
  });

  it('targets carry the right pitch classes', () => {
    const [am] = buildCheckpoints([seg(0, 2, 'Am', 9, 'min')], beats);
    expect(am!.target).toEqual({ root: 9, third: 0, fifth: 4 });
  });

  it('learn judging window ends where the next window opens', () => {
    const cps = buildCheckpoints([seg(0, 2, 'Am', 9, 'min'), seg(2, 4, 'F', 5, 'maj')], beats);
    expect(cps[0]!.judgeEnd).toBe(1.5);
    expect(cps[1]!.judgeEnd).toBe(4);
  });
});
