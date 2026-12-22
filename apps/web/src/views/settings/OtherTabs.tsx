import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { settingsSchema, type Limits, type MetaResponse, type Preset, type Settings, type SettingsHistoryResponse, type View } from '@tailgrain/shared';
import { api, apiUrl } from '../../lib/api';
import { diffValues } from '../../lib/diff';
import { emptyQuery, type QueryState } from '../../lib/url-state';
import { formatTime } from '../../lib/time';
import { t } from '../../i18n';
import { Check, CsvInput, ErrorNotice, Field, Lines, Notice } from '../../components/ui';
import { Select } from '../../components/Select';
import { Popup } from '../../components/Popup';
import { LoadingState } from '../../components/LoadingState';
import { IconDownload, IconUpload } from '../../components/icons';
import { Chips, FilterFields } from '../FilterBar';
import { Master } from './Master';
import { TimezoneInput } from './SourcesTab';
import { lockOf, removeAt, replaceAt, type TabProps } from './common';

export function PresetsTab({ draft, change, locked }: TabProps) {
  return (
    <Master items={draft.presets} addLabel={t('preset.new')} locked={locked} path="presets"
      create={(name): Preset => ({ name, default: false, exclude: { level: ['debug'] } as Preset['exclude'] })}
      onChange={(presets) => change({ ...draft, presets })}>
      {(preset, set) => <PresetEditor preset={preset} set={set} />}
    </Master>
  );
}

function PresetEditor({ preset, set }: { preset: Preset; set: (p: Preset) => void }) {
  const { level, text, regex, ...fields } = preset.exclude;
  // Kept locally so that a row survives while its name is still empty.
  const [rows, setRows] = useState(() => Object.entries(fields) as [string, string][]);
  const write = (part: { level?: string[]; text?: string; regex?: string }, nextRows = rows) => {
    const next = { level, text, regex, ...part };
    const exclude: Preset['exclude'] = Object.fromEntries(nextRows.filter(([k]) => k && !['level', 'text', 'regex'].includes(k)));
    if (next.level?.length) exclude.level = next.level;
    if (next.text) exclude.text = next.text;
    if (next.regex) exclude.regex = next.regex;
    set({ ...preset, exclude });
  };
  const setFields = (next: [string, string][]) => {
    setRows(next);
    write({}, next);
  };
  return (
    <>
      <p className="muted">{t('preset.help')}</p>
      <Check label={t('preset.default')} checked={preset.default} onChange={(v) => set({ ...preset, default: v })} />
      <Field label={t('preset.levels')}>{(id) => <CsvInput id={id} value={level ?? []} onChange={(v) => write({ level: v })} />}</Field>
      <Field label={t('preset.text')}>{(id) => <input id={id} type="text" value={text ?? ''} onChange={(e) => write({ text: e.target.value })} />}</Field>
      <Field label={t('preset.regex')}>{(id) => <input id={id} type="text" className="mono" value={regex ?? ''} onChange={(e) => write({ regex: e.target.value })} />}</Field>
      <h3>{t('preset.fields')}</h3>
      {rows.map(([k, v], i) => (
        <div className="filters-row" key={i}>
          <input type="text" aria-label={t('fmt.field')} placeholder={t('fmt.field')} value={k} onChange={(e) => setFields(replaceAt(rows, i, [e.target.value, v]))} />
          <input type="text" className="grow mono" aria-label={t('preset.value')} placeholder={t('preset.value')} value={v} onChange={(e) => setFields(replaceAt(rows, i, [k, e.target.value]))} />
          <button type="button" className="btn" onClick={() => setFields(removeAt(rows, i))}>{t('common.remove')}</button>
        </div>
      ))}
      <button type="button" className="btn" onClick={() => setFields([...rows, ['', '']])}>+ {t('common.add')}</button>
    </>
  );
}

