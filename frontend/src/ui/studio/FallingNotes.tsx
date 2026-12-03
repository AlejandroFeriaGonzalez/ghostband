import { useCallback, useEffect, useRef } from 'react';
import type { Conductor } from '../../engine/conductor';
import { voiceTriad } from '../../music/theory';
import { cssVar, useAnimationFrame } from './hooks';
import { keyGeometry } from './Piano';

const LOOKAHEAD_SEC = 4;

/**
 * Falling notes: the target notes of upcoming chords move down toward the keys and land on them at
 * the chord change. Drawn on a canvas from the audio clock in requestAnimationFrame; it freezes when
 * the band waits because the clock does.
 */
export function FallingNotes({ conductor, active }: { conductor: Conductor; active: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const colors = useRef({ accent: '#9b7bff', line: '#2a2538' });
  useEffect(() => {
    colors.current = { accent: cssVar('var(--accent)'), line: cssVar('var(--line)') };
  }, []);

  const notes = useRef(
    conductor.manifest.chords
      .filter((c) => c.root !== null && c.quality !== null && c.confidence >= 0.5)
      .map((c) => ({ start: c.start, end: c.end, midis: voiceTriad(c.root!, c.quality!, 60) })),
  );

  const draw = useCallback(
    (pos: number) => {
      const el = canvas.current;
      if (!el) return;
      const dpr = window.devicePixelRatio || 1;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      const g = el.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      if (!active) return;
      const pxPerSec = h / LOOKAHEAD_SEC;
      g.fillStyle = colors.current.accent;
      for (const n of notes.current) {
        if (n.end < pos || n.start > pos + LOOKAHEAD_SEC) continue;
        const yBottom = h - (n.start - pos) * pxPerSec; // lands on the keys at the change
        const yTop = h - (n.end - pos) * pxPerSec;
        const top = Math.max(0, yTop);
        const bottom = Math.min(h, yBottom);
        if (bottom <= top) continue;
        const ahead = n.start - pos;
        g.globalAlpha = ahead > 0 ? 0.35 + 0.55 * (1 - ahead / LOOKAHEAD_SEC) : 0.25;
        for (const m of n.midis) {
          const k = keyGeometry(m);
          if (!k) continue;
          const x = k.left * w + 2;
          const bw = Math.max(3, k.width * w - 4);
          g.beginPath();
          g.roundRect(x, top, bw, bottom - top - 1, 3);
          g.fill();
        }
      }
      g.globalAlpha = 1;
    },
    [active],
  );
  useAnimationFrame(conductor, draw);
  return <canvas ref={canvas} className="falling" aria-hidden="true" />;
}
