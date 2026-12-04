import { useEffect, useMemo, useState } from 'react';
import { Conductor, drumLabel, type ConductorSnapshot } from '../engine/conductor';
import type { LatencyHint } from '../engine/instrument/context';
import type { Mode } from '../engine/adaptive/reducer';
import { chordLabel, triadPitchClasses, voiceTriad } from '../music/theory';
import { getSong, loadDemoSession, sessionFromStatus, type LoadedSession, type SongStatus } from '../services/api/client';
import { Wordmark } from './Logo';
import { Processing } from './Processing';
import { ChordStrip } from './studio/ChordStrip';
import { useCurrentChordIndex, useSnapshot } from './studio/hooks';
import { SettingsPanel, StatusBar, WaitingBanner, type TargetChord } from './studio/Panels';
import { Piano } from './studio/Piano';
import { FallingNotes } from './studio/FallingNotes';
import { Tracks } from './studio/Tracks';
import { Transport } from './studio/Transport';
import { installDebugHandle } from './debugHandle';

type Source = { kind: 'demo' } | { kind: 'song'; id: string };

type RouteState = { kind: 'loading' } | { kind: 'processing'; status: SongStatus } | { kind: 'session'; session: LoadedSession } | { kind: 'error'; message: string };

export function StudioRoute({ source }: { source: Source }) {
  const [state, setState] = useState<RouteState>({ kind: 'loading' });

  useEffect(() => {
    let alive = true;
    const run = async () => {
      try {
        if (source.kind === 'demo') {
          const session = await loadDemoSession();
          if (alive) setState({ kind: 'session', session });
          return;
        }
        const status = await getSong(source.id);
        if (!alive) return;
        if (status.stage === 'ready') setState({ kind: 'session', session: sessionFromStatus(status) });
        else setState({ kind: 'processing', status });
      } catch (e) {
        if (alive) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    };
    void run();
    return () => {
      alive = false;
    };
  }, [source]);

  if (state.kind === 'processing') return <Processing id={state.status.id} initial={state.status} />;
  if (state.kind === 'error')
    return (
      <div className="center-page">
        <Wordmark />
        <p className="form-error">{state.message}</p>
        <div className="row">
          <a className="btn btn-ghost" href="#/">
            Back
          </a>
          <a className="btn btn-primary" href="#/demo">
            Open the demo
          </a>
        </div>
      </div>
    );
  if (state.kind === 'loading')
    return (
      <div className="center-page">
        <Wordmark />
        <p className="muted">Loading session…</p>
      </div>
    );
  return <Studio session={state.session} />;
}

function Studio({ session }: { session: LoadedSession }) {
  // Created in an effect (not useMemo) so React StrictMode's mount/unmount/mount cycle in dev
  // disposes the first conductor and builds a fresh one instead of reusing a disposed instance.
  const [conductor, setConductor] = useState<Conductor | null>(null);
  useEffect(() => {
    const c = new Conductor(session.manifest, {
      resolveUrl: session.resolveUrl,
      latencyHint: (localStorage.getItem('gb.latencyHint') as LatencyHint | null) ?? 'interactive',
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the conductor is an external system whose lifetime must follow mount/unmount
    setConductor(c);
    void c.load();
    const uninstall = installDebugHandle(c);
    return () => {
      uninstall();
      c.dispose();
    };
  }, [session]);
  if (!conductor) return null;
  return <StudioView key={conductor.instanceId} conductor={conductor} />;
}

function StudioView({ conductor }: { conductor: Conductor }) {
  const snap = useSnapshot(conductor);
  const [settings, setSettings] = useState(false);
  const current = useCurrentChordIndex(conductor);
  const m = conductor.manifest;

  useStudioShortcuts(conductor);

  const guidance = useMemo(() => computeGuidance(conductor, snap, current), [conductor, snap, current]);
  const waiting = snap.status === 'WAITING_FOR_CHORD';
  const recognized = snap.status === 'CHORD_RECOGNIZED';
  const holdCp = waiting ? snap.checkpoints[snap.cpIndex] : recognized ? snap.checkpoints[snap.cpIndex - 1] : undefined;
  const anchor = holdCp ? holdCp.time / m.durationSec : 0;
  const currentChord = m.chords[current];

  return (
    <div className={`studio mode-${snap.mode} status-${snap.status.toLowerCase()}`} data-status={snap.status} data-testid="studio">
      <header className="studio-head">
        <a href="#/" className="link-plain" title="Back to start">
          <Wordmark />
        </a>
        <div className="song">
          <span className="song-title" data-testid="song-title">
            {m.title}
          </span>
          {m.source === 'demo' ? (
            <span className="badge" title="A prepared demonstration: original music generated by scripts/generate_demo.py, with ground-truth chords.">
              Prepared demonstration
            </span>
          ) : (
            <span className="badge badge-upload" title={m.analysisVersion}>
              Your upload · {m.separationModel ?? 'separated'}
            </span>
          )}
          {m.warnings.length > 0 && (
            <span className="badge badge-warn" title={m.warnings.join('\n')}>
              {m.warnings.length} analysis note{m.warnings.length > 1 ? 's' : ''}
            </span>
          )}
        </div>
        <div className="head-right">
          <MidiChip snap={snap} onClick={() => setSettings(true)} />
          <button className={`btn btn-quiet btn-sm ${settings ? 'on' : ''}`} onClick={() => setSettings((v) => !v)} aria-expanded={settings} data-testid="settings">
            Settings
          </button>
        </div>
      </header>

      <Transport conductor={conductor} snap={snap} />

      <div className="studio-main">
        {snap.load.kind === 'error' ? (
          <div className="load-error" role="alert">
            <p>Could not load the stems: {snap.load.message}</p>
            <button className="btn btn-primary" onClick={() => window.location.reload()}>
              Retry
            </button>
          </div>
        ) : (
          <Tracks conductor={conductor} snap={snap} waiting={waiting} targetChordIndex={guidance.targetChordIndex} />
        )}
        {snap.load.kind === 'loading' && <div className="loading-veil">Decoding stems and loading the piano…</div>}
        <WaitingBanner snap={snap} target={guidance.target} onSkip={() => conductor.skip()} anchor={anchor} />
      </div>
      {settings && <SettingsPanel conductor={conductor} snap={snap} onClose={() => setSettings(false)} />}

      <ChordStrip chords={m.chords} current={current} snap={snap} targetChordIndex={guidance.targetChordIndex} />

      <div className="piano-row">
        <div className="guide">
          {snap.mode === 'jam' ? (
            <>
              <span className="guide-k">Jam</span>
              <span className="guide-v">Play anything</span>
            </>
          ) : guidance.target ? (
            <>
              <span className="guide-k">{waiting ? 'Waiting for' : recognized ? 'Played' : 'Play'}</span>
              <span className="guide-v" data-testid="target-chord">
                {guidance.target.label}
              </span>
              <span className={`guide-live live-${snap.liveMatch}`}>
                {recognized ? "✓ band's back" : snap.liveMatch === 'correct' ? '✓ yes' : snap.liveMatch === 'incomplete' ? 'keep going' : snap.liveMatch === 'incorrect' ? 'not that one' : ''}
              </span>
            </>
          ) : (
            <>
              <span className="guide-k">Next</span>
              <span className="guide-v">—</span>
            </>
          )}
          <span className="guide-ghost muted small">
            {ghostLine(snap)}
          </span>
        </div>
        <div className="keys-col">
        <FallingNotes conductor={conductor} active={snap.mode !== 'jam' && snap.matchMode !== 'anyHit'} />
        <Piano
          held={snap.held}
          targets={guidance.targetNotes}
          targetPcs={snap.mode === 'jam' || snap.matchMode === 'anyHit' ? null : (guidance.target?.pcs ?? null)}
          onNoteOn={(n) => conductor.noteOn(n)}
          onNoteOff={(n) => conductor.noteOff(n)}
          waiting={waiting}
          labels={snap.sound === 'drums' ? drumKeyLabel : undefined}
        />
        </div>
      </div>

      <StatusBar conductor={conductor} snap={snap} currentLabel={currentChord && currentChord.label !== 'N' ? currentChord.label : '—'} />
    </div>
  );
}

/** Drum names on one octave (C4 to B4), where the computer keyboard starts. */
function drumKeyLabel(midi: number): string | null {
  return midi >= 60 && midi < 72 ? drumLabel(midi) : null;
}

function computeGuidance(conductor: Conductor, snap: ConductorSnapshot, current: number): { target: TargetChord | null; targetNotes: number[]; targetChordIndex: number | null } {
  if (snap.mode === 'jam') return { target: null, targetNotes: [], targetChordIndex: null };
  if (snap.matchMode === 'anyHit') {
    const cp = snap.checkpoints[snap.cpIndex];
    return { target: { label: 'Any hit', pcs: [] }, targetNotes: [], targetChordIndex: cp && (snap.windowOpen || snap.status === 'WAITING_FOR_CHORD') ? cp.chordIndex : null };
  }
  const cp = snap.checkpoints[snap.cpIndex];
  const waiting = snap.status === 'WAITING_FOR_CHORD';
  const chords = conductor.manifest.chords;
  let idx: number | null = null;
  if (cp && (snap.windowOpen || waiting)) idx = cp.chordIndex;
  else if (snap.status === 'CHORD_RECOGNIZED') idx = snap.checkpoints[snap.cpIndex - 1]?.chordIndex ?? null;
  else if (current >= 0 && chords[current]?.root != null) idx = current;
  else if (cp) idx = cp.chordIndex;
  const c = idx !== null ? chords[idx] : undefined;
  if (!c || c.root === null || c.quality === null) return { target: null, targetNotes: [], targetChordIndex: null };
  return {
    target: { label: chordLabel(c.root, c.quality), pcs: triadPitchClasses(c.root, c.quality) },
    targetNotes: voiceTriad(c.root, c.quality, 60),
    targetChordIndex: idx,
  };
}

function MidiChip({ snap, onClick }: { snap: ConductorSnapshot; onClick: () => void }) {
  const m = snap.midi;
  let text = 'MIDI off';
  let cls = 'off';
  if (m.kind === 'unsupported') text = 'No Web MIDI';
  else if (m.kind === 'requesting') text = 'MIDI…';
  else if (m.kind === 'denied') text = 'MIDI blocked';
  else if (m.kind === 'ready') {
    const n = m.devices.filter((d) => d.state === 'connected').length;
    if (n === 0) text = 'No MIDI device';
    else {
      const dev = m.devices.find((d) => d.id === m.connectedId) ?? m.devices.find((d) => d.state === 'connected');
      text = m.listening === 'one' && dev ? dev.name : n === 1 && dev ? dev.name : `${n} MIDI inputs`;
      cls = 'on';
    }
  }
  return (
    <button className={`midi-chip ${cls}`} onClick={onClick} title="MIDI settings" data-testid="midi-chip">
      <span className="midi-dot" />
      {text}
    </button>
  );
}

function useStudioShortcuts(conductor: Conductor) {
  useEffect(() => {
    const isField = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA');
    const modes: Record<string, Mode> = { Digit1: 'jam', Digit2: 'learn', Digit3: 'adaptive' };
    const onDown = (e: KeyboardEvent) => {
      if (isField(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) conductor.togglePlay();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        conductor.skip();
      } else if (modes[e.code]) conductor.setMode(modes[e.code]!);
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isField(e.target)) e.preventDefault();
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
    };
  }, [conductor]);
}

/** What the player is doing, stated honestly: the sound follows the part, the guidance is always chords. */
function ghostLine(snap: ConductorSnapshot): string {
  const t = snap.tracks.find((x) => x.id === snap.ghostId);
  if (!t) return 'Pick a part to play in the mixer';
  if (t.kind === 'bass') return `You play: ${t.name} on the synth bass`;
  if (t.kind === 'drums') return `You play: ${t.name} on the drum kit (any hit at each change)`;
  return `You play: ${t.name}`;
}