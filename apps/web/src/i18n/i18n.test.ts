import { describe, expect, it } from 'vitest';
import { en } from './en';
import { de } from './de';
import { setLanguage, t } from './index';

describe('i18n', () => {
  it('has the same keys and placeholders in every language', () => {
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      // `_one` variants may drop {count}.
      if (!key.endsWith('_one')) expect(holes(de[key]), key).toEqual(holes(en[key]));
    }
  });
  it('fills placeholders and picks the singular', () => {
    setLanguage('de');
    expect(t('results.count', { count: 1 })).toBe('1 Eintrag');
    expect(t('results.count', { count: 3 })).toBe('3 Einträge');
    setLanguage('en');
  });
});
