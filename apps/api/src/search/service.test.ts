import { renameSync, rmSync, utimesSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { previewRequestSchema, type SearchRequestInput } from '@tailgrain/shared';
import { T0, blockedDuring, line, never, setup, type Setup } from './testutil.ts';

let s: Setup;
afterEach(() => s.close());

const messages = (result: { entries: { message: string }[] }) => result.entries.map((e) => e.message);
const SLOW_LINE = `${'a'.repeat(40)}!`;

describe('order and paging', () => {
  it('pages through identical timestamps without gaps or duplicates', async () => {
    s = setup();
    for (const file of ['a.log', 'b.log']) {
      s.put(file, Array.from({ length: 500 }, (_, i) => line(T0, `${file} ${i}`)).join(''));
    }
    for (const order of ['asc', 'desc'] as const) {
      const { entries, pages } = await s.all({ order, limit: 70 });
      expect(pages).toBe(Math.ceil(1000 / 70));
      expect(new Set(messages({ entries })).size).toBe(1000);
      expect(entries).toHaveLength(1000);
    }
  });

  it('keeps byte offsets exact with umlauts and emojis', async () => {
    s = setup();
    s.put('a.log', line(T0, 'Größe äöü 😀') + line(T0 + 1, 'zwei 😀😀 ÜBER') + line(T0 + 2, 'drei'));
    const { entries } = await s.search({ q: 'über' });
    expect(messages({ entries })).toEqual(['zwei 😀😀 ÜBER']);
    const full = await s.service.entry({ ref: entries[0]!.ref, context: 5 }, never());
    expect(JSON.parse(full.entry.raw).msg).toBe('zwei 😀😀 ÜBER');
    expect(messages({ entries: full.before })).toEqual(['Größe äöü 😀']);
    expect(messages({ entries: full.after })).toEqual(['drei']);
  });

  it('reads UTF-16 and CRLF', async () => {
    s = setup();
    const text = `\ufeff${line(T0, 'erste Zeile ü')}${line(T0 + 1, 'zweite')}`.replaceAll('\n', '\r\n');
    s.put('a.log', Buffer.from(text, 'utf16le'));
    const result = await s.search({ q: 'zeile' });
    expect(messages(result)).toEqual(['erste Zeile ü']);
    const full = await s.service.entry({ ref: (await s.search({ q: 'zweite' })).entries[0]!.ref, context: 0 }, never());
    expect(full.entry.raw).toBe(line(T0 + 1, 'zweite').trim());
  });

  it('orders plain text by offset, newest first, also while the file grows', async () => {
    s = setup({}, { segmentBytes: 256, marginBytes: 64 });
    const lines = Array.from({ length: 300 }, (_, i) => `plain line ${i}`);
    s.put('a.txt', `${lines.join('\n')}\n`);
    const first = await s.search({ limit: 100 });
    expect(messages(first)).toEqual(lines.slice(200).reverse());
    expect(first.entries[0]!.timeEstimated).toBe(true);
    s.put('a.txt', `${lines.join('\n')}\nnew line\n`);
    utimesSync(s.path('a.txt'), new Date(), new Date(Date.now() + 5000));
    expect(messages(await s.search({ limit: 100, cursor: first.cursor }))).toEqual(lines.slice(100, 200).reverse());
  });

  it('continues after a rename and after compressing', async () => {
    s = setup();
    const content = Array.from({ length: 300 }, (_, i) => line(T0 + i, `m${i}`)).join('');
    s.put('app.log', content);
    const first = await s.search({ limit: 100, archives: true });
    renameSync(s.path('app.log'), s.path('app.log.1'));
    const second = await s.search({ limit: 100, archives: true, cursor: first.cursor });
    rmSync(s.path('app.log.1'));
    s.put('app.log.2.gz', gzipSync(content));
    const third = await s.search({ limit: 100, archives: true, cursor: second.cursor });
    const all = messages({ entries: [...first.entries, ...second.entries, ...third.entries] });
    expect(all).toEqual(Array.from({ length: 300 }, (_, i) => `m${299 - i}`));
    expect(third.cursor).toBeNull();
    const full = await s.service.entry({ ref: first.entries[0]!.ref, context: 1 }, never());
    expect(full.entry.file).toBe('app.log.2.gz');
    expect(full.entry.message).toBe('m299');
    expect(messages({ entries: full.before })).toEqual(['m298']);
  });

  it('rejects manipulated cursors and refs', async () => {
    s = setup();
    s.put('a.log', line(T0, 'one') + line(T0 + 1, 'two'));
    const page = await s.search({ limit: 1 });
    const flip = (token: string) => `${token.slice(0, 30)}${token[30] === 'A' ? 'B' : 'A'}${token.slice(31)}`;
    await expect(s.search({ limit: 1, cursor: flip(page.cursor!) })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_CURSOR' });
    await expect(s.search({ limit: 1, q: 'x', cursor: page.cursor })).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
    await expect(s.search({ cursor: page.entries[0]!.ref })).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
    for (const ref of [flip(page.entries[0]!.ref), 'x', '']) {
      await expect(s.service.entry({ ref, context: 0 }, never())).rejects.toMatchObject({ statusCode: 404 });
    }
    rmSync(s.path('a.log'));
    await expect(s.service.entry({ ref: page.entries[0]!.ref, context: 0 }, never())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('matching', () => {
  it('finds text in continuation lines and returns the whole entry', async () => {
    s = setup();
    s.put('a.log', `${line(T0, 'failed')}  at Foo.bar\n  at Needle.run\n${line(T0 + 1, 'next')}`);
    const result = await s.search({ q: 'needle' });
    expect(messages(result)).toEqual(['failed\n  at Foo.bar\n  at Needle.run']);
    expect(messages(await s.search({ q: 'failed[\\s\\S]*needle', regex: true }))).toHaveLength(1);
    expect(messages(await s.search({ q: 'needle\\.run$', regex: true }))).toHaveLength(1);
    expect(messages(await s.search({ q: 'bar$', regex: true }))).toHaveLength(0);
    expect(messages(await s.search({ q: 'needle', case: true }))).toHaveLength(0);
    expect(messages(await s.search({ exclude: 'needle' }))).toEqual(['next']);
  });

  it('finds text which is split by color codes', async () => {
    s = setup();
    s.put('a.txt', 'one \x1b[31mred\x1b[0mdish\nother\n');
    expect(messages(await s.search({ q: 'reddish' }))).toEqual(['one reddish']);
  });

  it('applies field, level, label and time filters', async () => {
    s = setup();
    s.put('web/a.log', line(T0, 'a', { status: 200, user: { id: 42 } }) + line(T0 + 1000, 'b', { status: 503, level: 'WARNING' }) +
      line(T0 + 2000, 'c', { status: '500', name: 'Straße' }) + line(T0 + 3000, 'd'));
    s.put('api/a.log', line(T0 + 500, 'e', { status: 200 }));
    const find = async (input: SearchRequestInput) => messages(await s.search({ order: 'asc', ...input }));
    const field = (field: string, op: '=' | '!=' | '>' | '>=' | '<' | '<=' | '~', value: string) => ({ fields: [{ field, op, value }] });
    expect(await find(field('status', '>=', '500'))).toEqual(['b', 'c']);
    expect(await find(field('status', '=', '200'))).toEqual(['a', 'e']);
    expect(await find(field('status', '!=', '200'))).toEqual(['b', 'c']);
    expect(await find(field('user.id', '=', '42'))).toEqual(['a']);
    expect(await find(field('name', '~', 'STRASSE'))).toEqual([]);
    expect(await find(field('name', '~', 'stra'))).toEqual(['c']);
    expect(await find(field('level', '=', 'warn'))).toEqual(['b']);
    expect(await find(field('folder', '=', 'api'))).toEqual(['e']);
    expect(await find({ levels: ['WARN'] })).toEqual(['b']);
    expect(await find({ labels: { folder: ['web'] }, from: T0 + 1000, to: T0 + 3000 })).toEqual(['b', 'c']);
  });

  it('hides entries only if all conditions of a preset hold', async () => {
    s = setup({
      presets: [
        { name: 'health', exclude: { text: 'HEALTH', status: '200-399' } },
        { name: 'noise', exclude: { level: ['debug'], status: '404,>=500' } },
        { name: 'path', exclude: { path: '~static', status: '!=500' } },
      ],
    });
    s.put('a.log', line(T0, 'health ok', { status: 204 }) + line(T0 + 1, 'health bad', { status: 500 }) +
      line(T0 + 2, 'dbg', { status: 502, level: 'debug' }) + line(T0 + 3, 'dbg none', { level: 'debug' }) +
      line(T0 + 4, 'asset', { path: '/STATIC/x', status: 200 }));
    const find = async (...presets: string[]) => messages(await s.search({ order: 'asc', presets }));
    expect(await find('health')).toEqual(['health bad', 'dbg', 'dbg none', 'asset']);
    expect(await find('noise')).toEqual(['health ok', 'health bad', 'dbg none', 'asset']);
    expect(await find('path')).toEqual(['health ok', 'health bad', 'dbg', 'dbg none']);
  });

  it('follows a value through all sources in chronological order', async () => {
    s = setup();
    s.put('a.log', line(T0 + 5, 'late', { trace_id: 'abc-1' }) + line(T0 + 6, 'mentions abc-1'));
    s.put('b.log', line(T0, 'early', { trace_id: 'abc-1' }) + line(T0 + 1, 'other', { trace_id: 'abc-10' }));
    const related = { field: 'trace_id', value: 'abc-1', archives: false, cursor: null };
    expect(messages(await s.service.related({ ...related, scope: 'field' }, never()))).toEqual(['early', 'late']);
    expect(messages(await s.service.related({ ...related, scope: 'text' }, never()))).toEqual(['early', 'other', 'late', 'mentions abc-1']);
  });

  it('reports archives in range and searches them on request', async () => {
    s = setup();
    s.put('a.log', line(T0, 'plain'));
    s.put('b.log.1.gz', gzipSync(line(T0 + 1, 'packed')));
    const without = await s.search();
    expect(messages(without)).toEqual(['plain']);
    expect(without.archivesAvailable).toBe(true);
    const packed = await s.search({ archives: true });
    expect(messages(packed)).toEqual(['packed', 'plain']);
    expect(packed.archivesAvailable).toBe(false);
  });

  it('cuts long lines and entries instead of failing', async () => {
    s = setup({ limits: { max_line_bytes: 1024, max_entry_bytes: 4096 } });
    s.put('a.log', `${line(T0, 'start')}${'  at some.frame\n'.repeat(2000)}${line(T0 + 1, 'end')}${'x'.repeat(100_000)}\n${line(T0 + 2, 'last')}`);
    const { entries } = await s.search({ order: 'asc' });
    expect(entries.map((e) => [e.message.slice(0, 5), e.truncated])).toEqual([['start', true], ['end\nx', true], ['last', false]]);
    const full = await s.service.entry({ ref: entries[0]!.ref, context: 0 }, never());
    expect(full.entry.raw.length).toBeLessThanOrEqual(4096);
    expect(full.entry.truncated).toBe(true);
  });

  it('skips the directives of IIS logs', async () => {
    s = setup();
    const head = '#Software: IIS\n#Fields: date time cs-method cs-uri-stem sc-status\n';
    s.put('a.log', `${head}2026-01-10 12:00:00 GET /a 200\n${head}2026-01-10 12:00:01 GET /b 500\n`);
    const { entries } = await s.search({ order: 'asc' });
    expect(entries.map((e) => e.fields['cs-uri-stem'])).toEqual(['/a', '/b']);
    expect(entries.some((e) => e.message.includes('#'))).toBe(false);
  });
});

describe('protection', () => {
  it('stops a blocking search pattern and keeps working', async () => {
    s = setup({}, { silenceMs: 600 });
    s.put('a.txt', `${SLOW_LINE}\n`);
    const { blocked } = await blockedDuring(() =>
      expect(s.search({ q: '(a+)+$', regex: true })).rejects.toMatchObject({ statusCode: 422, code: 'PATTERN_TOO_SLOW' }));
    expect(blocked).toBeLessThan(500);
    expect((await s.search({ q: 'aaa' })).entries).toHaveLength(1);
    await expect(s.search({ q: '(', regex: true })).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_REGEX' });
  });

  it('limits a blocking format to its source in the overviews', async () => {
    s = setup({}, { silenceMs: 600 });
    s.put('bad/a.txt', `${SLOW_LINE}\n`);
    s.put('good/a.log', line(T0, 'fine', { status: 1 }));
    const slow = { name: 'slow', type: 'regex' as const, regex: '^(?<message>(a+)+)$' };
    s.change({
      sources: [{ name: 'bad', root: s.path('bad'), format: 'slow' }, { name: 'good', root: s.path('good') }],
      formats: [slow],
    });
    const { blocked } = await blockedDuring(async () => {
      const { sources, directories } = await s.service.sources();
      expect(sources[0]!.problems).toContainEqual({ code: 'FORMAT_TOO_SLOW', source: 'bad' });
      expect(sources[1]!.files[0]).toMatchObject({ format: 'json', hitRate: 1, from: T0, to: T0 });
      expect(directories).toHaveLength(3);
      const meta = await s.service.meta();
      expect(meta.fields).toContain('status');
      expect(meta.sources).toEqual(['bad', 'good']);
      const preview = s.service.preview(previewRequestSchema.parse({
        source: { name: 'x', root: s.path('bad'), format: 'slow' }, formats: [slow],
      }));
      await expect(preview).rejects.toMatchObject({ code: 'PATTERN_TOO_SLOW' });
    });
    expect(blocked).toBeLessThan(500);
    expect((await s.search({ sources: ['good'] })).entries).toHaveLength(1);
  });

  it('previews unsaved sources', async () => {
    s = setup();
    s.put('2026/web.log', line(T0, 'one') + line(T0 + 1, 'two'));
    s.put('2026/web.txt', 'hello\n');
    const preview = (source: object) =>
      s.service.preview(previewRequestSchema.parse({ source: { name: 'new', root: s.root, ...source }, limit: 3 }));
    const auto = await preview({ paths: ['{year}/{app}.log'] });
    expect(auto).toMatchObject({ filesMatched: 1, filesUnmatched: 1, unmatched: ['2026/web.txt'] });
    expect(auto.labels['app']).toEqual(['web']);
    expect(auto.lines.map((l) => [l.message, l.time])).toEqual([['one', T0], ['two', T0 + 1]]);
    const text = await preview({ format: 'text' });
    expect(text.lines).toHaveLength(3);
    expect(text.lines.map((l) => l.raw)).toContain(line(T0, 'one').trim());
  });

  it('aborts a search and queues further ones', async () => {
    s = setup({ limits: { concurrent_searches: 1 } }, { silenceMs: 60_000 });
    s.put('a.txt', `${SLOW_LINE}\n`);
    const controller = new AbortController();
    const running = s.service.search(
      { ...(await import('@tailgrain/shared')).searchRequestSchema.parse({ q: '(a+)+$', regex: true }) }, { signal: controller.signal });
    const failed = expect(running).rejects.toMatchObject({ code: 'ABORTED' });
    const queued = s.search({ q: 'aaa' });
    setTimeout(() => controller.abort(), 300);
    await failed;
    expect((await queued).entries).toHaveLength(1);
  });

  it('answers 429 when no slot becomes free', async () => {
    s = setup({ limits: { concurrent_searches: 1 } }, { silenceMs: 7000 });
    s.put('a.txt', `${SLOW_LINE}\n`);
    const blocked = expect(s.search({ q: '(a+)+$', regex: true })).rejects.toMatchObject({ code: 'PATTERN_TOO_SLOW' });
    await expect(s.search({ q: 'aaa' })).rejects.toMatchObject({ statusCode: 429, code: 'TOO_MANY_SEARCHES' });
    await blocked;
  }, 20_000);
});
