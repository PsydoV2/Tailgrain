import { useEffect, useRef, useState } from 'react';
import type { Entry, LiveEvents, LiveResponse } from '@tailgrain/shared';
import { api, apiUrl } from './api';
import { listScroller } from './scroller';

export const LIVE_CAP = 5000;

/** `filter` is the serialised live request or null when live mode is off. New
 *  entries are held back while the reader has scrolled away from the top. */
export function useLive(filter: string | null) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [pending, setPending] = useState<Entry[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const scrolled = useRef(false);

  const flush = () => {
    setPending((waiting) => {
      if (waiting.length) setEntries((list) => [...waiting, ...list].slice(0, LIVE_CAP));
      return [];
    });
  };

  useEffect(() => {
    setEntries([]);
    setPending([]);
    setSkipped(0);
    setReconnecting(false);
    setError(null);
    if (filter === null) return;
    let source: EventSource | undefined;
    let timer = 0;
    let stopped = false;
    let failures = 0;
    const retry = () => {
      source?.close();
      if (stopped) return;
      setReconnecting(true);
      timer = window.setTimeout(connect, Math.min(1000 * 2 ** failures++, 15_000));
    };
    const connect = async () => {
      try {
        const { stream } = await api<LiveResponse>('/api/live', JSON.parse(filter));
        if (stopped) return;
        setError(null);
        source = new EventSource(apiUrl(`api/live/${encodeURIComponent(stream)}`));
        source.onopen = () => {
          failures = 0;
          setReconnecting(false);
        };
        // A stream id is single use, so reconnect with a new one.
        source.onerror = retry;
        source.addEventListener('entries', (e) => {
          const { entries: batch } = JSON.parse((e as MessageEvent<string>).data) as LiveEvents['entries'];
          const newest = [...batch].reverse();
          const target = scrolled.current ? setPending : setEntries;
          target((list) => [...newest, ...list].slice(0, LIVE_CAP));
        });
        source.addEventListener('skipped', (e) => {
          const data = JSON.parse((e as MessageEvent<string>).data) as LiveEvents['skipped'];
          setSkipped((n) => n + data.count);
        });
      } catch (e) {
        if (!stopped) setError(e as Error);
        retry();
      }
    };
    void connect();
    const onScroll = () => {
      scrolled.current = listScroller().scrollTop > 80;
      if (!scrolled.current) flush();
    };
    onScroll();
    // Scroll events do not bubble; capturing sees the list pane as well as the page.
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      stopped = true;
      source?.close();
      window.clearTimeout(timer);
      document.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [filter]);

  return { entries, pending: pending.length, skipped, reconnecting, error, flush };
}
