import { customFormatSchema } from '@tailgrain/shared';
import { describe, expect, it } from 'vitest';
import type { ParserContext } from '../contracts.ts';
import { BUILTIN_FORMATS, createFormatRegistry, normalizeLevel, stripAnsi } from './index.ts';

const ctx: ParserContext = { timezone: 'UTC', referenceTime: Date.UTC(2026, 11, 21, 12), headerLines: [] };
const registry = createFormatRegistry([]);
const T = Date.UTC(2026, 11, 21, 10, 0, 0);
const IIS_HEADER = '#Fields: date time c-ip cs-method cs-uri-stem sc-status';

interface Sample {
  lines: string[];
  time: number | null;
  level: string | null;
  message: string;
  fields?: Record<string, unknown>;
}

const SAMPLES: Record<string, Sample> = {
  json: {
    lines: ['{"level":40,"time":1797847200000,"msg":"slow","user":{"id":7},"tags":["a"]}'],
    time: T, level: 'warn', message: 'slow', fields: { 'user.id': 7, tags: '["a"]' },
  },
  logfmt: {
    lines: ['ts=2026-12-21T10:00:00Z level=warning msg="disk almost full" used=91 path=/var'],
    time: T, level: 'warn', message: 'disk almost full', fields: { used: 91, path: '/var' },
  },
  'apache-access': {
    lines: [
      '192.0.2.10 - alice [21/Dec/2026:11:00:00 +0100] "GET /a?x=1 HTTP/1.1" 200 512 "-" "curl/8.0"',
      '192.0.2.11 - - [21/Dec/2026:11:00:01 +0100] "POST /b HTTP/1.1" 500 -',
    ],
    time: T, level: null, message: 'GET /a?x=1 HTTP/1.1',
    fields: { ip: '192.0.2.10', user: 'alice', status: 200, bytes: 512, method: 'GET' },
  },
  'nginx-error': {
    lines: ['2026/12/21 10:00:00 [error] 12#34: *5 open() failed, client: 192.0.2.5, server: example.test, request: "GET /x HTTP/1.1"'],
    time: T, level: 'error',
    message: 'open() failed, client: 192.0.2.5, server: example.test, request: "GET /x HTTP/1.1"',
    fields: { pid: 12, client: '192.0.2.5', request: 'GET /x HTTP/1.1' },
  },
  'apache-error': {
    lines: ['[Mon Dec 21 10:00:00.000123 2026] [core:warn] [pid 42:tid 7] [client 192.0.2.9:5000] AH00124: limit reached'],
    time: T, level: 'warn', message: 'AH00124: limit reached', fields: { module: 'core', pid: 42 },
  },
  'iis-w3c': {
    lines: [IIS_HEADER, '2026-12-21 10:00:00 192.0.2.7 GET /index.htm 200'],
    time: T, level: null, message: 'GET /index.htm 200', fields: { 'c-ip': '192.0.2.7', 'sc-status': 200 },
  },
  'syslog-rfc3164': {
    lines: ['<11>Dec 21 10:00:00 web01 sshd[99]: Failed password for root from 192.0.2.1 port=22'],
    time: T, level: 'error', message: 'Failed password for root from 192.0.2.1 port=22',
    fields: { host: 'web01', program: 'sshd', pid: 99, port: 22 },
  },
  'syslog-rfc5424': {
    lines: ['<165>1 2026-12-21T10:00:00Z web01 app 12 ID47 [ex@1 iut="3"] started'],
    time: T, level: 'info', message: 'started', fields: { host: 'web01', 'ex@1.iut': 3 },
  },
  'docker-json': {
    lines: ['{"log":"level=error msg=boom code=7\\n","stream":"stderr","time":"2026-12-21T10:00:00.000000000Z"}'],
    time: T, level: 'error', message: 'boom', fields: { code: 7, stream: 'stderr' },
  },
  cri: {
    lines: ['2026-12-21T10:00:00.000000000Z stdout F {"level":"info","msg":"ready"}'],
    time: T, level: 'info', message: 'ready', fields: { stream: 'stdout' },
  },
  python: {
    lines: ['2026-12-21 10:00:00,000 - app.db - ERROR - query failed', 'Traceback (most recent call last):', '  File "x.py", line 1', 'ValueError: bad'],
    time: T, level: 'error', message: 'query failed', fields: { logger: 'app.db' },
  },
  logback: {
    lines: [
      '2026-12-21T10:00:00.000Z  INFO 1234 --- [shop] [           main] c.e.ShopApp              : Started',
      '2026-12-21 10:00:01.000 [main] ERROR c.e.Repo - failed',
      'java.lang.IllegalStateException: closed',
      '\tat c.e.Repo.find(Repo.java:10)',
      '\t... 3 more',
    ],
    time: T, level: 'info', message: 'Started', fields: { app: 'shop', thread: 'main', logger: 'c.e.ShopApp', pid: 1234 },
  },
  monolog: {
    lines: ['[2026-12-21 10:00:00] production.ERROR: Payment failed {"order":5} []', '[stacktrace]', '#0 /app/a.php(1): run()'],
    time: T, level: 'error', message: 'Payment failed {"order":5} []', fields: { channel: 'production', order: 5 },
  },
  generic: {
    lines: ['2026-12-21 10:00:00 WARN queue length=12'],
    time: T, level: 'warn', message: 'queue length=12', fields: { length: 12 },
  },
  text: { lines: ['just some words', 'and more words'], time: null, level: null, message: 'just some words' },
};

