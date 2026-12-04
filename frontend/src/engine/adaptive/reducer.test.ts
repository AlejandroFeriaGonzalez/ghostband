import { describe, expect, it } from 'vitest';
import { AM, BEATS, C, F, G, Harness, PROGRESSION, seg } from './testkit';

describe('adaptive reducer: hero flow', () => {
  it('first chord: pressing play waits at once; playing it counts the band in', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.play();
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.band.playing).toBe(false);
    h.advance(0.5);
    expect(h.band.position).toBe(0);
    h.chord(AM);
    expect(h.state.status).toBe('CHORD_RECOGNIZED');
    h.advance(0.2);
    expect(h.band.playing).toBe(true);
    expect(h.effects.find((e) => e.type === 'playBand')).toMatchObject({ from: 0 });
  });

  it('chord change missed: band plays 200 ms of grace, fades, jumps back to the change and waits', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.countIn();
    h.advanceTo(2.0);
    expect(h.state.status).toBe('PLAYING');
    h.advance(0.25);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.band.playing).toBe(false);
    expect(h.band.position).toBe(2);
    const pause = h.effects.find((e) => e.type === 'pauseBand' && e.checkpointIndex === 1);
    expect(pause).toMatchObject({ fadeOutSec: 0.03 });
  });

  it('wrong chord keeps waiting; right chord resumes from the exact change', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.countIn();
    h.advanceTo(2.3);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    h.chord(G);
    expect(h.state.liveMatch).toBe('incorrect');
    h.advance(1);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.band.position).toBe(2);
    h.releaseAll();
    h.advance(0.5);
    h.chord(F);
    expect(h.state.status).toBe('CHORD_RECOGNIZED');
    const before = h.effects.length;
    h.advance(0.3);
    const resume = h.effects.slice(before).find((e) => e.type === 'playBand');
    expect(resume).toEqual({ type: 'playBand', from: 2, fadeInSec: 0.06 });
    expect(h.state.outcomes[1]).toBe('afterWait');
  });

  it('playing in time inside the window never stops the band', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.countIn();
    for (const [t, chord] of [
      [2, F],
      [4, C],
      [6, G],
    ] as const) {
      h.advanceTo(t - 0.1);
      h.chord([...chord]);
      h.advance(0.05);
      h.releaseAll();
    }
    h.advanceTo(7.9);
    expect(h.effects.filter((e) => e.type === 'pauseBand')).toHaveLength(0);
    expect(h.state.stats.onTime).toBe(3);
  });

  it('a chord played before the window opens does not count (must be re-struck)', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.countIn();
    h.advanceTo(1.2); // window for F opens at 1.5
    h.chord(F); // held through the change
    h.advanceTo(2.0);
    h.advance(0.25);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
  });
});

