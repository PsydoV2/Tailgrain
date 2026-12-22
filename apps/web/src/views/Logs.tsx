import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PAGE_SIZE, type Entry, type MetaResponse } from '@tailgrain/shared';
import { api } from '../lib/api';
import { decodeQuery, encodeQuery, timeWindow, type QueryState } from '../lib/url-state';
import { hashHref, navigate } from '../lib/router';
import { useSearch } from '../lib/use-search';
import { useLive } from '../lib/use-live';
import { listScroller } from '../lib/scroller';
import { formatTime } from '../lib/time';
import { t } from '../i18n';
import { ErrorNotice, Notice } from '../components/ui';
import { LoadingState } from '../components/LoadingState';
import { EmptyState } from '../components/EmptyState';
import { Select } from '../components/Select';
import { Popover } from '../components/Popover';
import { IconArrowLeft, IconFilter, IconRefresh, IconSearch, IconWrap } from '../components/icons';
import { Chips, defaultPresets, FilterFields, SearchField } from './FilterBar';
import { Core } from './Core';
import { Results } from './Results';
import { Detail } from './Detail';
import { SaveDialog } from './SaveDialog';

const WRAP_KEY = 'tailgrain-wrap';
const readWrap = () => {
  try {
    return localStorage.getItem(WRAP_KEY) !== '0';
  } catch {
    return true;
  }
};

const rowOf = (entry: Entry) => document.querySelector<HTMLElement>(`[data-ref="${CSS.escape(entry.ref)}"]`);

export function Logs({ query }: { query: string }) {
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api<MetaResponse>('/api/meta') });
  if (meta.error) return <ErrorNotice error={meta.error} onRetry={() => void meta.refetch()} />;
  if (!meta.data) return <LoadingState />;
  return <LogsView raw={query} meta={meta.data} />;
}