describe('built-in formats', () => {
  it('has a sample for each', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...BUILTIN_FORMATS].sort());
    expect(registry.names).toEqual(expect.arrayContaining([...BUILTIN_FORMATS]));
  });

  for (const [format, s] of Object.entries(SAMPLES)) {
    it(`${format}: parses its sample`, () => {
      const parser = registry.create(format, { ...ctx, headerLines: s.lines.filter((l) => l.startsWith('#')) });
      const entry = parser.parse(s.lines.find((l) => !l.startsWith('#'))!)!;
      expect(entry).toMatchObject({ time: s.time, level: s.level, message: s.message, fields: s.fields ?? {} });
    });
    it(`${format}: is detected and not claimed by another`, () => {
      expect(registry.detect(s.lines, ctx).format).toBe(format);
    });
  }

  it('groups continuation lines', () => {
    const parser = registry.create('logback', ctx);
    expect(SAMPLES.logback!.lines.map((l) => parser.parse(l) !== null)).toEqual([true, true, false, false, false]);
  });

  it('detects a sample which starts inside a stack trace', () => {
    const lines = [...Array<string>(20).fill('\tat c.e.A.b(A.java:1)'), ...SAMPLES.logback!.lines];
    expect(registry.detect(lines, ctx).format).toBe('logback');
  });

  it('strips ANSI colors before parsing', () => {
    const parser = registry.create('generic', ctx);
    expect(parser.parse('2026-12-21 10:00:00 \x1b[31mERROR\x1b[0m red')).toMatchObject({ level: 'error', message: 'red' });
    expect(stripAnsi('\x1b[1;32mok\x1b[0m')).toBe('ok');
  });

  it('keeps huge ids and leading zeros as strings', () => {
    const json = registry.create('json', ctx).parse('{"msg":"m","id":12345678901234567890}')!;
    expect(json.fields.id).toBe('12345678901234567890');
    expect(registry.create('generic', ctx).parse('2026-12-21 10:00:00 a=007 b=1.50 c=5')!.fields).toEqual({
      a: '007', b: '1.50', c: 5,
    });
  });

  it('unknown format falls back to text', () => {
    expect(registry.create('nope', ctx).format).toBe('text');
  });
});

describe('time', () => {
  const at = (value: string, timezone = 'UTC', referenceTime = ctx.referenceTime) =>
    registry.create('json', { timezone, referenceTime, headerLines: [] }).parse(JSON.stringify({ time: value, msg: '' }))!.time;

  it('applies the zone when there is no offset', () => {
    expect(at('2026-12-21 11:00:00', 'Europe/Berlin')).toBe(T);
    expect(at('2026-07-01T12:00:00', 'Europe/Berlin')).toBe(Date.UTC(2026, 6, 1, 10));
    expect(at('2026-12-21T10:00:00Z', 'Europe/Berlin')).toBe(T);
    expect(at('2026-12-21T15:30:00+05:30', 'Europe/Berlin')).toBe(T);
  });

  it('moves a DST gap forward and takes the first of an overlap', () => {
    expect(at('2026-03-29 02:30:00', 'Europe/Berlin')).toBe(Date.UTC(2026, 2, 29, 1, 30));
    expect(at('2026-03-29 03:30:00', 'Europe/Berlin')).toBe(Date.UTC(2026, 2, 29, 1, 30));
    expect(at('2026-10-25 02:30:00', 'Europe/Berlin')).toBe(Date.UTC(2026, 9, 25, 0, 30));
    expect(at('2026-10-25 03:00:00', 'Europe/Berlin')).toBe(Date.UTC(2026, 9, 25, 2));
    expect(at('2026-03-08 02:30:00', 'America/New_York')).toBe(Date.UTC(2026, 2, 8, 7, 30));
    expect(at('2026-11-01 01:30:00', 'America/New_York')).toBe(Date.UTC(2026, 10, 1, 5, 30));
  });

  it('infers the year across new year', () => {
    const ref = Date.UTC(2027, 0, 2);
    expect(at('Dec 31 23:00:00', 'UTC', ref)).toBe(Date.UTC(2026, 11, 31, 23));
    expect(at('Jan  2 10:00:00', 'UTC', ref)).toBe(Date.UTC(2027, 0, 2, 10));
    expect(at('Feb 29 00:00:00', 'UTC', ref)).toBe(Date.UTC(2024, 1, 29));
  });

  it('reads Unix time by magnitude and common spellings', () => {
    for (const value of ['1797847200', '1797847200000', '1797847200000000', '1797847200000000000']) {
      expect(at(value)).toBe(T);
    }
    for (const value of ['21.12.2026 10:00:00', 'Mon, 21 Dec 2026 11:00:00 +0100', '2026/12/21 10:00:00']) {
      expect(at(value)).toBe(T);
    }
    expect(at('2026-13-01 10:00:00')).toBeNull();
  });
});