export function ViewsTab({ draft, change, locked }: TabProps) {
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api<MetaResponse>('/api/meta') });
  if (meta.error) return <ErrorNotice error={meta.error} />;
  if (!meta.data) return <LoadingState />;
  const known = { ...meta.data, presets: draft.presets };
  return (
    <Master items={draft.views} addLabel={t('view.new')} locked={locked} path="views"
      create={(name): View => ({ name, filter: { ...emptyQuery().filter, presets: [] }, range: '24h', columns: [] })}
      onChange={(views) => change({ ...draft, views })}>
      {(view, set) => {
        const query: QueryState = { ...emptyQuery(), filter: view.filter, range: view.range, columns: view.columns };
        const apply = (q: QueryState) => set({
          ...view,
          filter: { ...q.filter, presets: q.filter.presets ?? [] },
          // Views only store relative ranges.
          range: q.range === 'custom' ? view.range : q.range,
          columns: q.columns,
        });
        return (
          <>
            <FilterFields query={query} meta={known} onChange={apply} />
            <Chips query={query} meta={known} onChange={apply} />
            <Field label={t('view.range')}>{(id) => <input id={id} type="text" pattern="\d+[mhd]" value={view.range} onChange={(e) => set({ ...view, range: e.target.value })} />}</Field>
            <Field label={t('view.columns')}>{(id) => <CsvInput id={id} value={view.columns} onChange={(columns) => set({ ...view, columns })} />}</Field>
          </>
        );
      }}
    </Master>
  );
}

export function LinksTab({ draft, change, locked }: TabProps) {
  const lock = lockOf(locked, 'link_fields');
  return (
    <Field label={t('set.links')} help={lock ? t('set.locked', { variable: lock }) : t('links.help')}>
      {(id) => <Lines id={id} rows={8} disabled={!!lock} value={draft.link_fields} onChange={(link_fields) => change({ ...draft, link_fields })} />}
    </Field>
  );
}

export function GeneralTab({ draft, change, locked, query }: TabProps) {
  const g = draft.general;
  const set = (part: Partial<Settings['general']>) => change({ ...draft, general: { ...g, ...part } });
  const proxy = query.get('proxy');
  const lock = (key: string) => lockOf(locked, `general.${key}`);
  const help = (key: string, text?: string) => {
    const variable = lock(key);
    return variable ? t('set.locked', { variable }) : text;
  };
  return (
    <div className="stack">
      {proxy && !g.trusted_proxies.includes(proxy) && !lock('trusted_proxies') && (
        <Notice tone="warning">
          <span>{t('gen.proxyExplain', { address: proxy })}</span>
          <button type="button" className="btn" onClick={() => set({ trusted_proxies: [...g.trusted_proxies, proxy] })}>{t('gen.trust')}</button>
        </Notice>
      )}
      <Field label={t('gen.publicUrl')} help={help('public_url', t('gen.publicUrlHelp'))}>
        {(id) => <input id={id} type="text" disabled={!!lock('public_url')} value={g.public_url} onChange={(e) => set({ public_url: e.target.value })} />}
      </Field>
      <Field label={t('gen.timezone')} help={help('timezone')}>
        {(id) => <fieldset className="plain" disabled={!!lock('timezone')}><TimezoneInput id={id} value={g.timezone} onChange={(timezone) => set({ timezone })} /></fieldset>}
      </Field>
      <Field label={t('gen.language')} help={help('language')}>
        {(id) => <Select id={id} disabled={!!lock('language')} value={g.language}
          options={[{ value: 'auto', label: t('gen.auto') }, { value: 'en', label: 'English' }, { value: 'de', label: 'Deutsch' }]}
          onChange={(language) => set({ language })} />}
      </Field>
      <Field label={t('gen.proxies')} help={help('trusted_proxies')}>
        {(id) => <Lines id={id} disabled={!!lock('trusted_proxies')} value={g.trusted_proxies} onChange={(trusted_proxies) => set({ trusted_proxies })} />}
      </Field>
      <div className="field">
        <Check label={t('gen.updates')} disabled={!!lock('update_check')} checked={g.update_check} onChange={(update_check) => set({ update_check })} />
        <span className="subtle">{help('update_check', t('gen.updatesHelp'))}</span>
      </div>
    </div>
  );
}

export function AdvancedTab({ draft, change, locked }: TabProps) {
  const keys = Object.keys(draft.limits) as (keyof Limits)[];
  return (
    <div className="stack">
      <h2>{t('lim.title')}</h2>
      <div className="grid">
        {keys.map((key) => {
          const lock = lockOf(locked, `limits.${key}`);
          const text = key === 'search_timeout';
          return (
            <Field key={key} label={t(`lim.${key}`)} help={lock && t('set.locked', { variable: lock })}>
              {(id) => <input id={id} type={text ? 'text' : 'number'} disabled={!!lock} value={draft.limits[key]}
                onChange={(e) => change({ ...draft, limits: { ...draft.limits, [key]: text ? e.target.value : Number(e.target.value) } })} />}
            </Field>
          );
        })}
      </div>
    </div>
  );
}

