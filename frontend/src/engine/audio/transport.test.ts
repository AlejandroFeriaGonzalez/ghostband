import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  hasEnded,
  initialTransport,
  pauseAt,
  positionAt,
  seekTo,
  startAt,
  stopAt,
  type TransportState,
} from './transport';
import { effectiveGains, volumeToGain } from './mixing';

const time = fc.double({ min: 0, max: 10_000, noNaN: true });
const dur = fc.double({ min: 0.5, max: 600, noNaN: true });
const anyT = fc.double({ min: -1_000, max: 2_000, noNaN: true });
const look = fc.double({ min: 0, max: 0.2, noNaN: true });

describe('transport (unit)', () => {
  it('starts paused at 0', () => {
    const s = initialTransport(10);
    expect(positionAt(s, 123)).toBe(0);
    expect(s.playing).toBe(false);
  });

  it('advances with the context clock after the lookahead', () => {
    const s = startAt(initialTransport(10), 5, 2, 0.03);
    expect(positionAt(s, 5)).toBe(2); // inside lookahead: holds at `from`
    expect(positionAt(s, 5.03)).toBe(2);
    expect(positionAt(s, 6.03)).toBeCloseTo(3, 9);
    expect(positionAt(s, 100)).toBe(10); // clamped at duration
    expect(hasEnded(s, 100)).toBe(true);
    expect(hasEnded(s, 6)).toBe(false);
  });

  it('pause freezes the position read at call time; stop rewinds', () => {
    const s = pauseAt(startAt(initialTransport(10), 0, 1, 0), 2.5);
    expect(s.playing).toBe(false);
    expect(positionAt(s, 50)).toBeCloseTo(3.5, 9);
    expect(positionAt(stopAt(s), 50)).toBe(0);
  });

  it('seek clamps and keeps play state', () => {
    expect(seekTo(initialTransport(10), 0, 42).offset).toBe(10);
    expect(seekTo(initialTransport(10), 0, -3).offset).toBe(0);
    const playing = seekTo(startAt(initialTransport(10), 0, 0, 0), 4, 7, 0.03);
    expect(playing.playing).toBe(true);
    expect(positionAt(playing, 5.03)).toBeCloseTo(8, 9);
  });
});

describe('transport (properties)', () => {
  it('position is monotonic non-decreasing while playing', () => {
    fc.assert(
      fc.property(dur, time, anyT, look, time, time, (d, now, from, la, a, b) => {
        const s = startAt(initialTransport(d), now, from, la);
        const [t1, t2] = a <= b ? [now + a, now + b] : [now + b, now + a];
        expect(positionAt(s, t2)).toBeGreaterThanOrEqual(positionAt(s, t1));
      }),
    );
  });

  it('pause freezes the position', () => {
    fc.assert(
      fc.property(dur, time, anyT, look, time, time, (d, now, from, la, dt, later) => {
        const playing = startAt(initialTransport(d), now, from, la);
        const paused = pauseAt(playing, now + dt);
        expect(paused.playing).toBe(false);
        expect(positionAt(paused, now + dt + later)).toBe(positionAt(playing, now + dt));
      }),
    );
  });

  it('seek clamps to [0, duration] whether playing or paused', () => {
    fc.assert(
      fc.property(dur, time, anyT, fc.boolean(), look, (d, now, t, playing, la) => {
        const base = playing ? startAt(initialTransport(d), 0, 0, 0) : initialTransport(d);
        const s = seekTo(base, now, t, la);
        const p = positionAt(s, now + la);
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThanOrEqual(d);
        expect(p).toBe(Math.min(d, Math.max(0, t)));
      }),
    );
  });

  it('positionAt(startAt(from), when) === clamped from', () => {
    fc.assert(
      fc.property(dur, time, anyT, look, (d, now, from, la) => {
        const s: TransportState = startAt(initialTransport(d), now, from, la);
        expect(positionAt(s, s.startedAt)).toBe(Math.min(d, Math.max(0, from)));
      }),
    );
  });
});

describe('mixing', () => {
  const t = (id: string, volume = 1, muted = false, solo = false) => ({ id, volume, muted, solo });

  it('uses a squared perceptual curve, clamped', () => {
    expect(volumeToGain(0.5)).toBeCloseTo(0.25, 9);
    expect(volumeToGain(1)).toBe(1);
    expect(volumeToGain(2)).toBe(1);
    expect(volumeToGain(-1)).toBe(0);
    expect(volumeToGain(Number.NaN)).toBe(0);
  });

  it('mutes muted tracks when nothing is soloed', () => {
    expect(effectiveGains([t('a'), t('b', 0.5, true)])).toEqual({ a: 1, b: 0 });
  });

  it('only soloed tracks are audible when any track is soloed', () => {
    expect(effectiveGains([t('a', 1, false, true), t('b'), t('c', 0.5, false, true)])).toEqual({ a: 1, b: 0, c: 0.25 });
  });

  it('solo beats mute', () => {
    expect(effectiveGains([t('keys', 1, true, true), t('bass')])).toEqual({ keys: 1, bass: 0 });
  });

  it('gains are always within [0, 1]', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ volume: fc.double({ noNaN: false }), muted: fc.boolean(), solo: fc.boolean() }), { maxLength: 8 }),
        (rows) => {
          const tracks = rows.map((r, i) => ({ id: `t${i}`, ...r }));
          const g = effectiveGains(tracks);
          for (const tr of tracks) {
            const v = g[tr.id];
            expect(v).toBeGreaterThanOrEqual(0);
            expect(v).toBeLessThanOrEqual(1);
          }
        },
      ),
    );
  });
});
