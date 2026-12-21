import { en, type Key } from './en';
import { de } from './de';

export type { Key };
export type Language = 'en' | 'de';
let current: Language = 'en';

export function setLanguage(setting: 'auto' | Language): Language {
  const wanted = setting === 'auto' ? (globalThis.navigator?.language ?? 'en') : setting;
  current = wanted.toLowerCase().startsWith('de') ? 'de' : 'en';
  return current;
}

/** `{name}` placeholders; `count` of 1 picks the `_one` variant if there is one. */
export function t(key: Key, params: Record<string, string | number> = {}): string {
  const table: Record<string, string> = current === 'de' ? de : en;
  const text = (params.count === 1 ? table[`${key}_one`] : undefined) ?? table[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (all, name: string) => (name in params ? String(params[name]) : all));
}
