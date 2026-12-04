import { describe, expect, it } from 'vitest';
import { DRUM_MAP, drumFor } from './drums';

describe('drum map', () => {
  it('maps every pitch class to one drum, the same in every octave', () => {
    expect(DRUM_MAP).toHaveLength(12);
    for (let pc = 0; pc < 12; pc++) for (const oct of [2, 3, 4, 5]) expect(drumFor(12 * oct + pc)).toBe(DRUM_MAP[pc]);
  });
  it('C is the kick, D the snare, F# the closed hat and B the crash', () => {
    expect(drumFor(60)).toBe('kick');
    expect(drumFor(62)).toBe('snare');
    expect(drumFor(66)).toBe('hatClosed');
    expect(drumFor(71)).toBe('crash');
  });
});
