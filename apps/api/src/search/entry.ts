import { PREVIEW_CHARS, type FieldValue } from '@tailgrain/shared';
import type { LogFile, ParsedLine } from '../contracts.ts';
import { normalizeLevel, stripAnsi } from '../formats/index.ts';
import type { Candidate } from './match.ts';
import type { RawEntry } from './types.ts';

const MAX_FIELDS = 100;
const MAX_FIELD_CHARS = 1000;

const pathLevels = new WeakMap<Record<string, string>, string | null>();
function pathLevel(labels: Record<string, string>): string | null {
  let level = pathLevels.get(labels);
  if (level === undefined) {
    level = Object.hasOwn(labels, 'level') ? normalizeLevel(labels['level']) : null;
    pathLevels.set(labels, level);
  }
  return level;
}

/** Continuation lines of container logs are wrapped like the first one. */
function unwrap(format: string, line: string): string {
  if (format === 'cri') return line.replace(/^\S+ std(?:out|err) [FP] ?/, '');
  if (format !== 'docker-json') return line;
  try {
    const { log } = JSON.parse(line) as { log?: unknown };
    return typeof log === 'string' ? log.replace(/\r?\n$/, '') : line;
  } catch {
    return line;
  }
}

/** `lines`: raw lines, the first one is the head of the entry. */
export function toCandidate(file: LogFile, format: string, parsed: ParsedLine | null, lines: string[]): Candidate {
  const clean = lines.length === 1 ? stripAnsi(lines[0]!) : stripAnsi(lines.join('\n'));
  const head = parsed ?? { time: null, level: null, message: stripAnsi(lines[0] ?? ''), fields: {} };
  let rest = '';
  if (lines.length > 1) {
    const wrapped = format === 'docker-json' || format === 'cri';
    rest = wrapped
      ? stripAnsi(lines.slice(1).map((line) => unwrap(format, line)).join('\n'))
      : clean.slice(clean.indexOf('\n') + 1);
  }
  return { raw: clean, parsed: head, rest, level: head.level ?? pathLevel(file.labels), labels: file.labels };
}

export function toEntry(
  file: LogFile, offset: number, when: { time: number; estimated: boolean }, candidate: Candidate, truncated: boolean,
): RawEntry {
  const { parsed, rest } = candidate;
  let message = parsed.message.slice(0, PREVIEW_CHARS + 1);
  if (rest) message += `\n${rest.slice(0, PREVIEW_CHARS)}`;
  let cut = truncated || message.length > PREVIEW_CHARS;
  message = message.slice(0, PREVIEW_CHARS);
  const fields: Record<string, FieldValue> = {};
  let count = 0;
  for (const [key, value] of Object.entries(parsed.fields)) {
    if (++count > MAX_FIELDS) {
      cut = true;
      break;
    }
    const long = typeof value === 'string' && value.length > MAX_FIELD_CHARS;
    if (long) cut = true;
    fields[key] = long ? value.slice(0, MAX_FIELD_CHARS) : value;
  }
  const entry: RawEntry = {
    ref: { s: file.source, p: file.displayPath, f: file.fingerprint, o: offset },
    time: when.time,
    timeEstimated: when.estimated,
    level: candidate.level,
    source: file.source,
    file: file.displayPath,
    labels: file.labels,
    message,
    fields,
    truncated: cut,
  };
  // Substrings would keep the whole segment in memory.
  return JSON.parse(JSON.stringify(entry)) as RawEntry;
}
