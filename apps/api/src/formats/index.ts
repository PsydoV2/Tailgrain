import type { CustomFormat } from '@tailgrain/shared';
import type { CreateFormatRegistry, Detection, LineParser, ParsedLine, ParserContext } from '../contracts.ts';
import { stripAnsi } from './ansi.ts';
import * as b from './builtins.ts';
import { compileCustom } from './custom.ts';
import { parseJson, parseObject } from './json.ts';
import { getZone, parseTime, type TimeContext } from './time.ts';

export { stripAnsi } from './ansi.ts';
export { normalizeLevel } from './level.ts';

type Factory = (ctx: TimeContext, headerLines: string[]) => b.Parse;

const SAMPLE_LINES = 200;
const THRESHOLD = 0.6;
const CONTINUATION =
  /^(?:\s|[}\])"]|#\d|Caused by:|Traceback |\.\.\. \d|During handling |The above exception |\[stacktrace\]|(?:[A-Za-z_$][\w$]*\.)*[\w$]*(?:Error|Exception)\b)/;

/** Typical follow-up line of an entry, e.g. of a stack trace. */
export const looksLikeContinuation = (line: string): boolean => CONTINUATION.test(stripAnsi(line));

// Most specific first: the order decides ties.
const INNER: [string, Factory][] = [
  ['json', (ctx) => (line) => parseJson(line, ctx)],
  ['apache-access', b.apacheAccess],
  ['nginx-error', b.nginxError],
  ['apache-error', b.apacheError],
  ['iis-w3c', b.iisW3c],
  ['syslog-rfc5424', b.syslog5424],
  ['monolog', b.monolog],
  ['python', b.python],
  ['logback', b.logback],
  ['syslog-rfc3164', b.syslog3164],
  ['logfmt', b.logfmt],
  ['generic', b.generic],
];

const clean = (line: string): string => stripAnsi(line.charCodeAt(0) === 0xfeff ? line.slice(1) : line);

/** Container envelopes: the format of the payload is chosen on the first
 *  line which any format understands. */
function envelope(
  unwrap: (line: string) => { log: string; time: number | null; stream: unknown } | null,
  inner: [string, Factory][],
  ctx: TimeContext,
): b.Parse {
  let chosen: b.Parse | null = null;
  let candidates: b.Parse[] | null = null;
  return (line) => {
    const outer = unwrap(line);
    if (!outer) return null;
    const log = clean(outer.log);
    let parsed: ParsedLine | null = null;
    if (chosen) parsed = chosen(log);
    else {
      candidates ??= inner.map(([, factory]) => factory(ctx, []));
      for (const candidate of candidates) {
        const result = candidate(log);
        if (result && (result.time !== null || result.level !== null)) {
          chosen = candidate;
          parsed = result;
          break;
        }
      }
    }
    if (!parsed) {
      if (CONTINUATION.test(log)) return null;
      parsed = { time: null, level: null, message: log, fields: {} };
    }
    parsed.time ??= outer.time;
    if (typeof outer.stream === 'string') parsed.fields.stream ??= outer.stream;
    return parsed;
  };
}

const CRI = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)) (stdout|stderr) [FP](?: (.*))?$/;

/** A valid envelope proves the format, whatever the payload looks like. */
const unwrapDocker = (line: string) => {
  if (!line.startsWith('{') || !line.includes('"log"')) return null;
  const o = parseObject(line);
  return o && typeof o.log === 'string' && typeof o.time === 'string'
    ? { log: o.log, time: o.time, stream: o.stream }
    : null;
};
const ENVELOPES: Record<string, (line: string) => boolean> = {
  'docker-json': (line) => unwrapDocker(line) !== null,
  cri: (line) => CRI.test(line),
};

function dockerJson(ctx: TimeContext, inner: [string, Factory][]): b.Parse {
  return envelope(
    (line) => {
      const o = unwrapDocker(line);
      if (!o) return null;
      const log = o.log.endsWith('\n') ? o.log.slice(0, o.log.endsWith('\r\n') ? -2 : -1) : o.log;
      return { log, time: parseTime(o.time, ctx), stream: o.stream };
    },
    inner,
    ctx,
  );
}

