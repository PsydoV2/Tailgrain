import type { ParsedLine } from '../contracts.ts';
import { setField, type Fields } from './fields.ts';
import { normalizeLevel } from './level.ts';
import { fromEpoch, parseTime, type TimeContext } from './time.ts';

const TIME_KEYS = ['time', 'timestamp', '@timestamp', '@t', 'ts', 'Timestamp', 'datetime', 'date', 't'];
const LEVEL_KEYS = ['level', 'severity', '@l', 'lvl', 'Level', 'levelname', 'loglevel', 'log_level', 'log.level'];
const MESSAGE_KEYS = ['msg', 'message', '@m', '@mt', 'Message', 'MessageTemplate', 'event', 'log'];

/** Parses a line holding one JSON object, keeping huge integers as strings. */
export function parseObject(line: string): Record<string, unknown> | null {
  let start = 0;
  while (line.charCodeAt(start) === 32 || line.charCodeAt(start) === 9) start++;
  if (line.charCodeAt(start) !== 123 /* { */ || !line.trimEnd().endsWith('}')) return null;
  try {
    const value: unknown = /\d{16}/.test(line)
      ? JSON.parse(line, ((_: string, v: unknown, c?: { source?: string }) =>
          typeof v === 'number' && !Number.isSafeInteger(v) && /^-?\d+$/.test(c?.source ?? '')
            ? c!.source
            : v) as (key: string, value: unknown) => unknown)
      : JSON.parse(line);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Nested objects become `user.id`, arrays a JSON string. */
export function flatten(object: object, fields: Fields, prefix = '', depth = 0): void {
  for (const key in object) {
    const value = (object as Record<string, unknown>)[key];
    if (value !== null && typeof value === 'object') {
      if (Array.isArray(value) || depth >= 8) setField(fields, prefix + key, JSON.stringify(value));
      else flatten(value, fields, `${prefix}${key}.`, depth + 1);
    } else setField(fields, prefix + key, value as string);
  }
}

export function parseJson(line: string, ctx: TimeContext): ParsedLine | null {
  const object = parseObject(line);
  if (!object) return null;
  const fields: Fields = {};
  flatten(object, fields);

  let time: number | null = null;
  for (const key of TIME_KEYS) {
    const value = fields[key];
    if (typeof value === 'number') time = fromEpoch(value);
    else if (typeof value === 'string') time = parseTime(value, ctx);
    if (time !== null) {
      delete fields[key];
      break;
    }
  }
  let level: string | null = null;
  for (const key of LEVEL_KEYS) {
    const value = fields[key];
    if (value === undefined || value === null || typeof value === 'boolean') continue;
    level = normalizeLevel(value);
    delete fields[key];
    break;
  }
  let message: string | null = null;
  for (const key of MESSAGE_KEYS) {
    const value = fields[key];
    if (typeof value !== 'string') continue;
    message = value;
    delete fields[key];
    break;
  }
  // Compact Serilog omits the level for Information.
  if (level === null && Object.hasOwn(object, '@t')) level = 'info';
  return { time, level, message: message ?? line, fields };
}
