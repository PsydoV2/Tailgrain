import type { SearchFilter } from '@tailgrain/shared';
import { formatFieldFilter, parseFieldFilter } from './field-filter';

export interface QueryState {
  /** presets null = the default presets. */
  filter: Omit<SearchFilter, 'presets'> & { presets: string[] | null };
  /** `15m`, `24h`, `7d`, '' = all time, 'custom' = from/to. */
  range: string;
  from: number | null;
  to: number | null;
  archives: boolean;
  columns: string[];
  related: { field: string; value: string; scope: 'field' | 'text' } | null;
}

export const DEFAULT_RANGE = '24h';

export function emptyQuery(): QueryState {
  return {
    filter: { sources: [], labels: {}, levels: [], fields: [], q: '', regex: false, case: false, exclude: '', presets: null },
    range: DEFAULT_RANGE,
    from: null,
    to: null,
    archives: false,
    columns: [],
    related: null,
  };
}

export function encodeQuery(s: QueryState): string {
  const p = new URLSearchParams();
  const f = s.filter;
  if (f.q) p.set('q', f.q);
  if (f.regex) p.set('rx', '1');
  if (f.case) p.set('cs', '1');
  if (f.exclude) p.set('x', f.exclude);
  for (const v of f.sources) p.append('src', v);
  for (const [label, values] of Object.entries(f.labels)) for (const v of values) p.append(`l.${label}`, v);
  for (const v of f.levels) p.append('lv', v);
  for (const v of f.fields) p.append('f', formatFieldFilter(v));
  if (f.presets) for (const v of f.presets.length ? f.presets : ['']) p.append('p', v);
  if (s.range !== DEFAULT_RANGE) p.set('r', s.range);
  if (s.range === 'custom') {
    if (s.from !== null) p.set('from', String(s.from));
    if (s.to !== null) p.set('to', String(s.to));
  }
  if (s.archives) p.set('ar', '1');
  for (const v of s.columns) p.append('col', v);
  if (s.related) {
    p.set('rf', s.related.field);
    p.set('rv', s.related.value);
    if (s.related.scope === 'text') p.set('rs', 'text');
  }
  return p.toString();
}

export function decodeQuery(query: string): QueryState {
  const p = new URLSearchParams(query);
  const s = emptyQuery();
  const f = s.filter;
  f.q = p.get('q') ?? '';
  f.regex = p.get('rx') === '1';
  f.case = p.get('cs') === '1';
  f.exclude = p.get('x') ?? '';
  f.sources = p.getAll('src');
  for (const [key, value] of p) {
    if (key.startsWith('l.')) (f.labels[key.slice(2)] ??= []).push(value);
  }
  f.levels = p.getAll('lv');
  f.fields = p.getAll('f').map(parseFieldFilter).filter((x) => x !== null);
  f.presets = p.has('p') ? p.getAll('p').filter(Boolean) : null;
  s.range = p.get('r') ?? DEFAULT_RANGE;
  const num = (key: string) => {
    const v = p.get(key);
    return v !== null && Number.isFinite(Number(v)) ? Number(v) : null;
  };
  s.from = num('from');
  s.to = num('to');
  s.archives = p.get('ar') === '1';
  s.columns = p.getAll('col');
  const field = p.get('rf');
  const value = p.get('rv');
  if (field && value) s.related = { field, value, scope: p.get('rs') === 'text' ? 'text' : 'field' };
  return s;
}

const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

export function timeWindow(s: QueryState, now: number): { from: number | null; to: number | null } {
  if (s.range === 'custom') return { from: s.from, to: s.to };
  const match = /^(\d+)([mhd])$/.exec(s.range);
  return { from: match ? now - Number(match[1]) * UNIT_MS[match[2]!]! : null, to: null };
}
