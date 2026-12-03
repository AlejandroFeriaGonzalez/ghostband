import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { Conductor, ConductorSnapshot, TrackView } from '../../engine/conductor';
import type { StemInfo } from '../../manifest/types';
import { cssVar, STEM_COLORS, useAnimationFrame } from './hooks';
import { GhostMark } from '../Logo';

interface Props {
  conductor: Conductor;
  snap: ConductorSnapshot;
  waiting: boolean;
  targetChordIndex: number | null;
}

/** Stem mixer (left) aligned row-by-row with the shared timeline (right). */
export function Tracks({ conductor, snap, waiting, targetChordIndex }: Props) {
  const m = conductor.manifest;
  const lane = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const timeLabel = useRef<HTMLSpanElement>(null);
  const scaleMax = useMemo(() => m.stems.reduce((a, s) => s.peaks.reduce((b, p) => (p > b ? p : b), a), 0), [m.stems]);

  const draw = useCallback(
    (pos: number) => {
      const el = playhead.current;
      if (el) el.style.left = `${(pos / m.durationSec) * 100}%`;
    },
    [m.durationSec],
  );
  useAnimationFrame(conductor, draw);

  const onSeek = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = ((e.clientX - r.left) / r.width) * m.durationSec;
    conductor.seek(Math.max(0, Math.min(m.durationSec, t)));
  };

  return (
    <section className={`tracks ${waiting ? 'is-waiting' : ''}`} aria-label="Stem mixer and timeline">
      <div className="tracks-grid" style={{ gridTemplateRows: `28px repeat(${m.stems.length}, minmax(0, 1fr))` }}>
        <div className="mixer-head" style={{ gridRow: 1, gridColumn: 1 }}>
          <span>Stems</span>
          <span className="muted small">{m.source === 'demo' ? '4 stems · original mix' : m.separationModel ?? ''}</span>
        </div>
        <div className="lane-head" ref={lane} onPointerDown={onSeek} style={{ gridRow: 1, gridColumn: 2 }}>
          <ChordLane snap={snap} conductor={conductor} targetChordIndex={targetChordIndex} />
          <TimeRuler duration={m.durationSec} />
        </div>
        {m.stems.map((s, i) => {
          const t = snap.tracks[i]!;
          return <TrackRow key={s.id} row={i + 2} scaleMax={scaleMax} stem={s} track={t} conductor={conductor} snap={snap} onSeek={onSeek} />;
        })}
        {snap.loop && (
          <div className="loop-layer" style={{ gridRow: `1 / span ${m.stems.length + 1}`, gridColumn: 2 }} aria-hidden="true">
            <div className="loop-region" style={{ left: `${(snap.loop.start / m.durationSec) * 100}%`, width: `${((snap.loop.end - snap.loop.start) / m.durationSec) * 100}%` }} />
          </div>
        )}
        <div className="playhead-layer" style={{ gridRow: `1 / span ${m.stems.length + 1}`, gridColumn: 2 }} aria-hidden="true">
          <div className="playhead" ref={playhead}>
            <span ref={timeLabel} />
          </div>
        </div>
      </div>
    </section>
  );
}

