import type { Conductor, ConductorSnapshot, FeedbackView } from '../../engine/conductor';
import type { LatencyHint } from '../../engine/instrument/context';
import { PITCH_CLASS_NAMES } from '../../music/theory';
import { GhostMark } from '../Logo';

export interface TargetChord {
  label: string;
  pcs: number[];
}

/** The frame people remember: the band is waiting, and the chord to play is front and centre. */
export function WaitingBanner({ snap, target, onSkip, anchor }: { snap: ConductorSnapshot; target: TargetChord | null; onSkip: () => void; anchor: number }) {
  const recognized = snap.status === 'CHORD_RECOGNIZED';
  if (snap.status !== 'WAITING_FOR_CHORD' && !recognized) return null;
  const hint = snap.liveMatch === 'incomplete' ? 'Keep going…' : snap.liveMatch === 'incorrect' ? 'Not that one. Try again.' : null;
  const heldPcs = new Set(snap.held.map((m) => ((m % 12) + 12) % 12));
  // Sit next to the held playhead (right of it, or left of it near the end of the song).
  const side = anchor > 0.6 ? 'left' : 'right';
  return (
    <div
      className={`waiting side-${side} ${recognized ? 'is-recognized' : ''}`}
      style={{ '--ph': anchor } as React.CSSProperties}
      role="status"
      aria-live="polite"
      data-testid="waiting-banner"
    >
      <div className="waiting-top">
        <span className="waiting-ghost" aria-hidden="true">
          <GhostMark size={22} />
        </span>
        <p className="waiting-line">{recognized ? 'There it is.' : 'Your band is waiting for you.'}</p>
      </div>
      {snap.matchMode === 'anyHit' && (
        <div className="waiting-chord">
          <span className="waiting-play">{recognized ? 'Back in' : 'Drums'}</span>
          <span className="waiting-name waiting-name-sm" data-testid="waiting-chord">
            Hit any drum
          </span>
          <span className="waiting-play">to bring the band back in</span>
        </div>
      )}
      {target && snap.matchMode !== 'anyHit' && (
        <div className="waiting-chord">
          <span className="waiting-play">{recognized ? 'Played' : 'Play'}</span>
          <span className="waiting-name" data-testid="waiting-chord">
            {target.label}
          </span>
          <span className="waiting-notes">
            {target.pcs.map((p) => (
              <span key={p} className={`note-chip ${heldPcs.has(p) ? 'is-held' : ''}`}>
                {PITCH_CLASS_NAMES[p]}
              </span>
            ))}
          </span>
        </div>
      )}
      <div className="waiting-foot">
        {!recognized && (
          <span className={`waiting-hint ${snap.liveMatch === 'incorrect' ? 'is-wrong' : ''}`} aria-live="assertive">
            {hint ?? (
              <span className="dots" aria-label="listening">
                <i />
                <i />
                <i />
              </span>
            )}
          </span>
        )}
        {!recognized && (
          <button className="btn btn-quiet btn-sm" onClick={onSkip} data-testid="skip" title="Skip this chord (→)">
            Skip chord →
          </button>
        )}
      </div>
      {snap.inputHint && <p className="waiting-input-hint">{snap.inputHint}</p>}
    </div>
  );
}

const FEEDBACK_TEXT: Partial<Record<FeedbackView['kind'], string>> = {
  hit: 'hit',
  incomplete: 'incomplete',
  wrong: 'wrong notes',
  missed: 'missed',
  skipped: 'skipped',
  recognized: "band's back",
};

export function StatusBar({ conductor, snap, currentLabel }: { conductor: Conductor; snap: ConductorSnapshot; currentLabel: string }) {
  const s = snap.stats;
  const judged = s.onTime + s.afterWait + s.incomplete + s.wrong + s.missed;
  const fb = snap.feedback;
  const fbChord = fb ? snap.checkpoints[fb.checkpointIndex]?.label : null;
  const fbText = fb ? FEEDBACK_TEXT[fb.kind] : null;
  return (
    <footer className="statusbar">
      <div className="sb-cell">
        <span className="sb-k">Instrument</span>
        <span className="sb-v">{snap.instrument ? snap.instrument.name : 'loading…'}</span>
        <span className="sb-d">computer keys A–; from C{snap.octave} · Z/X octave</span>
      </div>
      <div className="sb-cell sb-center">
        <span className="sb-k">Current chord</span>
        <span className="sb-v sb-chord" data-testid="status-chord">
          {currentLabel}
        </span>
      </div>
      <div className="sb-cell sb-right">
        <span className="sb-k">{snap.mode === 'jam' ? 'Jam' : snap.mode === 'learn' ? 'Learn' : 'Adaptive'}</span>
        {snap.mode === 'jam' ? (
          <span className="sb-v">no targets, no judgement</span>
        ) : (
          <>
            {fb && fbText && fbChord && (
              <span key={fb.seq} className={`sb-flash k-${fb.kind}`}>
                {fbChord} · {fbText}
              </span>
            )}
            <span className="sb-v" data-testid="accuracy">
              {judged > 0 ? `${s.onTime + s.afterWait}/${judged} chords landed` : 'no chords judged yet'}
            </span>
            <span className="sb-d">
              {s.onTime} on time · {s.afterWait} after wait · {s.incomplete + s.wrong + s.missed} not landed · {s.skipped} skipped
            </span>
          </>
        )}
      </div>
      <span className="sb-ghost-hint" hidden={conductor.manifest.source !== 'demo'} />
    </footer>
  );
}