describe('levels', () => {
  it('normalizes', () => {
    expect(['WARNING', 'W', 40, 'emerg', 'notice', 'audit', '', null].map(normalizeLevel)).toEqual([
      'warn', 'warn', 'warn', 'fatal', 'info', 'AUDIT', null, null,
    ]);
  });
});

describe('custom formats', () => {
  const custom = [
    {
      name: 'piped', type: 'regex',
      regex: '^(?P<time>\\S+ \\S+) \\| (?P<id>\\S+) \\| (?P<level>\\w+) \\| (?P<message>.*)$',
      time_format: '%d.%m.%Y %H:%M:%S', key_values: { separator: ';', only_head: true },
      extract: [{ field: 'order', regex: 'order (\\d+)' }, { field: 'order', regex: '(nope)?' }],
    },
    {
      name: 'semi', type: 'delimiter', delimiter: ';', columns: ['time', 'level', '', 'message'],
      key_values: { separator: ' ' },
    },
  ].map((f) => customFormatSchema.parse(f));
  const own = createFormatRegistry(custom);

  it('regex with id, strftime, head pairs and extract', () => {
    const line = '21.12.2026 10:00:00 | A-1 | AUDIT | user=bob; note="a;b"; order 55 ran; x=1';
    expect(own.create('piped', ctx).parse(line)).toMatchObject({
      time: T, level: 'AUDIT', fields: { id: 'A-1', user: 'bob', note: 'a;b', order: 55 },
    });
    expect(own.create('piped', ctx).parse(line)!.fields.x).toBeUndefined();
    expect(own.detect([line, '  trace'], ctx).format).toBe('piped');
  });

  it('delimiter skips columns and keeps the rest', () => {
    const line = '2026-12-21 10:00:00;warn;skip;a k="v w" n=3; tail';
    const entry = own.create('semi', ctx).parse(line)!;
    expect(entry).toMatchObject({ time: T, level: 'warn', message: 'a k="v w" n=3; tail' });
    expect(entry.fields).toEqual({ k: 'v w', n: '3;' });
    expect(own.create('semi', ctx).parse('at x;y;z;w')).toBeNull();
    expect(own.detect([line], ctx).format).toBe('semi');
  });
});

describe('robustness', () => {
  let seed = 1;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const noise = () => Buffer.from(Array.from({ length: random(200) }, () => random(256))).toString('latin1');

  it('never throws on noise or truncated lines', () => {
    const lines = Object.values(SAMPLES).flatMap((s) => s.lines);
    const inputs = [
      ...Array.from({ length: 500 }, noise),
      ...lines.flatMap((l) => Array.from({ length: l.length }, (_, i) => l.slice(0, i))),
      ...lines.map((l) => l.slice(0, 20) + noise()),
      '{"__proto__":{"a":1},"msg":"x"}',
    ];
    for (const format of BUILTIN_FORMATS) {
      const parser = registry.create(format, { ...ctx, headerLines: [IIS_HEADER] });
      for (const input of inputs) expect(() => parser.parse(input)).not.toThrow();
    }
    expect(() => registry.detect(inputs.slice(0, 300), ctx)).not.toThrow();
  });

  it('stays linear on long hostile lines', () => {
    const inputs = ['a="'.repeat(20_000), '['.repeat(60_000), 'x=1 '.repeat(20_000) + '"', ' '.repeat(60_000)];
    const started = performance.now();
    for (const format of BUILTIN_FORMATS) {
      const parser = registry.create(format, ctx);
      for (const input of inputs) {
        parser.parse(input);
        parser.parse(`2026-12-21 10:00:00 ERROR [t] a.b - ${input}`);
      }
    }
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