function cri(ctx: TimeContext, inner: [string, Factory][]): b.Parse {
  return envelope(
    (line) => {
      const m = CRI.exec(line);
      return m ? { log: m[3] ?? '', time: parseTime(m[1]!, ctx), stream: m[2] } : null;
    },
    inner,
    ctx,
  );
}

export const BUILTIN_FORMATS: readonly string[] = ['docker-json', 'cri', ...INNER.map(([n]) => n), 'text'];

export const createFormatRegistry: CreateFormatRegistry = (custom: CustomFormat[]) => {
  const own: [string, Factory, number][] = custom.map((f) => [
    f.name,
    compileCustom(f),
    f.type === 'regex' ? f.regex.length : f.columns.length,
  ]);
  // Stable sort: the longer definition counts as more specific.
  own.sort((x, y) => y[2] - x[2]);

  const inner: [string, Factory][] = [...own.map(([n, f]): [string, Factory] => [n, f]), ...INNER];
  const builtins: [string, Factory][] = [
    ['docker-json', (ctx) => dockerJson(ctx, inner)],
    ['cri', (ctx) => cri(ctx, inner)],
    ...INNER,
    ['text', () => b.text],
  ];
  const factories = new Map<string, Factory>(builtins);
  for (const [n, factory] of own) factories.set(n, factory);

  function create(format: string, ctx: ParserContext): LineParser {
    const factory = factories.get(format);
    const name = factory ? format : 'text';
    const time: TimeContext = { zone: getZone(ctx.timezone), referenceTime: ctx.referenceTime };
    const parse = factory ? factory(time, ctx.headerLines) : b.text;
    return {
      format: name,
      multiline: name !== 'text',
      parse(line) {
        try {
          return parse(clean(line));
        } catch {
          return name === 'text' ? b.text(line) : null;
        }
      },
    };
  }

  function score(format: string, lines: string[], ctx: ParserContext): Detection {
    const parser = create(format, ctx);
    let matched = 0;
    let total = 0;
    const envelopeProof = factories.get(format) === builtins.find(([n]) => n === format)?.[1] ? ENVELOPES[format] : undefined;
    for (const line of lines) {
      if (format === 'iis-w3c' && line.startsWith('#')) continue;
      if (envelopeProof) {
        if (envelopeProof(line)) matched++;
        total++;
        continue;
      }
      const result = parser.parse(line);
      // "Convincing": a time or a level, except where the syntax itself is proof.
      if (result && (result.time !== null || result.level !== null || format === 'json' || format === 'iis-w3c')) {
        matched++;
        total++;
      } else if (!CONTINUATION.test(clean(line))) total++;
    }
    return { format, matched, total };
  }

  function detect(sample: string[], ctx: ParserContext): Detection {
    const lines: string[] = [];
    for (const line of sample) {
      if (line.trim()) lines.push(line);
      if (lines.length === SAMPLE_LINES) break;
    }
    const headers = ctx.headerLines.some((l) => l.startsWith('#Fields:')) ? ctx.headerLines : lines;
    const context = { ...ctx, headerLines: headers };
    const best = (names: string[]): Detection | null => {
      let winner: Detection | null = null;
      let ratio = 0;
      for (const format of names) {
        const result = score(format, lines, context);
        const r = result.total ? result.matched / result.total : 0;
        if (r >= THRESHOLD && r > ratio) {
          winner = result;
          ratio = r;
          if (r === 1) break;
        }
      }
      return winner;
    };
    return (
      best(own.map(([n]) => n)) ??
      best(builtins.map(([n]) => n).filter((n) => n !== 'generic' && n !== 'text' && !own.some((o) => o[0] === n))) ??
      best(['generic']) ?? { format: 'text', matched: lines.length, total: lines.length }
    );
  }

  return { names: [...factories.keys()], create, detect };
};
