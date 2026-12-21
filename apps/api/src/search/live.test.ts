import { appendFileSync, copyFileSync, renameSync, truncateSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, it } from 'vitest';
import { searchFilterSchema, type Entry, type Problem, type SettingsInput } from '@tailgrain/shared';
import { blockedDuring, line, never, setup, until, type Setup } from './testutil.ts';

let s: Setup;
afterEach(() => s.close());

const FAST = { livePollMs: 30, liveDiscoverMs: 150, liveHoldMs: 100 };
function follow(filter: object = {}) {
  const entries: Entry[] = [];
  const problems: Problem[] = [];
  const stop = s.service.subscribe(searchFilterSchema.parse(filter), (event, data) => {
    if (event === 'entries') entries.push(...(data as { entries: Entry[] }).entries);
    if (event === 'problem') problems.push(data as Problem);
  });
  return { entries, problems, stop, messages: () => entries.map((e) => e.message) };
}
const now = (msg: string, more = {}) => line(Date.now(), msg, more);
const old = Array.from({ length: 30 }, (_, i) => now(`old ${i}`)).join('');
/** The worker starts at the end of the file, so wait for its first look. */
const started = () => sleep(1200);

it('sends new entries with continuation lines and waits for half lines', async () => {
  s = setup({}, FAST);
  s.put('app.log', old);
  const all = follow();
  const some = follow({ q: 'needle' });
  await started();
  appendFileSync(s.path('app.log'), `${now('first')}  at A\n`);
  await sleep(40);
  appendFileSync(s.path('app.log'), '  at needle\n');
  await until(() => all.entries.length === 1);
  expect(all.messages()).toEqual(['first\n  at A\n  at needle']);
  expect(some.messages()).toEqual(all.messages());
  const next = now('größer 😀');
  const bytes = Buffer.from(next);
  appendFileSync(s.path('app.log'), bytes.subarray(0, bytes.length - 12));
  await sleep(300);
  expect(all.entries).toHaveLength(1);
  appendFileSync(s.path('app.log'), bytes.subarray(bytes.length - 12));
  await until(() => all.entries.length === 2);
  expect(all.messages()[1]).toBe('größer 😀');
  const full = await s.service.entry({ ref: all.entries[1]!.ref, context: 0 }, never());
  expect(`${full.entry.raw}\n`).toBe(next);
});

it('follows rename, copytruncate and new files without loss or repetition', async () => {
  s = setup({}, FAST);
  s.put('app.log', old);
  const live = follow();
  await started();
  const add = (file: string, msg: string) => appendFileSync(s.path(file), now(msg));
  add('app.log', 'one');
  await until(() => live.entries.length === 1);
  add('app.log', 'two');
  renameSync(s.path('app.log'), s.path('app.log.1'));
  add('app.log.1', 'three');
  add('app.log', 'four');
  await until(() => live.entries.length === 4);
  copyFileSync(s.path('app.log'), s.path('app.log.2'));
  truncateSync(s.path('app.log'));
  await sleep(300);
  add('app.log', 'five');
  await until(() => live.entries.length === 5);
  add('new.log', 'six');
  await until(() => live.entries.length === 6);
  await sleep(400);
  expect(live.messages().sort()).toEqual(['five', 'four', 'one', 'six', 'three', 'two']);
}, 15_000);

it('does not repeat a copy that is seen while it is still written', async () => {
  s = setup({}, FAST);
  s.put('app.log', old);
  const live = follow();
  await started();
  s.put('app.log.1', '');
  await sleep(400);
  appendFileSync(s.path('app.log.1'), old.slice(0, 1500));
  await sleep(400);
  appendFileSync(s.path('app.log.1'), old.slice(1500));
  s.put('empty.log', '');
  await sleep(400);
  expect(live.messages()).toEqual([]);
  appendFileSync(s.path('empty.log'), now('fresh'));
  await until(() => live.entries.length > 0);
  await sleep(300);
  expect(live.messages()).toEqual(['fresh']);
}, 15_000);

const SLOW = `${'a'.repeat(40)}!\n`;

it('suspends only the subscriber with a blocking pattern', async () => {
  s = setup({}, { ...FAST, silenceMs: 600 });
  s.put('app.txt', 'start\n'.repeat(30));
  const good = follow();
  const bad = follow({ q: '(a+)+$', regex: true });
  await started();
  const { blocked } = await blockedDuring(async () => {
    appendFileSync(s.path('app.txt'), SLOW);
    await until(() => bad.problems.length === 1);
    await until(() => good.entries.length === 1);
  });
  expect(blocked).toBeLessThan(500);
  expect(good.problems).toEqual([]);
  appendFileSync(s.path('app.txt'), 'after\n');
  await until(() => good.entries.length === 2);
  expect(good.messages()).toEqual([SLOW.trim(), 'after']);
}, 20_000);

it('suspends only the source with a blocking format', async () => {
  s = setup({}, { ...FAST, silenceMs: 600 });
  s.put('bad/a.txt', 'start\n');
  s.put('good/a.txt', 'start\n');
  const settings: SettingsInput = {
    sources: [{ name: 'bad', root: s.path('bad'), format: 'slow' }, { name: 'good', root: s.path('good') }],
    formats: [{ name: 'slow', type: 'regex', regex: '^(?<message>(a+)+)$' }],
  };
  s.change(settings);
  const live = follow();
  const other = follow({ sources: ['good'] });
  await started();
  appendFileSync(s.path('bad/a.txt'), SLOW);
  await until(() => live.problems.length === 1);
  expect(live.problems).toEqual([{ code: 'FORMAT_TOO_SLOW', source: 'bad' }]);
  expect(other.problems).toEqual([]);
  appendFileSync(s.path('good/a.txt'), 'hello\n');
  await until(() => live.entries.length === 1 && other.entries.length === 1);
  const { sources } = await s.service.sources();
  expect(sources[0]!.problems[0]).toEqual({ code: 'FORMAT_TOO_SLOW', source: 'bad' });
}, 20_000);
