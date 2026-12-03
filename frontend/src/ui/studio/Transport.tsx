import { useCallback, useRef } from 'react';
import type { Conductor, ConductorSnapshot } from '../../engine/conductor';
import type { Mode } from '../../engine/adaptive/reducer';
import { useAnimationFrame } from './hooks';
import { formatTime } from '../Processing';

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: 'jam', label: 'Jam', hint: 'Play anything. No judgement.' },
  { id: 'learn', label: 'Learn', hint: 'Guidance and feedback. The band never stops.' },
  { id: 'adaptive', label: 'Adaptive', hint: 'The band waits for you at every chord change.' },
];

export function Transport({ conductor, snap }: { conductor: Conductor; snap: ConductorSnapshot }) {
  const time = useRef<HTMLSpanElement>(null);
  const draw = useCallback((pos: number) => {
    if (time.current) time.current.textContent = formatTime(pos);
  }, []);
  useAnimationFrame(conductor, draw);

  const running = snap.status === 'PLAYING' || snap.status === 'RESUMING' || snap.status === 'WAITING_FOR_CHORD' || snap.status === 'CHORD_RECOGNIZED';
  const ready = snap.load.kind === 'ready';
  const bpm = conductor.manifest.tempoBpm;

  return (
    <div className="transport">
      <div className="transport-buttons">
        <button className="btn-icon btn-play" onClick={() => conductor.togglePlay()} disabled={!ready} aria-label={running ? 'Pause' : 'Play'} data-testid="play" title="Play / pause (Space)">
          {running ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button className="btn-icon" onClick={() => conductor.stop()} disabled={!ready} aria-label="Stop" data-testid="stop" title="Stop">
          <StopIcon />
        </button>
      </div>
      <div className="readout">
        <span className="readout-time" ref={time} data-testid="time">
          0:00.0
        </span>
        <span className="readout-sep">/</span>
        <span className="readout-dim">{formatTime(conductor.duration)}</span>
      </div>
      <div className="readout">
        <span className="readout-num">{bpm ? Math.round(bpm) : '—'}</span>
        <span className="readout-dim">BPM</span>
      </div>
      {conductor.manifest.key && (
        <div className="readout">
          <span className="readout-num">{conductor.manifest.key.label}</span>
        </div>
      )}
      <LoopButton conductor={conductor} snap={snap} />
      <div className="spacer" />
      <div className="modes-switch" role="radiogroup" aria-label="Mode">
        {MODES.map((m) => (
          <button
            key={m.id}
            role="radio"
            aria-checked={snap.mode === m.id}
            className={`mode-btn ${snap.mode === m.id ? 'on' : ''} mode-${m.id}`}
            onClick={() => conductor.setMode(m.id)}
            title={m.hint}
            data-testid={`mode-${m.id}`}
          >
            {m.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const PlayIcon = () => (
  <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
    <path d="M6 4l10 6-10 6z" fill="currentColor" />
  </svg>
);
const PauseIcon = () => (
  <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
    <path d="M5 4h3.5v12H5zM11.5 4H15v12h-3.5z" fill="currentColor" />
  </svg>
);
const StopIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
    <rect x="5" y="5" width="10" height="10" rx="1" fill="currentColor" />
  </svg>
);

/** Loop the phrase under the playhead: from one beat before the current chord through four chords. */
function LoopButton({ conductor, snap }: { conductor: Conductor; snap: ConductorSnapshot }) {
  const on = snap.loop !== null;
  const toggle = () => {
    if (on) return conductor.setLoop(null);
    const m = conductor.manifest;
    const chords = m.chords.filter((c) => c.label !== 'N');
    if (chords.length === 0) return;
    const pos = conductor.getPosition();
    let i = chords.findIndex((c) => c.end > pos);
    if (i < 0) i = chords.length - 1;
    const last = chords[Math.min(chords.length - 1, i + 3)]!;
    const beat = m.tempoBpm ? 60 / m.tempoBpm : 0.6;
    conductor.setLoop({ start: Math.max(0, chords[i]!.start - beat), end: last.end });
  };
  return (
    <button className={`btn btn-quiet btn-sm loop-btn ${on ? 'on' : ''}`} onClick={toggle} aria-pressed={on} disabled={snap.load.kind !== 'ready'} data-testid="loop" title="Loop the next four chords">
      <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
        <path d="M4 8a4 4 0 0 1 4-4h6l-2-2m2 2-2 2M16 12a4 4 0 0 1-4 4H6l2 2m-2-2 2-2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {on && snap.loop ? `Loop ${formatTime(snap.loop.start)}–${formatTime(snap.loop.end)}` : 'Loop phrase'}
    </button>
  );
}