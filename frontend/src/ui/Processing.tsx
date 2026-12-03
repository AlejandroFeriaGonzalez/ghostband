import { useEffect, useRef, useState } from 'react';
import { ApiError, getSong, retrySong, uploadSong, type SeparationModel, type SongStatus, type Stage } from '../services/api/client';
import { Wordmark } from './Logo';
import { navigate } from './App';

const STAGES: { id: Stage | 'uploading'; label: string }[] = [
  { id: 'uploading', label: 'Uploading' },
  { id: 'separating', label: 'Separating instruments' },
  { id: 'analysing_rhythm', label: 'Analysing rhythm' },
  { id: 'detecting_chords', label: 'Detecting chords' },
  { id: 'preparing', label: 'Preparing your band' },
];

type Phase =
  | { kind: 'uploading'; loaded: number; total: number }
  | { kind: 'polling'; status: SongStatus | null }
  | { kind: 'error'; message: string; retryable: boolean; at: Stage | 'uploading' };

/** Processing page. Shows the real pipeline stage from the backend; percentages only for upload bytes. */
export function Processing(props: { file: File; model?: SeparationModel } | { id: string; initial?: SongStatus }) {
  const title = 'file' in props ? props.file.name.replace(/\.[^.]+$/, '') : (props.initial?.title ?? 'Your song');
  const [id, setId] = useState<string | null>('id' in props ? props.id : null);
  const [phase, setPhase] = useState<Phase>('file' in props ? { kind: 'uploading', loaded: 0, total: props.file.size } : { kind: 'polling', status: props.initial ?? null });
  const [stageStartedAt, setStageStartedAt] = useState(() => performance.now());
  const [nowMs, setNowMs] = useState(() => performance.now());
  const [attempt, setAttempt] = useState(0);
  const started = useRef(false);
  const file = 'file' in props ? props.file : null;
  const model: SeparationModel = 'file' in props ? (props.model ?? 'htdemucs') : 'htdemucs';

  // Upload once.
  useEffect(() => {
    if (!file || started.current) return;
    started.current = true;
    uploadSong(file, (p) => setPhase({ kind: 'uploading', loaded: p.loaded, total: p.total }), model)
      .then((r) => {
        setId(r.id);
        setPhase({ kind: 'polling', status: null });
        setStageStartedAt(performance.now());
      })
      .catch((e: unknown) => setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e), retryable: true, at: 'uploading' }));
  }, [file, attempt, model]);

  // Poll the backend for the real stage.
  useEffect(() => {
    if (!id || phase.kind === 'error') return;
    let alive = true;
    let lastStage: Stage | null = null;
    const poll = async () => {
      try {
        const s = await getSong(id);
        if (!alive) return;
        if (s.stage !== lastStage) {
          lastStage = s.stage;
          setStageStartedAt(performance.now());
        }
        if (s.stage === 'ready') {
          navigate(`#/song/${s.id}`);
          return;
        }
        if (s.stage === 'failed') {
          setPhase({ kind: 'error', message: s.error ?? 'Processing failed.', retryable: s.retryable, at: s.failedStage ?? 'separating' });
          return;
        }
        setPhase({ kind: 'polling', status: s });
      } catch (e) {
        if (!alive) return;
        const msg = e instanceof ApiError && e.status === 404 ? 'The backend no longer has this song (it may have been deleted).' : e instanceof Error ? e.message : String(e);
        setPhase({ kind: 'error', message: msg, retryable: !(e instanceof ApiError && e.status === 404), at: 'separating' });
      }
    };
    void poll();
    const t = setInterval(() => void poll(), 1000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [id, phase.kind]);

  useEffect(() => {
    const t = setInterval(() => setNowMs(performance.now()), 250);
    return () => clearInterval(t);
  }, []);

  const status = phase.kind === 'polling' ? phase.status : null;
  const current: Stage | 'uploading' =
    phase.kind === 'uploading' ? 'uploading' : phase.kind === 'error' ? phase.at : status ? (status.stage === 'queued' ? 'separating' : status.stage) : 'separating';
  const doneSet = new Set<string>(phase.kind === 'uploading' ? [] : ['uploading', ...(status?.stagesDone ?? [])]);
  if (phase.kind === 'error') {
    const idx = STAGES.findIndex((s) => s.id === phase.at);
    STAGES.slice(0, idx).forEach((s) => doneSet.add(s.id));
  }

  const retry = async () => {
    if (phase.kind !== 'error') return;
    if (phase.at === 'uploading' || !id) {
      started.current = false;
      setPhase({ kind: 'uploading', loaded: 0, total: file?.size ?? 0 });
      setAttempt((a) => a + 1);
      return;
    }
    try {
      await retrySong(id);
      setPhase({ kind: 'polling', status: null });
    } catch (e) {
      setPhase({ ...phase, message: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="processing">
      <header className="landing-top">
        <a href="#/" className="link-plain">
          <Wordmark />
        </a>
      </header>
      <main className="processing-main">
        <p className="eyebrow">Building your band</p>
        <h1 className="processing-title">{title}</h1>
        {status?.stage === 'queued' && <p className="muted">Waiting for the worker (one song is processed at a time).</p>}
        <ol className="stages" aria-label="Pipeline stages">
          {STAGES.map((s) => {
            const done = doneSet.has(s.id) && s.id !== current;
            const active = s.id === current && phase.kind !== 'error';
            const failed = s.id === current && phase.kind === 'error';
            const measured = status?.timings?.[s.id];
            return (
              <li key={s.id} className={`stage ${done ? 'is-done' : ''} ${active ? 'is-active' : ''} ${failed ? 'is-failed' : ''}`}>
                <span className="stage-dot" aria-hidden="true" />
                <span className="stage-label">{s.label}</span>
                <span className="stage-meta">
                  {done && measured !== undefined && `${measured.toFixed(1)} s`}
                  {done && measured === undefined && 'done'}
                  {active && s.id === 'uploading' && phase.kind === 'uploading' && phase.total > 0 && `${Math.round((phase.loaded / phase.total) * 100)}%`}
                  {active && s.id !== 'uploading' && (status?.stage === 'queued' ? 'queued' : `${Math.max(0, (nowMs - stageStartedAt) / 1000).toFixed(0)} s elapsed`)}
                  {failed && 'failed'}
                </span>
                {active && (
                  <span className={`stage-bar ${s.id === 'uploading' ? '' : 'is-indeterminate'}`}>
                    <span style={s.id === 'uploading' && phase.kind === 'uploading' && phase.total ? { width: `${(phase.loaded / phase.total) * 100}%` } : undefined} />
                  </span>
                )}
              </li>
            );
          })}
        </ol>
        {phase.kind === 'error' && (
          <div className="processing-error" role="alert">
            <p>{phase.message}</p>
            <div className="row">
              {phase.retryable && (
                <button className="btn btn-primary" onClick={() => void retry()}>
                  Retry
                </button>
              )}
              <a className="btn btn-ghost" href="#/">
                Back
              </a>
              <a className="btn btn-ghost" href="#/demo">
                Try the demo instead
              </a>
            </div>
          </div>
        )}
        {status?.durationSec && <p className="muted small">Song length {formatTime(status.durationSec)} · model {status.model ?? 'htdemucs'}</p>}
      </main>
    </div>
  );
}

export function formatTime(t: number) {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
}
