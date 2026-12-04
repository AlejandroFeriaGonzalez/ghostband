import { memo, useEffect, useRef } from 'react';
import { noteName, pitchClass, PITCH_CLASS_NAMES } from '../../music/theory';

export const PIANO_LOW = 36; // C2
export const PIANO_HIGH = 84; // C6

const BLACK = new Set([1, 3, 6, 8, 10]);

const WHITES: number[] = [];
for (let m = PIANO_LOW; m <= PIANO_HIGH; m++) if (!BLACK.has(m % 12)) WHITES.push(m);

/** Horizontal position of a key as fractions (0..1) of the keyboard width; shared with the falling notes. */
export function keyGeometry(midi: number): { left: number; width: number; black: boolean } | null {
  if (midi < PIANO_LOW || midi > PIANO_HIGH) return null;
  const w = 1 / WHITES.length;
  if (!BLACK.has(midi % 12)) return { left: WHITES.indexOf(midi) * w, width: w, black: false };
  const i = WHITES.indexOf(midi - 1);
  return { left: (i + 1) * w - w * 0.31, width: w * 0.62, black: true };
}

export interface PianoProps {
  held: readonly number[];
  /** Voiced target notes (shown purple). */
  targets: readonly number[];
  /** Pitch classes of the target chord; null in Jam (no judgement). */
  targetPcs: readonly number[] | null;
  onNoteOn: (midi: number) => void;
  onNoteOff: (midi: number) => void;
  waiting: boolean;
  /** Optional per-key labels (drum names while the player has the drums). */
  labels?: (midi: number) => string | null;
}

function keyState(midi: number, held: Set<number>, targets: Set<number>, pcs: Set<number> | null): string {
  const isHeld = held.has(midi);
  if (isHeld) {
    if (!pcs) return 'is-held';
    return pcs.has(pitchClass(midi)) ? 'is-correct' : 'is-wrong';
  }
  if (targets.has(midi)) return 'is-target';
  return '';
}

/** C2..C6 keyboard. Pointer input goes through the conductor's note bus like any other source. */
export const Piano = memo(function Piano({ held, targets, targetPcs, onNoteOn, onNoteOff, waiting, labels }: PianoProps) {
  const heldSet = new Set(held);
  const targetSet = new Set(targets);
  const pcs = targetPcs ? new Set(targetPcs) : null;
  const down = useRef(new Set<number>());
  // A blur or device release clears notes elsewhere; forget pointer presses that no longer sound,
  // so the next click on that key plays.
  useEffect(() => {
    const h = new Set(held);
    for (const m of [...down.current]) if (!h.has(m)) down.current.delete(m);
  }, [held]);

  const whites: number[] = [];
  for (let m = PIANO_LOW; m <= PIANO_HIGH; m++) if (!BLACK.has(m % 12)) whites.push(m);
  const whiteW = 100 / whites.length;

  const press = (m: number) => {
    if (down.current.has(m)) return;
    down.current.add(m);
    onNoteOn(m);
  };
  const release = (m: number) => {
    if (!down.current.delete(m)) return;
    onNoteOff(m);
  };

  const keyProps = (m: number) => ({
    'data-midi': m,
    onPointerDown: (e: React.PointerEvent) => {
      // Allow glissando across keys: don't keep the pointer captured by the first key.
      const el = e.currentTarget as HTMLElement;
      if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
      press(m);
    },
    onPointerUp: () => release(m),
    onPointerLeave: () => release(m),
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.buttons & 1) press(m);
    },
  });

  return (
    <div className={`piano ${waiting ? 'is-waiting' : ''}`} role="group" aria-label="Piano keyboard, C2 to C6">
      {whites.map((m, i) => (
        <div key={m} className={`key white ${keyState(m, heldSet, targetSet, pcs)}`} style={{ left: `${i * whiteW}%`, width: `${whiteW}%` }} {...keyProps(m)}>
          {labels?.(m) ? (
            <span className="key-label key-label-drum">{labels(m)}</span>
          ) : targetSet.has(m) ? (
            <span className="key-label key-label-target">{PITCH_CLASS_NAMES[m % 12]}</span>
          ) : (
            m % 12 === 0 && <span className="key-label">{noteName(m)}</span>
          )}
        </div>
      ))}
      {whites.map((m, i) => {
        const b = m + 1;
        if (b > PIANO_HIGH || !BLACK.has(b % 12)) return null;
        return (
          <div
            key={b}
            className={`key black ${keyState(b, heldSet, targetSet, pcs)}`}
            style={{ left: `${(i + 1) * whiteW - whiteW * 0.31}%`, width: `${whiteW * 0.62}%` }}
            {...keyProps(b)}
          >
            {labels?.(b) ? <span className="key-label key-label-drum">{labels(b)}</span> : targetSet.has(b) && <span className="key-label key-label-target">{PITCH_CLASS_NAMES[b % 12]}</span>}
          </div>
        );
      })}
    </div>
  );
});