function LogsView({ raw, meta }: { raw: string; meta: MetaResponse }) {
  const query = useMemo(() => decodeQuery(raw), [raw]);
  const { filter, related } = query;
  const change = useCallback((next: QueryState) => navigate(`/logs?${encodeQuery(next)}`), []);
  const presets = filter.presets ?? defaultPresets(meta);
  const request = { ...filter, presets };

  const search = useSearch(
    related ? '/api/related' : '/api/search',
    // Columns only change the display, not the search.
    encodeQuery({ ...query, filter: { ...filter, presets }, columns: [] }),
    () => related
      ? { ...related, archives: query.archives }
      : { ...request, ...timeWindow(query, Date.now()), archives: query.archives, order: 'desc', limit: PAGE_SIZE },
  );

  const [liveOn, setLiveOn] = useState(false);
  const live = useLive(liveOn && !related ? JSON.stringify(request) : null);
  const entries = useMemo(() => {
    if (!live.entries.length) return search.entries;
    const seen = new Set(search.entries.map((e) => e.ref));
    return [...live.entries.filter((e) => !seen.has(e.ref)), ...search.entries];
  }, [live.entries, search.entries]);

  const [selected, setSelected] = useState<Entry | null>(null);
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [saving, setSaving] = useState<'preset' | 'view' | null>(null);
  const openEntry = useCallback((e: Entry) => {
    setSelected(e);
    setOpen(true);
  }, []);
  const close = () => setOpen(false);
  const at = entries.findIndex((e) => e.ref === selected?.ref);
  const step = (by: 1 | -1) => {
    const next = entries[Math.max(0, Math.min(entries.length - 1, at + by))];
    if (!next) return;
    setSelected(next);
    const row = rowOf(next);
    row?.scrollIntoView({ block: 'nearest' });
    if (!open) row?.focus();
  };

  // The side panel returns focus to the row it was opened from; after stepping that is the wrong one.
  useEffect(() => {
    if (!open && selected) rowOf(selected)?.focus({ preventScroll: true });
  }, [open]);

  const [wrap, setWrap] = useState(readWrap);
  const toggleWrap = () => {
    try {
      localStorage.setItem(WRAP_KEY, wrap ? '0' : '1');
    } catch {
      // Storage may be unavailable; the choice then lasts for this visit.
    }
    setWrap(!wrap);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === 'Escape') {
        setOpen(false);
        setSheet(false);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || el.closest('input, textarea, [role="dialog"], [role="listbox"]')) return;
      if (e.key === '/') {
        e.preventDefault();
        document.getElementById('search')?.focus();
      } else if ((e.key === 'j' || e.key === 'k') && entries.length) {
        step(e.key === 'j' ? 1 : -1);
      } else if (e.key === 'Enter' && el === document.body && selected) setOpen(true);
      else if (el === document.body && !e.shiftKey) {
        // The list scrolls in its own pane, which gets these keys only while it has the focus.
        const pane = listScroller();
        const to = { PageDown: pane.scrollTop + pane.clientHeight * 0.9, PageUp: pane.scrollTop - pane.clientHeight * 0.9, Home: 0, End: pane.scrollHeight }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        pane.scrollTo({ top: to });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [entries, selected, open]);

  const terms = useMemo(() => {
    if (related) return [related.value];
    return !filter.regex && filter.q ? [filter.q] : [];
  }, [related, filter]);
  const caseSensitive = !related && filter.case;

  const narrow = (part: Partial<QueryState['filter']>) => {
    close();
    change({ ...query, related: null, filter: { ...filter, ...part } });
  };
  const result = search.result;

  return (
    <div className={`logs ${open && selected ? 'has-detail' : ''} ${related ? 'is-related' : ''}`}>
      <div className="band">
        {related ? (
          <div className="band-row is-wrapping">
            <button type="button" className="icon-btn" aria-label={t('common.back')} title={t('common.back')} onClick={() => history.back()}><IconArrowLeft /></button>
            <h1>{t('related.title', { field: related.field, value: related.value })}</h1>
            <Select ariaLabel={t('related.scope')} value={related.scope}
              options={[{ value: 'field', label: t('related.field') }, { value: 'text', label: t('related.text') }]}
              onChange={(scope) => change({ ...query, related: { ...related, scope } })} />
            <span className="subtle">{t('related.note')}</span>
          </div>
        ) : (
          <>
            <div className="band-row">
              <h1>{t('nav.logs')}</h1>
              <SearchField query={query} onChange={change} />
              <button type="button" className="icon-btn" aria-label={t('filter.refresh')} title={t('filter.refresh')} onClick={search.reload}><IconRefresh /></button>
              <button type="button" className="btn sheet-toggle" aria-expanded={sheet} onClick={() => setSheet(!sheet)}><IconFilter /> {t('filter.title')}</button>
              <button type="button" className={`btn btn-live ${liveOn ? 'is-on' : ''}`} aria-pressed={liveOn} onClick={() => setLiveOn(!liveOn)}>{t(liveOn ? 'live.stop' : 'live.start')}</button>
              <Popover className="btn" label={t('common.save')}>
                {(done) => (['view', 'preset'] as const).map((kind) => (
                  <button key={kind} type="button" className="select-option" onClick={() => { done(); setSaving(kind); }}>{t(kind === 'view' ? 'filter.saveView' : 'filter.savePreset')}</button>
                ))}
              </Popover>
            </div>
            <FilterFields query={query} meta={meta} onChange={change} open={sheet} />
          </>
        )}
      </div>
      <Core entries={entries} selected={selected} zone={meta.timezone} />
      <div className="logs-main" onScroll={(e) => e.currentTarget.toggleAttribute('data-shifted', e.currentTarget.scrollLeft > 0)}>
        <div className="logs-body">
          {!related && <Chips query={query} meta={meta} onChange={change} />}

          <div className="status" aria-live="polite">
            {search.loading ? (
              <>
                <span>{search.progress
                  ? t('results.progress', { files: search.progress.files, total: search.progress.filesTotal, matches: search.progress.matches })
                  : t('common.loading')}</span>
                {search.progress && <progress max={search.progress.filesTotal || 1} value={search.progress.files} />}
                <button type="button" className="btn btn-small" onClick={search.cancel}>{t('common.cancel')}</button>
              </>
            ) : <span>{t('results.count', { count: entries.length })}</span>}
            {search.cancelled && <span>{t('results.cancelled')}</span>}
            {live.skipped > 0 && <span>{t('live.skipped', { count: live.skipped })}</span>}
            {live.reconnecting && <span>{t('live.reconnecting')}</span>}
            {entries.length > 0 && (
              <button type="button" className="btn btn-small wrap-toggle" aria-pressed={wrap} onClick={toggleWrap}><IconWrap /> {t('results.wrap')}</button>
            )}
          </div>
          {search.loading && !entries.length && <div className="skeleton" aria-hidden="true">{Array.from({ length: 12 }, (_, i) => <i key={i} />)}</div>}
          {live.pending > 0 && (
            <button type="button" className="btn btn-primary pending" onClick={() => { live.flush(); listScroller().scrollTo({ top: 0 }); }}>
              {t('live.pending', { count: live.pending })}
            </button>
          )}
          {live.error && <ErrorNotice error={live.error} />}
          {search.error && <ErrorNotice error={search.error} onRetry={search.reload} />}
          {result?.archivesAvailable && !query.archives && (
            <Notice><span>{t('results.archives')}</span><button type="button" className="btn" onClick={() => change({ ...query, archives: true })}>{t('results.includeArchives')}</button></Notice>
          )}
          {result && result.problems.length > 0 && (
            <Notice tone="warning"><span>{t('results.problems', { count: result.problems.length })}</span><a href={hashHref('/sources')}>{t('results.showSources')}</a></Notice>
          )}

          {entries.length > 0 && (
            <Results entries={entries} zone={meta.timezone} columns={query.columns} terms={terms} caseSensitive={caseSensitive} wrap={wrap}
              selected={selected?.ref ?? null} onOpen={openEntry} />
          )}
          {!search.loading && !search.error && result && !entries.length && !result.cursor && (
            <EmptyState icon={IconSearch} message={t('results.empty')}>
              {!related && query.range !== '' && <button type="button" className="btn" onClick={() => change({ ...query, range: '', from: null, to: null })}>{t('results.searchAll')}</button>}
            </EmptyState>
          )}
          {result?.timedOut && !search.loading && (
            <Notice tone="warning">
              <span>{result.completeUntil === null ? t('results.timeoutUnknown') : t('results.timeout', { time: formatTime(result.completeUntil, meta.timezone) })}</span>
            </Notice>
          )}
          {result?.cursor && !search.loading && (
            <button type="button" className="btn load-more" onClick={search.more}>{t(result.timedOut ? 'results.continue' : 'results.more')}</button>
          )}
        </div>
      </div>

      {open && selected && (
        <Detail entry={selected} zone={meta.timezone} linkFields={meta.linkFields} terms={terms} caseSensitive={caseSensitive}
          onClose={close} onStep={step} position={{ first: at <= 0, last: at === entries.length - 1 }}
          onFilter={(f) => narrow({ fields: [...filter.fields, f] })}
          onLabel={(label, value) => narrow({ labels: { ...filter.labels, [label]: [value] } })}
          onRelated={(field, value) => { close(); change({ ...query, related: { field, value, scope: 'field' } }); }} />
      )}
      {saving && <SaveDialog kind={saving} query={query} meta={meta} onClose={() => setSaving(null)} />}
    </div>
  );
}
