import type { FieldValue } from '@tailgrain/shared';

export type Fields = Record<string, FieldValue>;

/** Number only if nothing is lost (no leading zeros, no huge ids). */
export function coerce(value: string): FieldValue {
  const c = value.charCodeAt(0);
  if (!(c === 45 || (c >= 48 && c <= 57)) || value.length > 24) return value;
  const n = Number(value);
  return Math.abs(n) <= Number.MAX_SAFE_INTEGER && String(n) === value ? n : value;
}

export function setField(fields: Fields, key: string, value: FieldValue): void {
  if (key !== '__proto__') fields[key] = value;
}

export function unquote(value: string): string {
  const q = value[0];
  if ((q !== '"' && q !== "'") || value.length < 2 || !value.endsWith(q)) return value;
  const inner = value.slice(1, -1);
  return inner.includes('\\') ? inner.replace(/\\(["'\\])/g, '$1') : inner;
}

const PAIR =
  /(?<![^\s,;([{])([A-Za-z_][\w.-]{0,63})=("[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|[^\s,;)\]}"']+)/g;

/** Plain `key=value` anywhere in a message; existing fields are kept. */
export function collectPairs(message: string, fields: Fields): void {
  if (message.indexOf('=') < 0) return;
  PAIR.lastIndex = 0;
  let m: RegExpExecArray | null;
  for (let n = 0; n < 64 && (m = PAIR.exec(message)); n++) {
    if (!Object.hasOwn(fields, m[1]!)) setField(fields, m[1]!, coerce(unquote(m[2]!)));
  }
}

const SEGMENT = /^\s*([A-Za-z_@][\w.@-]{0,127})\s*=([\s\S]*)$/;

/** key=value segments of a custom format, separator configurable. */
export function splitPairs(message: string, separator: string, onlyHead: boolean, fields: Fields): void {
  if (message.indexOf('=') < 0) return;
  let start = 0;
  while (start <= message.length) {
    let end = message.indexOf(separator, start);
    if (end < 0) end = message.length;
    // A quoted value may contain the separator.
    const eq = message.indexOf('=', start);
    if (eq >= 0 && eq < end) {
      let q = eq + 1;
      while (message[q] === ' ') q++;
      const quote = message[q];
      if (quote === '"' || quote === "'") {
        let close = message.indexOf(quote, q + 1);
        while (close > 0 && message[close - 1] === '\\') close = message.indexOf(quote, close + 1);
        if (close >= end) {
          end = message.indexOf(separator, close + 1);
          if (end < 0) end = message.length;
        }
      }
    }
    const segment = message.slice(start, end);
    start = end + separator.length;
    if (!segment.trim()) continue;
    const m = SEGMENT.exec(segment);
    if (m) {
      const value = m[2]!.trim();
      // With a blank separator `a = b` is not a pair.
      if (!Object.hasOwn(fields, m[1]!)) setField(fields, m[1]!, coerce(unquote(value)));
    } else if (onlyHead) return;
  }
}
