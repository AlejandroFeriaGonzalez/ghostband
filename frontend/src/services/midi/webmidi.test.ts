import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createWebMidiService, parseMidiMessage, type MidiAccessLike, type MidiInputLike, type NavigatorLike } from './webmidi';
import type { MidiStatus, NoteEvent } from './types';

const msg = (...bytes: number[]) => new Uint8Array(bytes);

describe('parseMidiMessage', () => {
  it('parses note-on and note-off on every channel', () => {
    for (let ch = 0; ch < 16; ch++) {
      expect(parseMidiMessage(msg(0x90 | ch, 60, 100))).toEqual({ type: 'noteOn', midi: 60, velocity: 100, channel: ch });
      expect(parseMidiMessage(msg(0x80 | ch, 60, 64))).toEqual({ type: 'noteOff', midi: 60, channel: ch });
    }
  });

  it('treats note-on with velocity 0 as note-off', () => {
    expect(parseMidiMessage(msg(0x93, 61, 0))).toEqual({ type: 'noteOff', midi: 61, channel: 3 });
  });

  it('ignores other and malformed messages', () => {
    expect(parseMidiMessage(msg(0xb0, 64, 127))).toBeNull(); // sustain CC
    expect(parseMidiMessage(msg(0xf8))).toBeNull(); // clock
    expect(parseMidiMessage(msg(0xe0, 0, 64))).toBeNull(); // pitch bend
    expect(parseMidiMessage(msg(0x90, 60))).toBeNull();
    expect(parseMidiMessage(msg(0x90, 0x80, 10))).toBeNull();
    expect(parseMidiMessage(null)).toBeNull();
  });

  it('never throws and only yields notes in 0..127', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 4 }), (bytes) => {
        const r = parseMidiMessage(bytes);
        if (r) {
          expect(r.midi).toBeGreaterThanOrEqual(0);
          expect(r.midi).toBeLessThanOrEqual(127);
          if (r.type === 'noteOn') expect(r.velocity).toBeGreaterThan(0);
        }
      }),
    );
  });
});

// ------------------------------------------------------------------ fake MIDIAccess

class FakeInput implements MidiInputLike {
  onmidimessage: MidiInputLike['onmidimessage'] = null;
  constructor(
    public id: string,
    public name: string,
    public state = 'connected',
    public manufacturer = 'Arturia',
  ) {}
  send(data: number[], timeStamp = 1234) {
    this.onmidimessage?.({ data: new Uint8Array(data), timeStamp });
  }
}

class FakeAccess implements MidiAccessLike {
  map = new Map<string, FakeInput>();
  onstatechange: MidiAccessLike['onstatechange'] = null;
  inputs = { forEach: (cb: (i: MidiInputLike) => void) => this.map.forEach((i) => cb(i)) };
  plug(i: FakeInput) {
    this.map.set(i.id, i);
    this.onstatechange?.({});
  }
  unplug(id: string, remove = false) {
    const i = this.map.get(id);
    if (!i) return;
    if (remove) this.map.delete(id);
    else i.state = 'disconnected';
    this.onstatechange?.({});
  }
}

function setup(inputs: FakeInput[] = [new FakeInput('a', 'MiniLab 3'), new FakeInput('b', 'Other')]) {
  const access = new FakeAccess();
  for (const i of inputs) access.map.set(i.id, i);
  const nav: NavigatorLike = { requestMIDIAccess: async () => access };
  const svc = createWebMidiService(nav, { now: () => 99 });
  const events: NoteEvent[] = [];
  const statuses: MidiStatus[] = [];
  svc.subscribe((e) => events.push(e));
  svc.onStatus((s) => statuses.push(s));
  return { access, svc, events, statuses, inputs };
}

