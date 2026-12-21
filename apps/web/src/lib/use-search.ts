import { useCallback, useEffect, useRef, useState } from 'react';
import type { Entry, SearchProgress, SearchResponse } from '@tailgrain/shared';
import { streamSearch } from './api';

interface State {
  entries: Entry[];
  result: SearchResponse | null;
  progress: SearchProgress | null;
  loading: boolean;
  cancelled: boolean;
  error: Error | null;
}
const initial: State = { entries: [], result: null, progress: null, loading: false, cancelled: false, error: null };

/** Runs a streamed search whenever `key` changes. `body` is read once per run so
 *  that further pages use the same time window. */
export function useSearch(path: '/api/search' | '/api/related', key: string, body: () => object) {
  const [state, setState] = useState<State>(initial);
  const [generation, setGeneration] = useState(0);
  const controller = useRef<AbortController>(null);
  const request = useRef<object>({});

  const run = useCallback(async (cursor: string | null) => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const update = (change: (s: State) => State) => {
      if (controller.current === abort) setState(change);
    };
    update((s) => ({ ...(cursor ? s : initial), loading: true, cancelled: false, error: null, progress: null }));
    try {
      const result = await streamSearch(path, { ...request.current, cursor }, (progress) => update((s) => ({ ...s, progress })), abort.signal);
      update((s) => ({ ...s, result, entries: [...s.entries, ...result.entries], loading: false }));
    } catch (error) {
      update((s) => ({ ...s, loading: false, error: abort.signal.aborted ? null : (error as Error), cancelled: abort.signal.aborted }));
    }
  }, [path]);

  const bodyRef = useRef(body);
  useEffect(() => {
    bodyRef.current = body;
  });

  useEffect(() => {
    request.current = bodyRef.current();
    void run(null);
    return () => controller.current?.abort();
  }, [key, generation, run]);

  return {
    ...state,
    more: () => void run(state.result?.cursor ?? null),
    cancel: () => controller.current?.abort(),
    reload: () => setGeneration((n) => n + 1),
  };
}
