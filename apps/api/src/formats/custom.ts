import type { CustomFormat } from '@tailgrain/shared';
import type { ParsedLine } from '../contracts.ts';
import type { Parse } from './builtins.ts';
import { coerce, setField, splitPairs, type Fields } from './fields.ts';
import { normalizeLevel } from './level.ts';
import { compileStrftime, parseTime, type TimeContext } from './time.ts';

type Split = (line: string) => Record<string, string | undefined> | null;

function regexSplit(source: string): Split {
  const regex = new RegExp(source);
  return (line) => {
    const m = regex.exec(line);
    return m ? (m.groups ?? {}) : null;
  };
}

function delimiterSplit(delimiter: string, columns: string[]): Split {
  return (line) => {
    const out: Record<string, string> = {};
    let start = 0;
    for (let i = 0; i < columns.length; i++) {
      let end = line.length;
      if (i < columns.length - 1) {
        end = line.indexOf(delimiter, start);
        if (end < 0) return null;
      }
      const name = columns[i]!;
      if (name && name !== '__proto__') out[name] = line.slice(start, end).trim();
      start = end + delimiter.length;
    }
    return out;
  };
}

/** Returns a factory; regexes are compiled once per format. */
export function compileCustom(format: CustomFormat): (ctx: TimeContext) => Parse {
  let split: Split;
  let strftime: ReturnType<typeof compileStrftime> | null = null;
  let rules: { field: string; regex: RegExp }[];
  try {
    split = format.type === 'regex' ? regexSplit(format.regex) : delimiterSplit(format.delimiter, format.columns);
    if (format.time_format) strftime = compileStrftime(format.time_format);
    rules = format.extract.map((r) => ({ field: r.field, regex: new RegExp(r.regex) }));
  } catch {
    return () => () => null;
  }
  // A delimiter alone matches too much; a broken time column marks a continuation.
  const needsTime = format.type === 'delimiter' && format.columns.includes('time');

  return (ctx) =>
    (line): ParsedLine | null => {
      const groups = split(line);
      if (!groups) return null;
      let time: number | null = null;
      let level: string | null = null;
      let message: string | undefined;
      const fields: Fields = {};
      for (const key in groups) {
        const value = groups[key];
        if (value === undefined) continue;
        if (key === 'time') time = strftime ? strftime(value, ctx) : parseTime(value, ctx);
        else if (key === 'level') level = normalizeLevel(value);
        else if (key === 'message') message = value;
        else setField(fields, key, coerce(value));
      }
      if (needsTime && time === null) return null;
      for (const rule of rules) {
        const { field } = rule;
        if (field === 'level' ? level !== null : field === 'time' ? time !== null : Object.hasOwn(fields, field)) {
          continue;
        }
        const value = rule.regex.exec(line)?.[1];
        if (value === undefined) continue;
        if (field === 'level') level = normalizeLevel(value);
        else if (field === 'time') time = strftime ? strftime(value, ctx) : parseTime(value, ctx);
        else if (field === 'message') message ??= value;
        else setField(fields, field, coerce(value));
      }
      message ??= line;
      if (format.key_values) splitPairs(message, format.key_values.separator, format.key_values.only_head, fields);
      return { time, level, message, fields };
    };
}
