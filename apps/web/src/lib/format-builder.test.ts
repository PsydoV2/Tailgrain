import { describe, expect, it } from 'vitest';
import { buildRegex, segments, trimRange, type Mark } from './format-builder';

function mark(sample: string, values: Record<string, string>): Mark[] {
  let from = 0;
  return Object.entries(values).map(([name, value]) => {
    const start = sample.indexOf(value, from);
    from = start + value.length;
    return { name, start, end: from };
  });
}
const run = (sample: string, values: Record<string, string>, line: string) =>
  new RegExp(buildRegex(sample, mark(sample, values))).exec(line)?.groups;

describe('format builder', () => {
  it('handles nginx access lines', () => {
    const sample = '10.0.0.1 - - [21/Dec/2026:10:00:00 +0100] "GET /index.html HTTP/1.1" 200 512';
    const values = { ip: '10.0.0.1', time: '21/Dec/2026:10:00:00 +0100', status: '200' };
    expect(run(sample, values, sample)).toMatchObject(values);
    expect(run(sample, values, '192.168.1.20 - frank [01/Jan/2027:23:59:59 -0500] "POST /api/a?x=1 HTTP/2.0" 404 0'))
      .toMatchObject({ ip: '192.168.1.20', time: '01/Jan/2027:23:59:59 -0500', status: '404' });
  });
  it('handles bracketed application lines', () => {
    const sample = '[21.12.2026 10:00:00] INFO (abc) text here';
    const values = { time: '21.12.2026 10:00:00', level: 'INFO', id: 'abc', message: 'text here' };
    expect(run(sample, values, sample)).toEqual(values);
    expect(run(sample, values, '[02.01.2027 03:04:05] ERROR (x-99) it (really) broke'))
      .toEqual({ time: '02.01.2027 03:04:05', level: 'ERROR', id: 'x-99', message: 'it (really) broke' });
    expect(run(sample, values, '    at Foo.bar (file.js:1)')).toBeUndefined();
  });
  it('handles pipe separated lines with unmarked columns', () => {
    const sample = '2026-12-21T10:00:00.123Z | INFO | billing | paid invoice';
    const values = { time: '2026-12-21T10:00:00.123Z', level: 'INFO', message: 'paid invoice' };
    expect(run(sample, values, '2027-01-01T00:00:00.000Z | WARN | user-service | a | b'))
      .toMatchObject({ level: 'WARN', message: 'a | b' });
  });
  it('handles syslog', () => {
    const sample = 'Dec 21 10:00:00 web01 sshd[123]: Accepted password';
    const values = { time: 'Dec 21 10:00:00', host: 'web01', process: 'sshd', pid: '123', message: 'Accepted password' };
    expect(run(sample, values, 'Jan  1 00:00:01 db-2 cron[9]: job done'))
      .toEqual({ time: 'Jan  1 00:00:01', host: 'db-2', process: 'cron', pid: '9', message: 'job done' });
  });
  it('fails fast on a long non-matching line', () => {
    const sample = '[21.12.2026 10:00:00] INFO (abc) text';
    const regex = new RegExp(buildRegex(sample, mark(sample, { time: '21.12.2026 10:00:00', level: 'INFO', message: 'text' })));
    const start = Date.now();
    regex.test(`[${'1 '.repeat(20_000)}`);
    expect(Date.now() - start).toBeLessThan(2000);
  });
});

describe('marking', () => {
  it('drops spaces around a selection', () => {
    expect(trimRange('a INFO b', { start: 1, end: 7 })).toEqual({ start: 2, end: 6 });
    expect(trimRange('a   b', { start: 1, end: 4 })).toBeNull();
  });
  it('cuts the sample at marks and selection', () => {
    expect(segments('10:00 INFO text', [{ name: 'time', start: 0, end: 5 }], { start: 3, end: 10 })).toEqual([
      { text: '10:', mark: 'time', selected: false },
      { text: '00', mark: 'time', selected: true },
      { text: ' INFO', mark: null, selected: true },
      { text: ' text', mark: null, selected: false },
    ]);
    expect(segments('', [], null)).toEqual([]);
  });
});
