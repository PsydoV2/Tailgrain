import { useState } from 'react';
import type { MetaResponse } from '@tailgrain/shared';
import { emptyQuery, type QueryState } from '../lib/url-state';
import { formatFieldFilter, parseFieldFilter } from '../lib/field-filter';
import { formatTime, fromLocalInput, toLocalInput } from '../lib/time';
import { t, type Key } from '../i18n';
import { Check, CommitInput, MultiSelect } from '../components/ui';
import { FilterChip } from '../components/FilterChip';
import { Select } from '../components/Select';
import { IconX } from '../components/icons';

const RANGES = ['15m', '1h', '24h', '7d', 'all', 'custom'];

export const defaultPresets = (meta: MetaResponse): string[] => meta.presets.filter((p) => p.default).map((p) => p.name);

interface Props { query: QueryState; meta: MetaResponse; onChange: (q: QueryState) => void }

/** The search text with its two switches, part of the header band. */
export function SearchField({ query, onChange }: Omit<Props, 'meta'>) {
  const f = query.filter;
  const set = (part: Partial<QueryState['filter']>) => onChange({ ...query, filter: { ...f, ...part } });
  return (
    <>
      <CommitInput id="search" className="search-input mono" aria-label={t('filter.search')} placeholder={t('filter.searchHint')} value={f.q} onCommit={(q) => set({ q })} />
      <Check label={t('filter.regex')} checked={f.regex} onChange={(regex) => set({ regex })} />
      <Check label={t('filter.case')} checked={f.case} onChange={(c) => set({ case: c })} />
    </>
  );
}

/** The inputs; every change is committed immediately, text on Enter or blur. */
export function FilterFields({ query, meta, onChange }: Props) {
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
    <div className="filters">
      <div className="filters-row">
        <CommitInput className="grow mono" aria-label={t('filter.exclude')} placeholder={t('filter.exclude')} value={f.exclude} onCommit={(exclude) => set({ exclude })} />
        <input type="text" className="grow mono" aria-label={t('filter.field')} aria-invalid={invalid} list="field-names" placeholder={t('filter.fieldHint')}
          value={field} onChange={(e) => { setField(e.target.value); setInvalid(false); }} onKeyDown={(e) => e.key === 'Enter' && addField()} />
        <datalist id="field-names">{meta.fields.map((n) => <option key={n} value={`${n}=`} />)}</datalist>
      </div>
      {invalid && <span className="error-text" role="alert">{t('filter.fieldInvalid')}</span>}
      <div className="filters-row">
        <Select ariaLabel={t('filter.range')} value={range} options={ranges.map((r) => ({ value: r, label: RANGES.includes(r) ? t(`range.${r}` as Key) : r }))}
          onChange={(r) => onChange({ ...query, range: r === 'all' ? '' : r, from: null, to: null })} />
        {query.range === 'custom' && (['from', 'to'] as const).map((edge) => (
          <label key={edge} className="inline">
            {t(`filter.${edge}`)}
            <input type="datetime-local" step="1" value={toLocalInput(query[edge], meta.timezone)}
              onChange={(e) => onChange({ ...query, [edge]: fromLocalInput(e.target.value, meta.timezone) })} />
          </label>
        ))}
        <MultiSelect label={t('filter.sources')} options={meta.sources} selected={f.sources} onChange={(sources) => set({ sources })} />
        <MultiSelect defaultOpen label={t('filter.levels')} options={meta.levels} selected={f.levels} onChange={(levels) => set({ levels })} />
        {Object.entries(meta.labels).map(([label, values]) => (
          <MultiSelect key={label} label={label} options={values} selected={f.labels[label] ?? []}
            onChange={(v) => {
              const labels = { ...f.labels, [label]: v };
              if (!v.length) delete labels[label];
              set({ labels });
            }} />
        ))}
        <MultiSelect label={t('filter.columns')} options={meta.fields} selected={query.columns} onChange={(columns) => onChange({ ...query, columns })} />
      </div>
      {meta.presets.length > 0 && (
        <div className="filters-row" role="group" aria-label={t('filter.presets')}>
          <span className="subtle">{t('filter.presets')}</span>
          {meta.presets.map((p) => (
            <FilterChip key={p.name} label={p.name} active={presets.includes(p.name)}
              onToggle={() => set({ presets: presets.includes(p.name) ? presets.filter((n) => n !== p.name) : [...presets, p.name] })} />
          ))}
        </div>
      )}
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
    ...f.levels.map((v) => ({ key: `lv:${v}`, text: v, remove: without({ levels: f.levels.filter((x) => x !== v) }) })),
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

export function ViewPicker({ meta, onChange }: { meta: MetaResponse; onChange: (q: QueryState) => void }) {
  if (!meta.views.length) return null;
  return (
    <Select ariaLabel={t('filter.views')} value="" options={[{ value: '', label: t('filter.views') }, ...meta.views.map((v) => ({ value: v.name, label: v.name }))]}
      onChange={(name) => {
        const view = meta.views.find((v) => v.name === name);
        if (view) onChange({ ...emptyQuery(), filter: view.filter, range: view.range, columns: view.columns });
      }} />
  );
}