export function SettingsPanel({ conductor, snap, onClose }: { conductor: Conductor; snap: ConductorSnapshot; onClose: () => void }) {
  const midi = snap.midi;
  const hint = (localStorage.getItem('gb.latencyHint') as LatencyHint | null) ?? 'interactive';
  return (
    <aside className="settings" aria-label="Settings">
      <div className="settings-head">
        <h2>Settings</h2>
        <button className="btn btn-quiet btn-sm" onClick={onClose}>
          Close
        </button>
      </div>

      <section>
        <h3>MIDI keyboard</h3>
        {midi.kind === 'unsupported' && <p className="muted">This browser has no Web MIDI. Use Chrome or Edge, or play with the computer keyboard and the on-screen keys.</p>}
        {midi.kind === 'idle' && (
          <button className="btn btn-ghost btn-sm" onClick={() => void conductor.requestMidi()}>
            Connect MIDI
          </button>
        )}
        {midi.kind === 'requesting' && <p className="muted">Waiting for MIDI permission…</p>}
        {midi.kind === 'denied' && (
          <>
            <p className="muted">{midi.message}</p>
            <button className="btn btn-ghost btn-sm" onClick={() => void conductor.requestMidi()}>
              Try again
            </button>
          </>
        )}
        {midi.kind === 'ready' && (
          <label className="field">
            <span>Input device</span>
            <select value={midi.listening === 'one' ? (midi.connectedId ?? '') : ''} onChange={(e) => conductor.connectMidi(e.target.value || null)} data-testid="midi-device">
              <option value="">All inputs ({midi.devices.filter((d) => d.state === 'connected').length})</option>
              {midi.devices.map((d) => (
                <option key={d.id} value={d.id} disabled={d.state !== 'connected'}>
                  {d.name}
                  {d.manufacturer ? ` · ${d.manufacturer}` : ''}
                  {d.state !== 'connected' ? ' (disconnected)' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        <p className="muted small">Every channel is accepted. Notes are released when the device disconnects or the window loses focus.</p>
      </section>

      <section>
        <h3>Computer keyboard</h3>
        <p className="muted small">
          A W S E D F T G Y H U J K… plays from C{snap.octave}. Z and X shift the octave. Space plays and pauses, → skips a chord, 1 2 3 switch modes.
        </p>
      </section>

      <section>
        <h3>Chord matching</h3>
        <label className="check">
          <input type="checkbox" checked={snap.relaxed} onChange={(e) => conductor.setRelaxed(e.target.checked)} data-testid="relaxed" />
          <span>Relaxed: root and third are enough</span>
        </label>
      </section>

      <section>
        <h3>Latency</h3>
        <label className="field">
          <span>Audio latency mode</span>
          <select
            value={hint}
            onChange={(e) => {
              localStorage.setItem('gb.latencyHint', e.target.value);
              window.location.reload();
            }}
          >
            <option value="interactive">Interactive (lowest)</option>
            <option value="balanced">Balanced</option>
            <option value="playback">Playback (most stable)</option>
          </select>
        </label>
        <dl className="kv">
          <dt>Base latency</dt>
          <dd>{snap.latency?.baseLatency != null ? `${(snap.latency.baseLatency * 1000).toFixed(1)} ms` : 'not reported'}</dd>
          <dt>Output latency</dt>
          <dd>{snap.latency?.outputLatency != null ? `${(snap.latency.outputLatency * 1000).toFixed(1)} ms` : 'not reported'}</dd>
          <dt>Sample rate</dt>
          <dd>{snap.latency ? `${snap.latency.sampleRate} Hz` : '—'}</dd>
          <dt>Decoded stems</dt>
          <dd>{snap.decodedMB != null ? `${snap.decodedMB} MB` : '—'}</dd>
        </dl>
        <p className="muted small">Values as reported by the browser's AudioContext. Changing the mode reloads the studio.</p>
      </section>

      <section>
        <h3>Your instrument</h3>
        <p className="muted small">Taking the bass part switches to the synth bass, taking the drums switches to the drum kit (any hit counts at each change); giving the part back restores your choice.</p>
        <label className="field">
          <span>Sound</span>
          <select value={snap.sound} onChange={(e) => void conductor.setInstrumentSound(e.target.value as 'grand' | 'electric' | 'bass' | 'drums')} data-testid="instrument-sound">
            <option value="grand">Grand piano (Salamander samples)</option>
            <option value="electric">Electric piano (FM synth)</option>
            <option value="bass">Synth bass (two octaves down)</option>
            <option value="drums">Drum kit (C kick, D snare, F# hat…)</option>
          </select>
        </label>
        <label className="field">
          <span>Piano volume</span>
          <input type="range" min={0} max={1} step={0.01} defaultValue={0.85} onChange={(e) => conductor.setInstrumentVolume(Number(e.target.value))} />
        </label>
      </section>
    </aside>
  );
}
