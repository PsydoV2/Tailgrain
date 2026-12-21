import { describe, expect, it } from 'vitest';
import { dateRange } from './date.ts';
import { compileGlob, compilePattern } from './pattern.ts';
import { stripRotation } from './rotation.ts';

const labels = (pattern: string, path: string) => compilePattern(pattern).match(path)?.labels ?? null;

describe('compilePattern', () => {
  it('covers the patterns of the concept', () => {
    expect(labels('{app}/*.log', 'shop/a.log')).toEqual({ app: 'shop' });
    expect(labels('{app}/*.log', 'shop/x/a.log')).toBeNull();
    expect(labels('{app}/{date:%Y-%m-%d}/{level}.log', 'shop/2026-03-01/error.log'))
      .toEqual({ app: 'shop', date: '2026-03-01', level: 'error' });
    expect(labels('{service}-{date:%Y%m%d}.log', 'order-api-20260301.log'))
      .toEqual({ service: 'order-api', date: '2026-03-01' });
    expect(labels('{host}/**/{file}.log', 'web1/a.log')).toEqual({ host: 'web1', file: 'a' });
    expect(labels('{host}/**/{file}.log', 'web1/x/y/a.log')).toEqual({ host: 'web1', file: 'a' });
    const archive = '{app}/{date:%Y-%m-%d}.tar.gz!/**/{level}.log';
    expect(labels(archive, 'shop/2026-03-01.tar.gz!/var/log/info.log'))
      .toEqual({ app: 'shop', date: '2026-03-01', level: 'info' });
    expect(compilePattern(archive).matchOuter('shop/2026-03-01.tar.gz')?.labels.date).toBe('2026-03-01');
    expect(labels('**/{level}.log', 'a.zip!/info.log')).toBeNull();
  });

  it('requires equal values for repeated names and valid dates', () => {
    expect(labels('{app}/{app}.log', 'a/a.log')).toEqual({ app: 'a' });
    expect(labels('{app}/{app}.log', 'a/b.log')).toBeNull();
    expect(labels('{date}.log', '2026-02-30.log')).toBeNull();
    expect(labels('{date:%d%b%y}.log', '05Mar26.log')).toEqual({ date: '2026-03-05' });
    expect(labels('{date:%Y/%j}.log', '2026/032.log')).toEqual({ date: '2026-02-01' });
  });

  it('does not backtrack catastrophically', () => {
    const started = performance.now();
    expect(labels(`${'*a'.repeat(12)}b`, 'a'.repeat(250))).toBeNull();
    expect(labels(`${'{x}{y}'.repeat(6)}{x}b`, 'a'.repeat(250))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('gives one day of tolerance around the date in the zone', () => {
    const range = dateRange({ year: 2026, month: 3, day: 29 }, 'Europe/Berlin');
    expect(range.dateFrom).toBe(Date.parse('2026-03-28T00:00:00+01:00'));
    expect(range.dateTo).toBe(Date.parse('2026-03-31T00:00:00+02:00'));
  });
});

it('matches exclude globs and strips rotation suffixes', () => {
  expect(compileGlob('**/x.log')('x.log')).toBe(true);
  expect(compileGlob('**/x.log')('a/b/x.log')).toBe(true);
  expect(compileGlob('tmp/**')('tmp/a/b')).toBe(true);
  expect(compileGlob('a?.log')('ab.log')).toBe(true);
  expect(compileGlob('*.log')('a/b.log')).toBe(false);
  for (const name of ['app.log', 'app.log.1', 'app.log.2.gz', 'app.log-20260101', 'app.log-20260101.gz',
    'app.log.2026-01-01.gz', 'app.log.gz']) {
    expect(stripRotation(`d.1/${name}`)).toBe('d.1/app.log');
  }
  expect(stripRotation('2026-01-01.log')).toBe('2026-01-01.log');
});
