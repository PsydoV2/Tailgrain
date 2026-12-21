// Routing lives in the fragment. Plain `#...` URLs would resolve against <base>,
// so links always carry the current path.
import { useEffect, useState } from 'react';

export const hashHref = (hash: string): string => `${location.pathname}${location.search}#${hash}`;

export function navigate(hash: string, replace = false): void {
  if (replace) history.replaceState(history.state, '', hashHref(hash));
  else history.pushState(null, '', hashHref(hash));
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

export function parseHash(hash: string): { path: string[]; query: string } {
  const raw = hash.replace(/^#\/?/, '');
  const at = raw.indexOf('?');
  return {
    path: (at === -1 ? raw : raw.slice(0, at)).split('/').filter(Boolean),
    query: at === -1 ? '' : raw.slice(at + 1),
  };
}

export function useRoute(): ReturnType<typeof parseHash> {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const update = () => setHash(location.hash);
    window.addEventListener('hashchange', update);
    window.addEventListener('popstate', update);
    return () => {
      window.removeEventListener('hashchange', update);
      window.removeEventListener('popstate', update);
    };
  }, []);
  return parseHash(hash);
}
