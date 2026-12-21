// Everything needed to parse one file from any offset.
import type { Settings, Source } from '@tailgrain/shared';
import type { FormatRegistry, LineParser, LogFile, ParsedLine } from '../contracts.ts';
import { FileProblem, matchesFingerprint, type Encoding } from '../files/index.ts';
import { createFormatRegistry, stripAnsi } from '../formats/index.ts';
import { MTIME, Reader } from './reader.ts';
import { TextView, resolveEncoding } from './text.ts';
import type { FormatHint, Tuning } from './types.ts';

const HEADER_LINES = 20;
const SAMPLE_LINES = 200;
const SAMPLE_BYTES = 64 * 1024;
const TAIL_LINES = 50;
const MAX_HINTS = 5000;

/** Surroundings of a running job. */
export interface Env {
  settings: Settings;
  logsRoot: string;
  tuning: Tuning;
  registry: FormatRegistry;
  signal: AbortSignal;
  hints: Map<string, string>;
  /** Learned during this job. */
  learned: FormatHint[];
  /** Reports life; throws if the job was aborted. Call it in every loop. */
  tick: () => void;
}

export function createEnv(base: Pick<Env, 'settings' | 'logsRoot' | 'tuning' | 'signal' | 'tick'>, hints: FormatHint[] = []): Env {
  return { ...base, registry: createFormatRegistry(base.settings.formats), hints: new Map(hints), learned: [] };
}

/** A line which belongs to no entry (`#` directives of W3C logs). */
export const SKIPPED: ParsedLine = { time: null, level: null, message: '', fields: {} };

export interface FileContext {
  file: LogFile;
  reader: Reader;
  encoding: Encoding;
  format: string;
  parser: LineParser;
  /** null = continuation line */
  parse(line: string): ParsedLine | null;
  sample: { text: string; parsed: ParsedLine | null }[];
  /** No line has a time: all entries share `fallback`, ordered by offset. */
  flat: boolean;
  /** Time for entries before the first known time. */
  fallback: number;
  /** Times found in the head of the file. */
  headTimes: number[];
}

const identity = (file: LogFile): string =>
  `${file.source}\0${file.absPath}\0${file.member ?? ''}\0${file.fingerprint}`;

export const sourceOf = (settings: Settings, name: string): Source | undefined =>
  settings.sources.find((s) => s.name === name);

/** Complete lines of a buffer; the last one only at the end of the file. */
export function linesOf(view: TextView, from: number, maxLines: number, maxBytes: number, atEnd: boolean): string[] {
  const lines: string[] = [];
  let at = from;
  while (at < view.text.length && lines.length < maxLines) {
    let end = view.text.indexOf('\n', at);
    if (end < 0) {
      if (!atEnd && lines.length) break;
      end = view.text.length;
    }
    lines.push(trimLine(view.slice(at, end, maxBytes)));
    at = end + 1;
  }
  return lines;
}

export const trimLine = (text: string): string => (text.charCodeAt(text.length - 1) === 13 ? text.slice(0, -1) : text);

export async function openContext(file: LogFile, env: Env, pinnedMtime: number | null = null): Promise<FileContext> {
  const reader = new Reader(file, env.settings.limits.archive_bytes, env.signal);
  try {
    return await inspect(file, reader, env, pinnedMtime);
  } catch (error) {
    await reader.close();
    throw error;
  }
}

async function inspect(file: LogFile, reader: Reader, env: Env, pinnedMtime: number | null): Promise<FileContext> {
  const source = sourceOf(env.settings, file.source)!;
  const { limits, general } = env.settings;
  const head = await reader.read(0, SAMPLE_BYTES);
  if (reader.problem && head.length === 0) throw new FileProblem(reader.problem);
  const encoding = resolveEncoding(source.encoding, head);
  const lines = linesOf(new TextView(head, 0, encoding), 0, SAMPLE_LINES, limits.max_line_bytes, head.length < SAMPLE_BYTES)
    .map((line) => stripAnsi(line.charCodeAt(0) === 0xfeff ? line.slice(1) : line));
  const context = {
    timezone: source.timezone ?? general.timezone,
    referenceTime: file.mtimeMs,
    headerLines: lines.slice(0, HEADER_LINES),
  };
  env.tick();
  let format = source.format;
  if (format === 'auto') {
    const key = identity(file);
    const known = env.hints.get(key);
    if (known === undefined) {
      format = env.registry.detect(lines, context).format;
      if (env.hints.size >= MAX_HINTS) env.hints.clear();
      env.hints.set(key, format);
      env.learned.push([key, format]);
    } else format = known;
  }
  env.tick();
  const parser = env.registry.create(format, context);
  const directives = parser.format === 'iis-w3c';
  const parse = (line: string): ParsedLine | null =>
    directives && (line.charCodeAt(0) === 35 || line.charCodeAt(1) === 35) && /^\ufeff?#/.test(line)
      ? SKIPPED : parser.parse(line);

  // Also settles the inner format of container logs, whatever is read first.
  const sample = lines.map((text) => ({ text, parsed: parse(text) }));
  env.tick();
  const headTimes = sample.flatMap(({ parsed }) => (parsed && parsed.time !== null ? [parsed.time] : []));
  const ctx: FileContext = {
    file, reader, encoding, format: parser.format, parser, parse, sample, headTimes,
    flat: false, fallback: headTimes[0] ?? pinnedMtime ?? MTIME(file),
  };
  if (!headTimes.length) {
    ctx.flat = parser.format === 'text' || (!reader.sequential && (await tailSample(ctx, env)).every((p) => p.time === null));
    // Keep the entries inside the day which the path promises.
    if (file.dateFrom !== null) ctx.fallback = Math.max(ctx.fallback, file.dateFrom);
    if (file.dateTo !== null) ctx.fallback = Math.min(ctx.fallback, file.dateTo - 1);
    if (ctx.flat) {
      ctx.parse = (line) => {
        const parsed = parse(line);
        if (parsed && parsed.time !== null) parsed.time = null;
        return parsed;
      };
    }
  }
  return ctx;
}

/** Entries at the end of a plain file. */
export async function tailSample(ctx: FileContext, env: Env): Promise<ParsedLine[]> {
  const { size } = ctx.file;
  if (size <= SAMPLE_BYTES && ctx.sample.length > 0 && ctx.sample.length < SAMPLE_LINES) {
    return ctx.sample.slice(-TAIL_LINES).flatMap(({ parsed }) => parsed ?? []);
  }
  const start = Math.max(0, size - (size % 2) - SAMPLE_BYTES);
  const view = new TextView(await ctx.reader.read(start, size), start, ctx.encoding);
  const from = start === 0 ? 0 : view.text.indexOf('\n') + 1;
  const lines = linesOf(view, from, Infinity, env.settings.limits.max_line_bytes, true).slice(-TAIL_LINES);
  env.tick();
  return lines.flatMap((line) => ctx.parse(line) ?? []);
}

/** Same content, also after growing, renaming or compressing. */
export async function sameFile(file: LogFile, fingerprint: string): Promise<boolean> {
  if (file.fingerprint === fingerprint) return true;
  // A full fingerprint never changes; only short files can have grown.
  if (/^(?:1024|0):/.test(fingerprint) || file.fingerprint === '') return false;
  return matchesFingerprint(file, fingerprint);
}