describe('adaptive reducer: edge cases', () => {
  it('held notes across a change: holding Am then releasing A while adding F works', () => {
    // Am -> F share A and C. Holding A C E, the E is foreign to F.
    const h = new Harness(PROGRESSION, BEATS);
    h.play();
    h.chord(AM);
    h.advanceTo(2.3);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    h.chord([53]); // add F; E still held -> incorrect
    expect(h.state.liveMatch).toBe('incorrect');
    h.release([64]); // let go of E -> F A C held, F is fresh
    expect(h.state.status).toBe('CHORD_RECOGNIZED');
  });

  it('consecutive chords sharing notes: stale shared notes alone never resolve', () => {
    const chords = [seg(0, 2, 'C', 0, 'maj'), seg(2, 4, 'Am', 9, 'min'), seg(4, 6, 'C', 0, 'maj')];
    const h = new Harness(chords, BEATS);
    h.play();
    h.chord(C);
    h.advance(0.2);
    h.release([55]); // keep C and E held (shared with Am)
    h.advanceTo(2.3);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.state.liveMatch).toBe('none');
    h.chord([57]); // fresh A completes Am
    expect(h.state.status).toBe('CHORD_RECOGNIZED');
  });

  it('the same chord returning after a gap is waited for again', () => {
    const chords = [seg(0, 2, 'Am', 9, 'min'), seg(2, 3, 'N', null, null), seg(3, 5, 'Am', 9, 'min')];
    const h = new Harness(chords, BEATS);
    h.play();
    h.chord(AM);
    h.advanceTo(3.3);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.state.position).toBe(3);
    h.releaseAll();
    h.chord(AM);
    expect(h.state.status).toBe('CHORD_RECOGNIZED');
  });

  it('seeking while waiting drops evidence and recomputes the next checkpoint', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.countIn();
    h.advanceTo(2.3);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    h.send({ type: 'seek', position: 4.5, at: h.now });
    expect(h.state.status).toBe('PLAYING');
    expect(h.state.recent).toHaveLength(0);
    expect(h.state.checkpoints[h.state.cpIndex]!.label).toBe('G');
    h.send({ type: 'seek', position: 4, at: h.now });
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.band.position).toBe(4);
  });

  it('manual pause while waiting, then play, waits again at the same checkpoint', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.countIn();
    h.advanceTo(2.3);
    h.send({ type: 'pause', at: h.now });
    expect(h.state.status).toBe('PAUSED');
    h.advance(1);
    h.play();
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.band.playing).toBe(false);
    h.chord(F);
    expect(h.state.status).toBe('CHORD_RECOGNIZED');
  });

  it('MIDI disconnect while waiting: keeps waiting, shows a hint, other input still works', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.countIn();
    h.advanceTo(2.3);
    h.chord([53, 57]);
    h.send({ type: 'inputDisconnected', at: h.now });
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.state.inputHint).toMatch(/disconnected/i);
    expect(Object.keys(h.state.held)).toHaveLength(0);
    h.advance(0.5);
    h.chord(F); // on-screen keys feed the same event path
    expect(h.state.status).toBe('CHORD_RECOGNIZED');
  });

  it('skip while waiting resumes from the change; skip while playing prevents the wait', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.play();
    h.send({ type: 'skip', at: h.now });
    expect(h.state.status).toBe('RESUMING');
    expect(h.band.playing).toBe(true);
    expect(h.band.position).toBe(0);
    h.advanceTo(1.0);
    h.send({ type: 'skip', at: h.now }); // skips F ahead of time
    h.advanceTo(2.5);
    expect(h.state.status).toBe('PLAYING');
    expect(h.state.outcomes.slice(0, 2)).toEqual(['skipped', 'skipped']);
  });

  it('switching to Learn while waiting resumes the band; Learn never pauses', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.countIn();
    h.advanceTo(2.3);
    h.send({ type: 'setMode', mode: 'learn', at: h.now });
    expect(h.state.status).toBe('RESUMING');
    expect(h.band.position).toBe(2);
    h.advance(6.5);
    expect(h.state.status).toBe('COMPLETED');
    expect(h.effects.filter((e) => e.type === 'pauseBand')).toHaveLength(1);
    expect(h.state.outcomes.slice(1)).toEqual(['missed', 'missed', 'missed']);
  });

  it('switching to Adaptive mid-song starts waiting at the next change', () => {
    const h = new Harness(PROGRESSION, BEATS, 'jam');
    h.play();
    expect(h.state.status).toBe('PLAYING');
    h.advanceTo(2.5);
    h.send({ type: 'setMode', mode: 'adaptive', at: h.now });
    h.advanceTo(4.0);
    h.advance(0.25);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.band.position).toBe(4);
  });

  it('Learn: hit, incomplete and wrong feedback per chord', () => {
    const h = new Harness(PROGRESSION, BEATS, 'learn');
    h.countIn();
    h.advanceTo(2.1);
    h.chord([53, 57]); // incomplete F
    h.advance(0.1);
    h.releaseAll();
    h.advanceTo(4.1);
    h.chord([50, 54]); // wrong for C
    h.advance(0.1);
    h.releaseAll();
    h.advance(4.5);
    expect(h.state.status).toBe('COMPLETED');
    expect(h.state.outcomes).toEqual(['onTime', 'incomplete', 'wrong', 'missed']);
    expect(h.effects.filter((e) => e.type === 'pauseBand')).toHaveLength(0);
  });

  it('end of song completes; play again restarts from the top', () => {
    const h = new Harness(PROGRESSION, BEATS, 'jam');
    h.play();
    h.advance(8.5);
    expect(h.state.status).toBe('COMPLETED');
    h.play();
    expect(h.state.status).toBe('PLAYING');
    expect(h.band.position).toBe(0);
  });

  it('note-on with velocity 0 is a note-off', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.chord([60]);
    h.send({ type: 'noteOn', midi: 60, velocity: 0, at: h.now });
    expect(h.state.held).toEqual({});
  });
});

