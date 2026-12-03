import type { ConductorSnapshot } from '../../engine/conductor';
import type { ChordSegment } from '../../manifest/types';

interface Props {
  chords: readonly ChordSegment[];
  current: number;
  snap: ConductorSnapshot;
  /** Chord index the player is asked to play right now (guided modes). */
  targetChordIndex: number | null;
}

const OUTCOME_LABEL: Record<string, string> = {
  onTime: 'hit',
  afterWait: 'hit after wait',
  skipped: 'skipped',
  incomplete: 'incomplete',
  wrong: 'wrong',
  missed: 'missed',
};

/** Chord strip: the previous chord, the current one, and what comes next. */
export function ChordStrip({ chords, current, snap, targetChordIndex }: Props) {
  const outcomeByChord = new Map<number, string>();
  snap.checkpoints.forEach((cp, k) => {
    const o = snap.outcomes[k];
    if (o) outcomeByChord.set(cp.chordIndex, o);
  });
  const start = Math.max(0, current - 1);
  const visible = chords.slice(start, start + 13).map((c, j) => ({ c, i: start + j }));
  const next = chords.findIndex((c, i) => i > current && c.label !== 'N');
  return (
    <section className="chord-strip" aria-label="Chord strip">
      <span className="strip-caption">Chords</span>
      <ol className="chords">
        {visible.map(({ c, i }) => {
          const o = outcomeByChord.get(i);
          const cls = [
            'chord',
            i === current ? 'is-current' : '',
            i === next ? 'is-next' : '',
            i < current ? 'is-past' : '',
            i === targetChordIndex ? 'is-target' : '',
            c.label === 'N' ? 'is-none' : '',
            c.confidence < 0.5 ? 'is-uncertain' : '',
            o ? `o-${o}` : '',
          ].join(' ');
          return (
            <li key={i} className={cls} data-testid={i === current ? 'chord-current' : undefined}>
              <span className="chord-name">{c.label === 'N' ? '—' : c.label}</span>
              <span className="chord-tag">
                {i === targetChordIndex && snap.status === 'WAITING_FOR_CHORD' ? 'waiting' : i === current ? 'now' : i === next ? 'next' : c.confidence < 0.5 ? 'uncertain' : o ? OUTCOME_LABEL[o] : ''}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
