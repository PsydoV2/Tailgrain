import type { Settings } from '@tailgrain/shared';

export interface Change { path: string; before: unknown; after: unknown }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Named lists (sources, formats, ...) are compared by name, objects by key. */
export function diffValues(before: unknown, after: unknown, path = ''): Change[] {
  if (same(before, after)) return [];
  const named = (v: unknown): v is { name: string }[] => Array.isArray(v) && v.every((x) => isObject(x) && typeof x.name === 'string');
  if (named(before) && named(after)) {
    const map = (list: { name: string }[]) => Object.fromEntries(list.map((x) => [x.name, x]));
    return diffValues(map(before), map(after), path);
  }
  if (isObject(before) && isObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].flatMap((k) => diffValues(before[k], after[k], path ? `${path}.${k}` : k));
  }
  return [{ path, before, after }];
}

/** Applies what the user changed (base -> mine) on top of newer server settings. */
export function reapply(base: Settings, mine: Settings, server: Settings): Settings {
  const pick = <T extends object>(b: T, m: T, s: T): T => {
    const out = { ...s };
    for (const key of Object.keys(m) as (keyof T)[]) if (!same(b[key], m[key])) out[key] = m[key];
    return out;
  };
  return {
    ...pick(base, mine, server),
    general: pick(base.general, mine.general, server.general),
    limits: pick(base.limits, mine.limits, server.limits),
  };
}
