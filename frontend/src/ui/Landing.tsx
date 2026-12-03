import { useEffect, useRef, useState, type DragEvent } from 'react';
import { checkBackend, type BackendState, type SeparationModel } from '../services/api/client';
import { GhostMark, Wordmark } from './Logo';
import { navigate } from './App';

const ACCEPT = ['.mp3', '.wav'];

export function Landing({ onUpload }: { onUpload: (file: File, model: SeparationModel) => void }) {
  const [backend, setBackend] = useState<BackendState | null>(null);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sixStems, setSixStems] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    void checkBackend().then((b) => alive && setBackend(b));
    return () => {
      alive = false;
    };
  }, []);

  const available = backend?.kind === 'ok';

  const accept = (file: File | undefined) => {
    if (!file) return;
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    if (!ACCEPT.includes(ext)) {
      setError(`"${file.name}" is not an MP3 or WAV file.`);
      return;
    }
    if (backend?.kind === 'ok' && file.size > backend.health.maxUploadMb * 1024 * 1024) {
      setError(`"${file.name}" is ${(file.size / 1048576).toFixed(1)} MB; the limit is ${backend.health.maxUploadMb} MB.`);
      return;
    }
    setError(null);
    onUpload(file, sixStems ? 'htdemucs_6s' : 'htdemucs');
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    if (available) accept(e.dataTransfer.files[0]);
  };

  return (
    <div className="landing">
      <header className="landing-top">
        <Wordmark />
        <a className="link-quiet" href="https://github.com/AlejandroFeriaGonzalez/ghostband" target="_blank" rel="noreferrer">
          Source on GitHub
        </a>
      </header>

      <main className="landing-main">
        <section className="hero">
          <div className="hero-mark" aria-hidden="true">
            <GhostMark size={72} />
          </div>
          <h1 className="hero-title">Your favorite band is missing one member: you.</h1>
          <p className="hero-sub">
            GhostBand takes a song apart, removes the part you want to play, and lets you play it on a MIDI keyboard while the rest of the band plays. In
            Adaptive Mode, the band waits for you at every chord change.
          </p>

          <div className="hero-actions">
            <div
              className={`dropzone ${drag ? 'is-drag' : ''} ${available ? '' : 'is-disabled'}`}
              onDragOver={(e) => {
                e.preventDefault();
                if (available) setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={onDrop}
            >
              <button className={`btn btn-lg ${available ? 'btn-primary' : 'btn-ghost'}`} disabled={!available} onClick={() => input.current?.click()}>
                Create your virtual band
              </button>
              <span className="dropzone-hint">
                {available ? 'or drop an MP3 or WAV here' : backend === null ? 'Checking for the GhostBand backend…' : 'Uploads need the local backend'}
              </span>
              <input
                ref={input}
                type="file"
                accept=".mp3,.wav,audio/mpeg,audio/wav"
                hidden
                onChange={(e) => accept(e.target.files?.[0])}
                data-testid="upload-input"
              />
            </div>
            <button className={`btn btn-lg ${available ? 'btn-ghost' : 'btn-primary'}`} onClick={() => navigate('#/demo')} data-testid="try-demo">
              Try the demo
            </button>
          </div>

          {available && (
            <label className="check model-opt">
              <input type="checkbox" checked={sixStems} onChange={(e) => setSixStems(e.target.checked)} />
              <span>
                Six stems (experimental): separates piano and guitar too, but its piano stem is known to be weak. Default is four stems, where keys live in
                "Other".
              </span>
            </label>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </section>

        <section className="modes" aria-label="Modes">
          <article className="mode-card">
            <h2>Jam</h2>
            <p>The band plays. You play anything. No targets, no judgement.</p>
          </article>
          <article className="mode-card">
            <h2>Learn</h2>
            <p>See the current and next chord, the keys to press, and whether each chord landed. The band never stops.</p>
          </article>
          <article className="mode-card mode-card-hero">
            <h2>Adaptive</h2>
            <p>The same guidance, but the band waits at each chord change until you play it, then comes back in on the downbeat.</p>
          </article>
        </section>
        <BackendNote backend={backend} />
      </main>

      <footer className="landing-foot">
        <span>The musician doesn't adapt to the band. The band adapts to the musician.</span>
        <span className="muted">Demo music is original, generated by code in this repository.</span>
      </footer>
    </div>
  );
}

function BackendNote({ backend }: { backend: BackendState | null }) {
  if (!backend || backend.kind === 'ok') {
    return backend?.kind === 'ok' ? (
      <p className="backend-note ok">
        Backend connected · separation on <strong>{backend.health.device.toUpperCase()}</strong> with {backend.health.model} · songs up to{' '}
        {Math.round(backend.health.maxDurationSec / 60)} min
      </p>
    ) : null;
  }
  return (
    <div className="backend-note" data-testid="backend-note">
      <p>
        {backend.kind === 'unconfigured'
          ? 'This build has no backend, so uploads are off. Separating a song needs PyTorch and Demucs running on your machine.'
          : `Can't reach the GhostBand backend at ${backend.base}.`}{' '}
        The demo works fully here. To process your own songs, run these from the repository root:
      </p>
      <pre>
        <code>npm run backend{'\n'}npm run dev</code>
      </pre>
    </div>
  );
}
