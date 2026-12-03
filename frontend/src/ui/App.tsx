import { useCallback, useEffect, useState } from 'react';
import { Landing } from './Landing';
import { Processing } from './Processing';
import { StudioRoute } from './Studio';

export type Route = { name: 'landing' } | { name: 'demo' } | { name: 'song'; id: string } | { name: 'upload' };

function parseHash(hash: string): Route {
  const h = hash.replace(/^#\/?/, '');
  if (h === 'demo') return { name: 'demo' };
  if (h === 'upload') return { name: 'upload' };
  const m = /^song\/([a-f0-9]{8,64})$/.exec(h);
  if (m) return { name: 'song', id: m[1]! };
  return { name: 'landing' };
}

export function navigate(hash: string) {
  window.location.hash = hash;
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  const [pendingFile, setPendingFile] = useState<File | null>(null);

  useEffect(() => {
    const onHash = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const startUpload = useCallback((file: File) => {
    setPendingFile(file);
    navigate('#/upload');
  }, []);

  switch (route.name) {
    case 'landing':
      return <Landing onUpload={startUpload} />;
    case 'demo':
      return <StudioRoute key="demo" source={{ kind: 'demo' }} />;
    case 'upload':
      return pendingFile ? <Processing key="upload" file={pendingFile} /> : <Landing onUpload={startUpload} />;
    case 'song':
      return <StudioRoute key={route.id} source={{ kind: 'song', id: route.id }} />;
  }
}
