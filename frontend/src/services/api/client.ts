// Backend client. The API base URL is a build-time setting (VITE_API_BASE_URL). When it is empty
// the app runs as a static site: the demo works fully, uploads explain how to run the backend.
import type { SessionManifest } from '../../manifest/types';
import { validateManifest } from '../../manifest/validate';

export const API_BASE: string = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

export type Stage = 'queued' | 'separating' | 'analysing_rhythm' | 'detecting_chords' | 'preparing' | 'ready' | 'failed';

export interface SongStatus {
  id: string;
  title: string;
  stage: Stage;
  stagesDone: Stage[];
  error: string | null;
  retryable: boolean;
  failedStage?: Stage | null;
  model?: string;
  durationSec: number | null;
  timings: Record<string, number>;
  manifest: SessionManifest | null;
}

export interface Health {
  status: 'ok';
  version: string;
  device: string;
  model: string;
  maxDurationSec: number;
  maxUploadMb: number;
}

export type BackendState = { kind: 'unconfigured' } | { kind: 'unreachable'; base: string } | { kind: 'ok'; health: Health };

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function errorMessage(r: Response): Promise<string> {
  try {
    const body = (await r.json()) as { detail?: unknown };
    if (typeof body.detail === 'string') return body.detail;
    if (Array.isArray(body.detail)) return body.detail.map((d: { msg?: string }) => d.msg ?? '').join('; ');
  } catch {
    // fall through
  }
  return `Server responded ${r.status} ${r.statusText}`;
}

export async function checkBackend(timeoutMs = 2500): Promise<BackendState> {
  if (!API_BASE) return { kind: 'unconfigured' };
  try {
    const r = await fetch(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { kind: 'unreachable', base: API_BASE };
    return { kind: 'ok', health: (await r.json()) as Health };
  } catch {
    return { kind: 'unreachable', base: API_BASE };
  }
}

export interface UploadProgress {
  loaded: number;
  total: number;
}

/** Upload with real byte progress (XHR exposes upload progress; fetch does not). */
export type SeparationModel = 'htdemucs' | 'htdemucs_6s';

export function uploadSong(file: File, onProgress: (p: UploadProgress) => void, model: SeparationModel = 'htdemucs'): Promise<{ id: string; cached: boolean }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/api/songs`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress({ loaded: e.loaded, total: e.total });
    };
    xhr.onerror = () => reject(new ApiError(0, `Could not reach the GhostBand backend at ${API_BASE}.`));
    xhr.onload = () => {
      let body: { id?: string; cached?: boolean; detail?: unknown } = {};
      try {
        body = JSON.parse(xhr.responseText) as typeof body;
      } catch {
        // non-JSON error
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.id) resolve({ id: body.id, cached: !!body.cached });
      else reject(new ApiError(xhr.status, typeof body.detail === 'string' ? body.detail : `Upload failed (${xhr.status}).`));
    };
    const form = new FormData();
    form.append('file', file);
    form.append('model', model);
    xhr.send(form);
  });
}

export async function getSong(id: string): Promise<SongStatus> {
  const r = await fetch(`${API_BASE}/api/songs/${encodeURIComponent(id)}`);
  if (!r.ok) throw new ApiError(r.status, await errorMessage(r));
  return (await r.json()) as SongStatus;
}

export async function retrySong(id: string): Promise<void> {
  const r = await fetch(`${API_BASE}/api/songs/${encodeURIComponent(id)}/retry`, { method: 'POST' });
  if (!r.ok) throw new ApiError(r.status, await errorMessage(r));
}

export function stemUrl(path: string): string {
  return /^https?:/.test(path) ? path : `${API_BASE}${path}`;
}

// ------------------------------------------------------------------ demo session

export const DEMO_MANIFEST_URL = `${import.meta.env.BASE_URL}demo/manifest.json`;

export interface LoadedSession {
  manifest: SessionManifest;
  resolveUrl: (u: string) => string;
}

export async function loadDemoSession(): Promise<LoadedSession> {
  const r = await fetch(DEMO_MANIFEST_URL);
  if (!r.ok) throw new Error(`Could not load the demo session (${r.status}).`);
  const manifest = (await r.json()) as SessionManifest;
  const errs = validateManifest(manifest);
  if (errs.length) throw new Error(`Demo manifest is invalid: ${errs.slice(0, 3).join('; ')}`);
  const base = new URL(DEMO_MANIFEST_URL, window.location.href);
  return { manifest, resolveUrl: (u) => new URL(u, base).toString() };
}

export function sessionFromStatus(status: SongStatus): LoadedSession {
  if (!status.manifest) throw new Error('Song is not ready yet.');
  const errs = validateManifest(status.manifest);
  if (errs.length) throw new Error(`Backend returned an invalid manifest: ${errs.slice(0, 3).join('; ')}`);
  return { manifest: status.manifest, resolveUrl: stemUrl };
}
