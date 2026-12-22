import { useState } from 'react';
import type { MetaResponse } from '@tailgrain/shared';
import { emptyQuery, type QueryState } from '../lib/url-state';
import { formatFieldFilter, parseFieldFilter } from '../lib/field-filter';
import { levelClass } from '../lib/level';
import { formatTime, fromLocalInput, toLocalInput } from '../lib/time';
import { t, type Key } from '../i18n';
import { CommitInput, Field, MultiSelect } from '../components/ui';
import { Popover } from '../components/Popover';
import { Select } from '../components/Select';
import { IconSearch, IconX } from '../components/icons';

const RANGES = ['15m', '1h', '24h', '7d', 'all', 'custom'];

export const defaultPresets = (meta: MetaResponse): string[] => meta.presets.filter((p) => p.default).map((p) => p.name);

interface Props { query: QueryState; meta: MetaResponse; onChange: (q: QueryState) => void }

/** The search text with its two switches. */
export function SearchField({ query, onChange }: Omit<Props, 'meta'>) {
  const f = query.filter;
  const set = (part: Partial<QueryState['filter']>) => onChange({ ...query, filter: { ...f, ...part } });
  return (
    <div className="search" role="search">
      <IconSearch />
      <CommitInput id="search" className="mono" aria-label={t('filter.search')} placeholder={t('filter.searchHint')} value={f.q} onCommit={(q) => set({ q })} />
      <kbd aria-hidden="true">/</kbd>
      <button type="button" className="toggle" aria-pressed={f.case} aria-label={t('filter.case')} title={t('filter.case')} onClick={() => set({ case: !f.case })}>Aa</button>
      <button type="button" className="toggle" aria-pressed={f.regex} aria-label={t('filter.regex')} title={t('filter.regex')} onClick={() => set({ regex: !f.regex })}>.*</button>
    </div>
  );
}

/** The inputs; every change is committed immediately, text on Enter or blur. */
export function FilterFields({ query, meta, onChange, open }: Props & { /** Small screens hide the filters until asked for. */ open?: boolean }) {
  const f = query.filter;
  const [field, setField] = useState('');
  const [invalid, setInvalid] = useState(false);
  const set = (part: Partial<QueryState['filter']>) => onChange({ ...query, filter: { ...f, ...part } });
  const presets = f.presets ?? defaultPresets(meta);
  const range = query.range === '' ? 'all' : query.range;
  const ranges = RANGES.includes(range) ? RANGES : [...RANGES, range];

  const addField = () => {
    if (!field.trim()) return;
    const parsed = parseFieldFilter(field);
    setInvalid(!parsed);
    if (!parsed) return;
    set({ fields: [...f.fields, parsed] });
    setField('');
  };

  return (
    <div className={`filters ${open ? 'is-open' : ''}`} role="group" aria-label={t('filter.title')}>
      <Select ariaLabel={t('filter.range')} value={range} options={ranges.map((r) => ({ value: r, label: RANGES.includes(r) ? t(`range.${r}` as Key) : r }))}
        onChange={(r) => onChange({ ...query, range: r === 'all' ? '' : r, from: null, to: null })} />
      {query.range === 'custom' && (['from', 'to'] as const).map((edge) => (
        <label key={edge} className="inline">
          {t(`filter.${edge}`)}
          <input type="datetime-local" step="1" value={toLocalInput(query[edge], meta.timezone)}
            onChange={(e) => onChange({ ...query, [edge]: fromLocalInput(e.target.value, meta.timezone) })} />
        </label>
      ))}
      <MultiSelect label={t('filter.levels')} options={meta.levels} selected={f.levels} onChange={(levels) => set({ levels })}
        render={(level) => <span className={levelClass(level)}>{level.toUpperCase()}</span>} />
      <MultiSelect label={t('filter.sources')} options={meta.sources} selected={f.sources} onChange={(sources) => set({ sources })} />
      {Object.entries(meta.labels).map(([label, values]) => (
        <MultiSelect key={label} label={label} options={values} selected={f.labels[label] ?? []}
          onChange={(v) => {
            const labels = { ...f.labels, [label]: v };
            if (!v.length) delete labels[label];
            set({ labels });
          }} />
      ))}
      <Popover label={t('filter.more')} count={f.fields.length + (f.exclude ? 1 : 0)}>
        {() => (
          <div className="pop-form">
            <Field label={t('filter.field')}>
              {(id) => (
                <>
                  <input id={id} type="text" className="mono" aria-invalid={invalid} list="field-names" placeholder={t('filter.fieldHint')}
                    value={field} onChange={(e) => { setField(e.target.value); setInvalid(false); }} onKeyDown={(e) => e.key === 'Enter' && addField()} />
                  <datalist id="field-names">{meta.fields.map((n) => <option key={n} value={`${n}=`} />)}</datalist>
                  {invalid && <span className="error-text" role="alert">{t('filter.fieldInvalid')}</span>}
                  <button type="button" className="btn btn-small" disabled={!field.trim()} onClick={addField}>{t('common.add')}</button>
                </>
              )}
            </Field>
            <Field label={t('filter.exclude')}>
              {(id) => <CommitInput id={id} className="mono" value={f.exclude} onCommit={(exclude) => set({ exclude })} />}
            </Field>
          </div>
        )}
      </Popover>
      {meta.presets.length > 0 && <MultiSelect label={t('filter.presets')} options={meta.presets.map((p) => p.name)} selected={presets} onChange={(v) => set({ presets: v })} />}
      <MultiSelect label={t('filter.columns')} options={meta.fields} selected={query.columns} onChange={(columns) => onChange({ ...query, columns })} />
    </div>
  );
}

