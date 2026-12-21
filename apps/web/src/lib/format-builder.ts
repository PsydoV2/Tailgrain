// Builds a regex from marked ranges of a sample line (KONZEPT.md 5.4, level 2).
// Every repetition is followed by something it cannot (cheaply) overlap and no
// group is repeated, so there is no catastrophic backtracking.

export interface Mark {
  start: number;
  end: number;
  /** Group name: time, level, message, id or an own field. */
  name: string;
}

export const isGroupName = (name: string): boolean => /^[A-Za-z_]\w*$/.test(name);

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const inClass = (c: string): string => c.replace(/[\\\]^-]/g, '\\$&');

/** Characters treated as structure between values. */
const STRONG = `[](){}<>"'|;,:=`;

function gap(text: string): string {
  let out = '';
  const tokens = text.match(/\s+|"[^"]*"|[[\](){}<>"'|;,:=]|[^\s[\](){}<>"'|;,:=]+/g) ?? [];
  tokens.forEach((tok, i) => {
    const next = tokens[i + 1] ?? '';
    if (/^\s+$/.test(tok)) out += '\\s+';
    else if (tok.length > 1 && tok.startsWith('"')) out += '"[^"]*"';
    else if (tok.length === 1 && STRONG.includes(tok)) out += escape(tok);
    else if (next === '=') out += escape(tok);
    else if (/^\d+$/.test(tok)) out += '\\d+';
    else if (tok !== '-' && /^[^A-Za-z0-9]+$/.test(tok)) out += escape(tok);
    else if (next.length === 1 && STRONG.includes(next)) out += `[^\\s${inClass(next)}]+`;
    else out += '\\S+';
  });
  return out;
}

function timePattern(value: string): string {
  return (value.match(/[A-Za-z]+|\d+|\s+|[+-](?=\d{2}:?\d{2}$)|./g) ?? [])
    .map((tok, i, all) => {
      if (/^\d+$/.test(tok)) return '\\d+';
      if (/^\s+$/.test(tok)) return '\\s+';
      // Single letters such as the T and Z of ISO 8601 stay literal.
      if (/^[A-Za-z]+$/.test(tok)) return tok.length === 1 ? tok : '[A-Za-z]+';
      if ((tok === '+' || tok === '-') && i > 0 && /^\d/.test(all[i + 1] ?? '') && /[+-]\d{2}:?\d{2}$/.test(value.slice(-6)) && i >= all.length - 4) return '[+-]';
      return escape(tok);
    })
    .join('');
}

function valuePattern(name: string, value: string, rest: string): string {
  if (name === 'time') return timePattern(value);
  if (name === 'level' && /^[A-Za-z]+$/.test(value)) return '[A-Za-z]+';
  if (!rest) return name === 'message' || /\s/.test(value) ? '.*' : '\\S+';
  if (name !== 'message' && /^\d+$/.test(value) && !/^\d/.test(rest)) return '\\d+';
  const delimiter = rest.trimStart()[0];
  const spaced = /\s/.test(value);
  if (/^\s/.test(rest)) {
    if (!spaced) return '\\S+';
    return delimiter && STRONG.includes(delimiter) && !value.includes(delimiter)
      ? `[^${inClass(delimiter)}]*?`
      : '.*?';
  }
  if (!value.includes(rest[0]!)) return `[^${inClass(rest[0]!)}]*`;
  return '.*?';
}

export function buildRegex(sample: string, marks: Mark[]): string {
  const sorted = [...marks].sort((a, b) => a.start - b.start);
  let out = '^';
  let pos = 0;
  const used = new Set<string>();
  for (const mark of sorted) {
    if (mark.start < pos || mark.end <= mark.start || !isGroupName(mark.name) || used.has(mark.name)) continue;
    used.add(mark.name);
    const value = sample.slice(mark.start, mark.end);
    out += gap(sample.slice(pos, mark.start));
    out += `(?<${mark.name}>${valuePattern(mark.name, value, sample.slice(mark.end))})`;
    pos = mark.end;
  }
  // Close a bounded last value with its delimiter, e.g. `]` after a bracketed time.
  const next = sample[pos];
  if (used.size && next !== undefined && STRONG.includes(next)) out += escape(next);
  return out;
}