export function PasswordTab() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [state, setState] = useState<Error | 'ok' | null>(null);
  const mismatch = repeat !== '' && repeat !== next;
  return (
    <form className="stack" onSubmit={(e) => {
      e.preventDefault();
      if (next !== repeat) return;
      api('/api/password', { current, next }).then(() => { setState('ok'); setCurrent(''); setNext(''); setRepeat(''); }, setState);
    }}>
      <Field label={t('pw.current')}>{(id) => <input id={id} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>
      <Field label={t('pw.next')}>{(id) => <input id={id} type="password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
      <Field label={t('setup.repeat')}>{(id) => <input id={id} type="password" autoComplete="new-password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} />}</Field>
      {mismatch && <p className="error-text" role="alert">{t('setup.mismatch')}</p>}
      {state === 'ok' ? <Notice>{t('pw.changed')}</Notice> : state && <ErrorNotice error={state} />}
      <button type="submit" className="btn btn-primary" disabled={mismatch}>{t('pw.change')}</button>
    </form>
  );
}

export function HistoryTab({ revision, zone, readOnly, onRestored }: { revision: string; zone: string; readOnly: boolean; onRestored: () => void }) {
  const client = useQueryClient();
  const history = useQuery({ queryKey: ['history'], queryFn: () => api<SettingsHistoryResponse>('/api/settings/history') });
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ['history'] });
  }, [client, revision]);
  if (history.error) return <ErrorNotice error={history.error} />;
  if (!history.data) return <LoadingState />;
  return (
    <div className="stack">
      {error && <ErrorNotice error={error} />}
      {!history.data.items.length && <p className="muted">{t('hist.empty')}</p>}
      <ul className="history">
        {history.data.items.map((h) => (
          <li key={h.id}>
            <span>{t('hist.item', { time: formatTime(h.savedAt, zone, false), sources: h.sources, formats: h.formats })}</span>
            <button type="button" className="btn" disabled={readOnly}
              onClick={() => api('/api/settings/history', { id: h.id, revision }).then(onRestored, setError)}>{t('hist.restore')}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const show = (v: unknown) => (v === undefined ? '–' : JSON.stringify(v));

export function TransferTab({ draft, readOnly, onImport }: { draft: Settings; readOnly: boolean; onImport: (s: Settings) => void }) {
  const [incoming, setIncoming] = useState<Settings | null>(null);
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const read = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    try {
      setIncoming(settingsSchema.parse(JSON.parse(await file.text())));
    } catch (err) {
      setError((err as Error).message.slice(0, 500));
    }
  };
  const changes = incoming ? diffValues(draft, incoming) : [];
  return (
    <div className="stack">
      <section className="panel transfer">
        <div><h2>{t('transfer.exportTitle')}</h2><p className="muted">{t('transfer.exportHelp')}</p></div>
        <a className="btn" href={apiUrl('api/settings/export')} download="settings.json"><IconDownload /> {t('transfer.export')}</a>
      </section>
      {!readOnly && (
        <section className="panel stack">
          <div><h2>{t('transfer.import')}</h2><p className="muted">{t('transfer.importHelp')}</p></div>
          {/* The input stays in the label, so that keyboard and screen readers use the native control. */}
          <label className={`dropzone ${over ? 'is-over' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]); }}>
            <input type="file" className="sr-only" accept=".json,application/json" aria-label={t('transfer.choose')}
              onChange={(e) => { const file = e.target.files?.[0]; void read(file); e.target.value = ''; }} />
            <IconUpload />
            <span><strong>{t('transfer.choose')}</strong> {t('transfer.drop')}</span>
          </label>
        </section>
      )}
      {error && <Notice tone="danger">{t('transfer.invalid', { message: error })}</Notice>}
      {incoming && (
        <Popup title={t('transfer.import')} onClose={() => setIncoming(null)}
          footer={changes.length > 0 && <button type="button" className="btn btn-primary" onClick={() => { onImport(incoming); setIncoming(null); }}>{t('transfer.apply')}</button>}>
          <p>{t(changes.length ? 'transfer.diff' : 'transfer.same')}</p>
          <ul className="diff">
            {changes.map((c) => <li key={c.path}><code>{c.path}</code><del>{show(c.before)}</del><ins>{show(c.after)}</ins></li>)}
          </ul>
        </Popup>
      )}
    </div>
  );
}