describe('adaptive reducer: relaxed matching', () => {
  const ROOT_AND_THIRD_OF_AM = [57, 60];

  it('setRelaxed only changes the matcher config and emits no effects', () => {
    const h = new Harness(PROGRESSION, BEATS);
    expect(h.state.config.relaxed).toBe(false);
    const before = h.state;
    const fx = h.send({ type: 'setRelaxed', relaxed: true, at: h.now });
    expect(fx).toEqual([]);
    expect(h.state.config.relaxed).toBe(true);
    expect(h.state.status).toBe(before.status);
    expect(before.config.relaxed).toBe(false); // the input state is not mutated
  });

  it('strict: root + third keeps the band waiting; relaxed: root + third resumes it', () => {
    const strict = new Harness(PROGRESSION, BEATS);
    strict.play();
    strict.chord(ROOT_AND_THIRD_OF_AM);
    strict.advance(0.5);
    expect(strict.state.liveMatch).toBe('incomplete');
    expect(strict.state.status).toBe('WAITING_FOR_CHORD');

    const relaxed = new Harness(PROGRESSION, BEATS);
    relaxed.send({ type: 'setRelaxed', relaxed: true, at: relaxed.now });
    relaxed.play();
    relaxed.chord(ROOT_AND_THIRD_OF_AM);
    expect(relaxed.state.status).toBe('CHORD_RECOGNIZED');
    relaxed.advance(0.3);
    expect(relaxed.band.playing).toBe(true);
  });

  it('turning relaxed on while waiting with root + third held is picked up on the next tick; turning it off again is strict', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.play();
    h.chord(ROOT_AND_THIRD_OF_AM);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    h.send({ type: 'setRelaxed', relaxed: true, at: h.now });
    h.advance(0.01);
    expect(h.state.status).toBe('CHORD_RECOGNIZED');

    const g = new Harness(PROGRESSION, BEATS, 'adaptive', { relaxed: true });
    g.send({ type: 'setRelaxed', relaxed: false, at: g.now });
    g.play();
    g.chord(ROOT_AND_THIRD_OF_AM);
    g.advance(0.5);
    expect(g.state.status).toBe('WAITING_FOR_CHORD');
  });
});

