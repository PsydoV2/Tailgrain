// Compares the search with a naive implementation on random logs.
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { SearchRequestInput } from '@tailgrain/shared';
import { T0, line, setup, type Setup } from './testutil.ts';

let s: Setup;
afterEach(() => s.close());

function random(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * n);
  };
}
interface Expected { time: number; id: string; raw: string; status: number }

function makeLog(next: (n: number) => number, file: string, entries: number) {
  const expected: Expected[] = [];
  let content = '';
  let time = T0 + next(600_000);
  for (let i = 0; i < entries; i++) {
    time += next(4) === 0 ? 0 : next(120_000);
    // Slightly out of order, as written by several threads.
    const own = time - next(20_000);
    const id = `${file}#${i}`;
    const status = [200, 404, 500][next(3)]!;
    let raw = line(own, id, { status, note: next(5) === 0 ? 'Grüße 😀' : 'x'.repeat(next(60)) });
    for (let n = next(6) === 0 ? next(12) : 0; n > 0; n--) raw += `  at frame${next(30)} ü\n`;
    content += raw;
    expected.push({ time: own, id, raw, status });
  }
  return { content, expected };
}

const ids = (entries: { message: string }[]) => entries.map((e) => e.message.split('\n')[0]!);

describe('segments', () => {
  const queries: [string, SearchRequestInput, (e: Expected) => boolean][] = [
    ['everything', {}, () => true],
    ['text', { q: 'FRAME7 ' }, (e) => e.raw.includes('frame7 ')],
    ['umlaut', { q: 'GRÜSSE' }, () => false],
    ['umlaut 2', { q: 'grüße' }, (e) => e.raw.includes('Grüße')],
    ['per-line regex', { q: 'frame1\\b.*ü$', regex: true }, (e) => /frame1\b.*ü$/.test(e.raw.trimEnd())],
    ['multi-line regex', { q: 'frame1\\s[^]*frame2', regex: true }, (e) => /frame1\s[^]*frame2/.test(e.raw)],
    ['field', { fields: [{ field: 'status', op: '>=', value: '500' }] }, (e) => e.status >= 500],
    ['field and text', { q: 'frame3', fields: [{ field: 'status', op: '=', value: '404' }] }, (e) => e.status === 404 && e.raw.includes('frame3')],
    ['range', { from: T0 + 3_000_000, to: T0 + 9_000_000 }, (e) => e.time >= T0 + 3_000_000 && e.time < T0 + 9_000_000],
  ];
  it.each([1, 2, 3])('equals the naive result (seed %i)', async (seed) => {
    s = setup({}, { segmentBytes: 1024 * seed, marginBytes: 512 });
    const next = random(seed);
    const expected: Expected[] = [];
    for (const file of ['a.log', 'b.log', 'c.log.gz', 'd.log']) {
      const log = makeLog(next, file, 50 + next(200));
      s.put(file, file.endsWith('.gz') ? gzipSync(log.content) : log.content);
      expected.push(...log.expected);
    }
    for (const [name, input, test] of queries) {
      const wanted = expected.filter(test);
      for (const order of ['asc', 'desc'] as const) {
        const { entries } = await s.all({ ...input, order, archives: true, limit: 37 });
        const got = ids(entries);
        expect([...got].sort(), `${name} ${order}`).toEqual(wanted.map((e) => e.id).sort());
        const times = entries.map((e) => (order === 'asc' ? e.time : -e.time));
        expect(times, `${name} ${order}`).toEqual([...times].sort((a, b) => a - b));
      }
    }
  }, 60_000);

  it('finds the same after timeouts', async () => {
    const limits = (search_timeout: string) => ({ limits: { search_timeout } });
    s = setup(limits('30s'), { segmentBytes: 4096, marginBytes: 512 });
    const next = random(7);
    for (const file of ['a.log', 'b.log', 'c.log.gz']) {
      const { content } = makeLog(next, file, 1500);
      s.put(file, file.endsWith('.gz') ? gzipSync(content) : content);
    }
    for (const order of ['asc', 'desc'] as const) {
      const query = { q: 'frame7', order, archives: true };
      s.change(limits('30s'));
      const complete = await s.all(query);
      expect(complete.timeouts).toBe(0);
      s.change(limits('0ms'));
      const pieces = await s.all(query);
      expect(pieces.timeouts).toBeGreaterThan(3);
      expect(ids(pieces.entries)).toEqual(ids(complete.entries));
    }
  }, 60_000);

  it('names the certain part after a timeout', async () => {
    s = setup({ limits: { search_timeout: '0ms' } }, { segmentBytes: 4096, marginBytes: 512 });
    const { content, expected } = makeLog(random(3), 'a.log', 2000);
    s.put('a.log', content);
    const page = await s.search({ q: 'frame' });
    expect(page.timedOut).toBe(true);
    const certain = expected.filter((e) => e.raw.includes('frame') && e.time > page.completeUntil!);
    expect(ids(page.entries).sort()).toEqual(certain.map((e) => e.id).sort());
  });
});