describe('createWebMidiService', () => {
  it('reports unsupported when requestMIDIAccess is missing', async () => {
    const svc = createWebMidiService({});
    expect(svc.getStatus()).toEqual({ kind: 'unsupported' });
    expect(await svc.initialize()).toEqual({ kind: 'unsupported' });
    expect(createWebMidiService(undefined).getStatus().kind).toBe('unsupported');
  });

  it('reports permission denial with a message', async () => {
    const err = Object.assign(new Error('denied'), { name: 'SecurityError' });
    const svc = createWebMidiService({ requestMIDIAccess: async () => Promise.reject(err) });
    const s = await svc.initialize();
    expect(s.kind).toBe('denied');
    expect(s.kind === 'denied' && s.message).toMatch(/blocked/);
  });

  it('goes requesting -> ready and lists devices', async () => {
    const { svc, statuses } = setup();
    const s = await svc.initialize();
    expect(statuses[0]).toEqual({ kind: 'requesting' });
    expect(s).toMatchObject({ kind: 'ready', connectedId: null, listening: 'none' });
    expect(svc.getDevices().map((d) => d.name)).toEqual(['MiniLab 3', 'Other']);
  });

  it('connect(null) listens to all inputs; events carry at = timeStamp / 1000', async () => {
    const { svc, events, inputs } = setup();
    await svc.initialize();
    svc.connect(null);
    expect(svc.getStatus()).toMatchObject({ listening: 'all', connectedId: null });
    inputs[0]!.send([0x90, 60, 100], 1500);
    inputs[1]!.send([0x9f, 64, 0], 0); // vel-0 note-on on channel 16, no timestamp
    expect(events).toEqual([
      { type: 'noteOn', midi: 60, velocity: 100, source: 'midi', at: 1.5 },
      { type: 'noteOff', midi: 64, source: 'midi', at: 99 },
    ]);
  });

  it('connect(id) listens to one input only; disconnect stops listening and releases held notes', async () => {
    const { svc, events, inputs } = setup();
    await svc.initialize();
    svc.connect('a');
    inputs[1]!.send([0x90, 50, 90]);
    expect(events).toHaveLength(0);
    inputs[0]!.send([0x90, 50, 90]);
    expect(svc.getStatus()).toMatchObject({ connectedId: 'a', listening: 'one' });
    svc.disconnect();
    expect(events.at(-1)).toMatchObject({ type: 'releaseAll', reason: 'manual', source: 'midi' });
    expect(inputs[0]!.onmidimessage).toBeNull();
    inputs[0]!.send([0x90, 52, 90]);
    expect(events).toHaveLength(2);
  });

  it('hot-plug: losing the listened device releases all notes and reports it; reconnect re-attaches', async () => {
    const { svc, access, events, statuses, inputs } = setup();
    await svc.initialize();
    svc.connect('a');
    inputs[0]!.send([0x90, 60, 100]);
    access.unplug('a');
    expect(events.at(-1)).toMatchObject({ type: 'releaseAll', reason: 'disconnect' });
    const s = statuses.at(-1)!;
    expect(s).toMatchObject({ kind: 'ready', connectedId: 'a' });
    expect(s.kind === 'ready' && s.devices.find((d) => d.id === 'a')?.state).toBe('disconnected');

    inputs[0]!.state = 'connected';
    access.onstatechange?.({});
    inputs[0]!.send([0x90, 62, 100]);
    expect(events.at(-1)).toMatchObject({ type: 'noteOn', midi: 62 });
  });

  it('hot-plug: a newly plugged device is picked up when listening to all; removal releases', async () => {
    const { svc, access, events } = setup([]);
    await svc.initialize();
    svc.connect(null);
    const c = new FakeInput('c', 'New');
    access.plug(c);
    expect(svc.getDevices()).toHaveLength(1);
    c.send([0x90, 70, 80]);
    expect(events.at(-1)).toMatchObject({ type: 'noteOn', midi: 70 });
    access.unplug('c', true);
    expect(events.at(-1)).toMatchObject({ type: 'releaseAll', reason: 'disconnect' });
    expect(svc.getDevices()).toHaveLength(0);
  });

  it('dispose detaches handlers and stops events', async () => {
    const { svc, access, events, inputs } = setup();
    await svc.initialize();
    svc.connect(null);
    svc.dispose();
    expect(access.onstatechange).toBeNull();
    for (const i of inputs) expect(i.onmidimessage).toBeNull();
    expect(events).toHaveLength(0);
  });
});