describe('adaptive reducer: practice loop', () => {
  it('wraps to the loop start without stopping, re-arms its checkpoints, and never waits at the loop end', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.countIn();
    // Loop F..C (2 s - 6 s), starting one beat early so the F window is open at the wrap.
    h.send({ type: 'setLoop', loop: { start: 1.5, end: 6 }, at: h.now });
    for (const [t, chord] of [[2, F], [4, C]] as const) {
      h.advanceTo(t - 0.1);
      h.chord([...chord]);
      h.advance(0.05);
      h.releaseAll();
    }
    h.advanceTo(5.99);
    h.advance(0.05);
    expect(h.band.playing).toBe(true);
    expect(h.band.position).toBeLessThan(2);
    expect(h.state.outcomes[1]).toBeNull(); // re-armed for the next pass
    expect(h.state.stats.onTime).toBe(2); // F and C in time (Am was the count-in: afterWait)
    // Second pass: miss F and the band waits at 2.0 as usual.
    h.advanceTo(2.25);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.band.position).toBe(2);
    expect(h.effects.filter((e) => e.type === 'pauseBand' && e.checkpointIndex === 3)).toHaveLength(0);
  });

  it('clearing the loop lets the song continue', () => {
    const h = new Harness(PROGRESSION, BEATS, 'jam');
    h.play();
    h.send({ type: 'setLoop', loop: { start: 0, end: 2 }, at: h.now });
    h.advance(2.5);
    expect(h.band.position).toBeLessThan(1);
    h.send({ type: 'setLoop', loop: null, at: h.now });
    h.advance(2.5);
    expect(h.band.position).toBeGreaterThan(2.5);
  });
});
describe('adaptive reducer: practice loop edge cases (engine review)', () => {
  it('a loop that ends at the song end wraps instead of completing', () => {
    const h = new Harness(PROGRESSION, BEATS, 'jam');
    h.play();
    h.send({ type: 'setLoop', loop: { start: 6, end: 8 }, at: h.now });
    h.advance(9);
    expect(h.state.status).not.toBe('COMPLETED');
    expect(h.band.playing).toBe(true);
    expect(h.band.position).toBeLessThan(8);
    expect(h.band.position).toBeGreaterThanOrEqual(6);
  });

  it('seeking past the loop end leaves the loop alone instead of jumping back', () => {
    const h = new Harness(PROGRESSION, BEATS, 'jam');
    h.play();
    h.send({ type: 'setLoop', loop: { start: 0, end: 3 }, at: h.now });
    h.advance(0.5);
    h.send({ type: 'seek', position: 5, at: h.now });
    h.advance(0.5);
    expect(h.band.position).toBeGreaterThan(5);
  });

  it('the chord right after the loop end is neither hit nor waited for inside the loop', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.countIn();
    h.send({ type: 'setLoop', loop: { start: 0, end: 2 }, at: h.now });
    h.advanceTo(1.7); // inside F's window (opens at 1.5), still inside the loop
    h.chord(F);
    expect(h.state.outcomes[1]).toBeNull();
    h.releaseAll();
  });

  it('after a wrap the status settles to PLAYING (never stuck in RESUMING)', () => {
    const h = new Harness(PROGRESSION, BEATS, 'jam');
    h.play();
    h.send({ type: 'setLoop', loop: { start: 0.5, end: 2 }, at: h.now });
    h.advance(1.7);
    h.advance(0.3);
    expect(h.state.status).toBe('PLAYING');
  });

  it('a loop request outside the song is rejected instead of producing an empty loop', () => {
    const h = new Harness(PROGRESSION, BEATS, 'jam');
    h.send({ type: 'setLoop', loop: { start: 9, end: 10 }, at: h.now });
    expect(h.state.loop).toBeNull();
  });
});
describe('adaptive reducer: drums (any-hit matching)', () => {
  it('any freshly struck note brings the band back; held notes from before the window do not', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.send({ type: 'setMatchMode', matchMode: 'anyHit', at: h.now });
    h.play();
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    h.chord([38]); // a snare hit, nowhere near Am
    expect(h.state.status).toBe('CHORD_RECOGNIZED');
    h.advance(0.25);
    h.chord([36]); // kick held from here on, before F's window opens at 1.5
    h.advanceTo(2.3);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    h.chord([42]);
    expect(h.state.status).toBe('CHORD_RECOGNIZED');
  });

  it('a hit inside the window keeps the band playing in Adaptive', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.send({ type: 'setMatchMode', matchMode: 'anyHit', at: h.now });
    h.countIn();
    h.advanceTo(1.8);
    h.chord([36]);
    h.advance(0.05);
    h.releaseAll();
    h.advanceTo(2.5);
    expect(h.state.status).toBe('PLAYING');
    expect(h.state.outcomes[1]).toBe('onTime');
  });

  it('switching to any-hit while waiting recognises a hit already in the evidence window', () => {
    const h = new Harness(PROGRESSION, BEATS);
    h.play();
    h.chord([62]); // wrong for Am
    expect(h.state.liveMatch).toBe('incorrect');
    h.send({ type: 'setMatchMode', matchMode: 'anyHit', at: h.now });
    expect(h.state.status).toBe('CHORD_RECOGNIZED');
  });
});
describe('adaptive reducer: one strike resolves at most one checkpoint (engine review)', () => {
  const fast = [seg(0, 0.5, 'Am', 9, 'min'), seg(0.5, 1, 'F', 5, 'maj'), seg(1, 1.5, 'C', 0, 'maj'), seg(1.5, 3, 'G', 7, 'maj')];
  const beats = Array.from({ length: 13 }, (_, i) => i * 0.5);

  it('any-hit: a hit just after a change does not also clear the next, close change', () => {
    const h = new Harness(fast, beats);
    h.send({ type: 'setMatchMode', matchMode: 'anyHit', at: h.now });
    h.play();
    h.chord([38]);
    h.advance(0.25);
    h.releaseAll();
    h.advanceTo(0.55);
    h.chord([38]);
    h.advance(0.02);
    h.releaseAll();
    h.advanceTo(1.25);
    expect(h.state.outcomes.slice(0, 3)).toEqual(['afterWait', 'onTime', null]);
    expect(h.state.status).toBe('WAITING_FOR_CHORD');
    expect(h.band.position).toBe(1);
  });

});