/** Everything that currently narrows the result, so nothing is hidden unnoticed. */
export function Chips({ query, meta, onChange }: Props) {
  const f = query.filter;
  const presets = f.presets ?? defaultPresets(meta);
  const without = (part: Partial<QueryState['filter']>) => () => onChange({ ...query, filter: { ...f, ...part } });
  const time = (ms: number | null) => (ms === null ? '…' : formatTime(ms, meta.timezone, false));
  const chips: { key: string; text: string; remove: () => void }[] = [
    ...presets.map((n) => ({ key: `p:${n}`, text: t('filter.preset', { name: n }), remove: without({ presets: presets.filter((x) => x !== n) }) })),
    ...(f.q ? [{ key: 'q', text: f.regex ? `/${f.q}/` : `"${f.q}"`, remove: without({ q: '' }) }] : []),
    ...(f.exclude ? [{ key: 'x', text: t('filter.not', { text: f.exclude }), remove: without({ exclude: '' }) }] : []),
    ...f.sources.map((v) => ({ key: `s:${v}`, text: v, remove: without({ sources: f.sources.filter((x) => x !== v) }) })),
    ...f.levels.map((v) => ({ key: `lv:${v}`, text: v.toUpperCase(), remove: without({ levels: f.levels.filter((x) => x !== v) }) })),
    ...Object.entries(f.labels).flatMap(([label, values]) => values.map((v) => ({
      key: `l:${label}:${v}`, text: `${label}: ${v}`,
      remove: () => {
        const labels = { ...f.labels, [label]: values.filter((x) => x !== v) };
        if (!labels[label]!.length) delete labels[label];
        without({ labels })();
      },
    }))),
    ...f.fields.map((v, i) => ({ key: `f:${i}`, text: formatFieldFilter(v), remove: without({ fields: f.fields.filter((_, n) => n !== i) }) })),
    ...(query.range === 'custom' ? [{ key: 'r', text: `${time(query.from)} – ${time(query.to)}`, remove: () => onChange({ ...query, range: emptyQuery().range, from: null, to: null }) }] : []),
  ];
  if (!chips.length) return null;
  return (
    <ul className="chips">
      {chips.map((c) => (
        <li key={c.key}>
          <span>{c.text}</span>
          <button type="button" aria-label={t('filter.chip', { filter: c.text })} onClick={c.remove}><IconX /></button>
        </li>
      ))}
      <li className="chips-reset">
        <button type="button" onClick={() => onChange({ ...emptyQuery(), filter: { ...emptyQuery().filter, presets: [] }, columns: query.columns })}>{t('filter.reset')}</button>
      </li>
    </ul>
  );
}