function TrackRow({ row, stem, track, conductor, snap, onSeek, scaleMax }: { row: number; scaleMax: number; stem: StemInfo; track: TrackView; conductor: Conductor; snap: ConductorSnapshot; onSeek: (e: React.PointerEvent<HTMLDivElement>) => void }) {
  const color = STEM_COLORS[stem.kind] ?? 'var(--stem-other)';
  const anySolo = snap.tracks.some((t) => t.solo);
  const audible = anySolo ? track.solo : !track.muted;
  const ghost = track.ghost;
  return (
    <>
      <div className={`strip ${ghost ? 'is-ghost' : ''} ${audible ? '' : 'is-silent'}`} style={{ '--stem': color, gridRow: row, gridColumn: 1 } as React.CSSProperties} data-testid={`strip-${stem.id}`}>
        <div className="strip-top">
          <span className="strip-swatch" />
          <span className="strip-name" title={stem.name}>
            {stem.name}
          </span>
          {ghost && (
            <span className="ghost-badge" title="This is your part. The original player is a ghost.">
              <GhostMark size={12} /> your part
            </span>
          )}
        </div>
        <div className="strip-controls">
          <button className={`tog ${track.muted ? 'on' : ''}`} aria-pressed={track.muted} onClick={() => conductor.setMuted(stem.id, !track.muted)} title="Mute" data-testid={`mute-${stem.id}`}>
            M
          </button>
          <button className={`tog solo ${track.solo ? 'on' : ''}`} aria-pressed={track.solo} onClick={() => conductor.setSolo(stem.id, !track.solo)} title="Solo" data-testid={`solo-${stem.id}`}>
            S
          </button>
          {ghost ? (
            <label className="vol" title="Ghost guide: keep the original player faintly audible">
              <span className="vol-label">guide</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={snap.ghostGuide}
                onChange={(e) => conductor.setGhostGuide(Number(e.target.value))}
                aria-label={`Ghost guide volume for ${stem.name}`}
                data-testid="ghost-guide"
              />
            </label>
          ) : (
            <label className="vol">
              <span className="vol-label">vol</span>
              <input type="range" min={0} max={1} step={0.01} value={track.volume} onChange={(e) => conductor.setVolume(stem.id, Number(e.target.value))} aria-label={`Volume for ${stem.name}`} />
            </label>
          )}
          <button
            className={`tog part ${ghost ? 'on' : ''}`}
            onClick={() => conductor.setGhost(ghost ? null : stem.id)}
            title={ghost ? 'Give this part back to the band' : 'Play this part yourself'}
            data-testid={`part-${stem.id}`}
          >
            {ghost ? 'Give back' : "I'll play this"}
          </button>
        </div>
      </div>
      <div className={`wave ${ghost ? 'is-ghost' : ''} ${audible ? '' : 'is-silent'}`} onPointerDown={onSeek} style={{ gridRow: row, gridColumn: 2 }}>
        <Waveform peaks={stem.peaks} color={color} scaleMax={scaleMax} />
      </div>
    </>
  );
}

/** Peaks are drawn on one scale shared by all stems, so a near-silent stem looks near-silent. */
function Waveform({ peaks, color, scaleMax }: { peaks: number[]; color: string; scaleMax: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const paint = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return;
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      const g = el.getContext('2d');
      if (!g) return;
      g.scale(dpr, dpr);
      g.clearRect(0, 0, w, h);
      g.fillStyle = cssVar(color);
      const mid = h / 2;
      const max = Math.max(0.05, scaleMax);
      const n = peaks.length;
      for (let x = 0; x < w; x++) {
        const a = Math.floor((x / w) * n);
        const b = Math.max(a + 1, Math.floor(((x + 1) / w) * n));
        let p = 0;
        for (let i = a; i < b && i < n; i++) p = Math.max(p, peaks[i]!);
        const v = Math.sqrt(p / max) * (mid - 2);
        g.fillRect(x, mid - v, 1, Math.max(1, v * 2));
      }
    };
    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(el);
    return () => ro.disconnect();
  }, [peaks, color, scaleMax]);
  return <canvas ref={canvas} className="wave-canvas" />;
}

function ChordLane({ snap, conductor, targetChordIndex }: { snap: ConductorSnapshot; conductor: Conductor; targetChordIndex: number | null }) {
  const m = conductor.manifest;
  const byChordIndex = new Map<number, number>();
  snap.checkpoints.forEach((cp, k) => byChordIndex.set(cp.chordIndex, k));
  return (
    <div className="chord-lane">
      {m.chords.map((c, i) => {
        if (c.label === 'N') return null;
        const k = byChordIndex.get(i);
        const outcome = k !== undefined ? snap.outcomes[k] : null;
        return (
          <span
            key={i}
            className={`lane-chord ${outcome ? `o-${outcome}` : ''} ${c.confidence < 0.5 ? 'is-uncertain' : ''} ${i === targetChordIndex ? 'is-target' : ''}`}
            style={{ left: `${(c.start / m.durationSec) * 100}%`, width: `${((c.end - c.start) / m.durationSec) * 100}%` }}
            title={`${c.label} · ${c.start.toFixed(2)} s`}
          >
            {c.label}
          </span>
        );
      })}
    </div>
  );
}

function TimeRuler({ duration }: { duration: number }) {
  const step = duration > 240 ? 30 : duration > 90 ? 15 : 10;
  const ticks: number[] = [];
  for (let t = step; t < duration; t += step) ticks.push(t);
  return (
    <div className="ruler" aria-hidden="true">
      {ticks.map((t) => (
        <span key={t} style={{ left: `${(t / duration) * 100}%` }}>
          {Math.floor(t / 60)}:{String(Math.round(t % 60)).padStart(2, '0')}
        </span>
      ))}
    </div>
  );
}
