// Turns a filter into a matcher. Two stages: a cheap necessary condition on
// single raw lines, then the exact test on the parsed entry.
import type { FieldFilter, FieldValue, Preset, SearchFilter } from '@tailgrain/shared';
import type { ParsedLine } from '../contracts.ts';
import { normalizeLevel } from '../formats/index.ts';

export interface Candidate {
  /** Raw entry without ANSI codes, lines joined with \n. */
  raw: string;
  parsed: ParsedLine;
  /** Continuation lines as shown in the message. */
  rest: string;
  level: string | null;
  labels: Record<string, string>;
}

export interface Term { text: string; ignoreCase: boolean }
export interface LineFilter {
  /** Searched in whole undecoded batches: ASCII only. */
  term: Term | null;
  /** One line of a matching entry satisfies this. */
  line: ((text: string) => boolean) | null;
}
export interface Matcher {
  /** Labels can stand in for fields, so the condition depends on the file. */
  lineFilter(labels: Record<string, string>): LineFilter;
  test(entry: Candidate): boolean;
}
export type RelatedFilter = { field: string; value: string; scope: 'field' | 'text' };

const escapeRegex = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

export function contains(text: string, ignoreCase: boolean): (s: string) => boolean {
  // Nothing to fold in digits, punctuation, CJK etc.
  if (!ignoreCase || (text.toLowerCase() === text && text.toUpperCase() === text)) return (s) => s.includes(text);
  const regex = new RegExp(escapeRegex(text), 'i');
  return (s) => regex.test(s);
}

/** Global regex for a term in an undecoded batch. */
export const termRegex = (term: Term): RegExp => new RegExp(escapeRegex(term.text), term.ignoreCase ? 'gi' : 'g');

/** Longest run of printable ASCII: identical in all supported encodings. */
function asciiRun(text: string): string {
  let best = '';
  for (const run of text.match(/[ -~]+/g) ?? []) if (run.length > best.length) best = run;
  return best;
}

/** True if a match in a multi-line entry always lies within one line and is
 *  also found when that line is tested alone. False is always safe. */
export function matchesPerLine(source: string): boolean {
  return !/\\[snrDWcxukpP0-9]|\[\^|\\[tbfv]-|[\0-\x1f]|\(\?!|\(\?<!|\(\?[a-z]*-?[a-z]*[:)]/.test(source.replaceAll('(?:', '('));
}

const numeric = (value: string): number | null => {
  const text = value.trim();
  if (text === '') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};

function lookup(entry: Candidate, field: string): FieldValue | undefined {
  if (Object.hasOwn(entry.parsed.fields, field)) return entry.parsed.fields[field];
  if (field === 'level') return entry.level ?? undefined;
  if (field === 'message') return entry.rest ? `${entry.parsed.message}\n${entry.rest}` : entry.parsed.message;
  return Object.hasOwn(entry.labels, field) ? entry.labels[field] : undefined;
}

type Test = (entry: Candidate) => boolean;

/** A missing field never satisfies a condition, not even `!=`. */
function fieldTest({ field, op, value }: FieldFilter): Test {
  const wanted = numeric(value);
  const level = field === 'level' ? normalizeLevel(value) : null;
  const part = contains(value, true);
  const equals = (actual: FieldValue): boolean =>
    String(actual) === value || (typeof actual === 'number' && wanted === actual) ||
    (level !== null && normalizeLevel(actual) === level);
  return (entry) => {
    const actual = lookup(entry, field);
    if (actual === undefined) return false;
    if (op === '=') return equals(actual);
    if (op === '!=') return !equals(actual);
    const text = String(actual);
    if (op === '~') return part(text);
    const n = wanted === null ? null : typeof actual === 'number' ? actual : numeric(text);
    const [a, b] = n === null ? [text, value] : [n, wanted!];
    return op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : a <= b;
  };
}

/** `200`, `200-399`, `>=500`, `!=200`, `~text`, `a,b` */
function expressionTest(field: string, expression: string): Test {
  const tests = expression.split(',').map((part): Test => {
    const text = part.trim();
    const compare = /^(>=|<=|!=|>|<|=|~)\s*(.*)$/.exec(text);
    if (compare) return fieldTest({ field, op: compare[1] as FieldFilter['op'], value: compare[2]! });
    const equal = fieldTest({ field, op: '=', value: text });
    const range = /^(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)$/.exec(text);
    if (!range) return equal;
    const low = Number(range[1]);
    const high = Number(range[2]);
    return (entry) => {
      const actual = lookup(entry, field);
      if (actual === undefined) return false;
      const n = numeric(String(actual));
      return (n !== null && n >= low && n <= high) || equal(entry);
    };
  });
  return (entry) => tests.some((test) => test(entry));
}

function levelTest(levels: string[]): Test {
  const wanted = new Set(levels.map((l) => normalizeLevel(l)?.toLowerCase()));
  return (entry) => entry.level !== null && wanted.has(entry.level.toLowerCase());
}

/** True for entries the preset hides. */
function presetTest(preset: Preset): Test | null {
  const tests: Test[] = [];
  const { level, text, regex, ...fields } = preset.exclude;
  if (level?.length) tests.push(levelTest(level));
  if (text) {
    const has = contains(text, true);
    tests.push((entry) => has(entry.raw));
  }
  for (const [field, expression] of Object.entries(fields)) {
    if (typeof expression === 'string') tests.push(expressionTest(field, expression));
  }
  if (regex) {
    const compiled = new RegExp(regex);
    tests.push((entry) => compiled.test(entry.raw));
  }
  return tests.length ? (entry) => tests.every((test) => test(entry)) : null;
}

export const queryRegex = (filter: Pick<SearchFilter, 'q' | 'case'>): RegExp =>
  new RegExp(filter.q.replaceAll('(?P<', '(?<'), filter.case ? '' : 'i');

// Normalized or derived, i.e. not literally part of the line.
const NOT_IN_RAW = new Set(['level', 'message', 'facility', 'severity', 'priority']);

/** Text which must be in the line if the field has (contains) the value. */
function rawValue(field: string, value: string): string | null {
  if (NOT_IN_RAW.has(field) || !/^[\w.:@-]+$/.test(value)) return null;
  // 0.5 may be written as .5, 1000 as 1e3 is ignored on purpose.
  if (numeric(value) !== null && !/^(?:0|[1-9]\d{0,14})$/.test(value)) return null;
  return value;
}

export function createMatcher(filter: SearchFilter, presets: Preset[], related: RelatedFilter | null = null): Matcher {
  const tests: Test[] = [];
  const terms: (Term & { field: string | null })[] = [];
  let line: LineFilter['line'] = null;

  if (related?.scope === 'field') {
    const { field, value } = related;
    tests.push((entry) => {
      const actual = lookup(entry, field);
      return actual !== undefined && String(actual) === value;
    });
    const text = rawValue(field, value);
    if (text) terms.push({ text, ignoreCase: false, field });
  }
  const q = related?.scope === 'text' ? related.value : filter.q;
  if (q) {
    let has: (s: string) => boolean;
    if (filter.regex) {
      const regex = queryRegex(filter);
      has = (s) => regex.test(s);
      if (matchesPerLine(q)) line = has;
    } else {
      has = contains(q, !filter.case);
      if (!/[\r\n]/.test(q)) {
        line = has;
        const text = asciiRun(q);
        if (text) terms.push({ text, ignoreCase: !filter.case, field: null });
      }
    }
    tests.push((entry) => has(entry.raw));
  }
  if (filter.exclude) {
    const has = contains(filter.exclude, !filter.case);
    tests.push((entry) => !has(entry.raw));
  }
  if (filter.levels.length) tests.push(levelTest(filter.levels));
  for (const condition of filter.fields) {
    tests.push(fieldTest(condition));
    if (condition.op !== '=' && condition.op !== '~') continue;
    const text = rawValue(condition.field, condition.value);
    if (text) terms.push({ text, ignoreCase: condition.op === '~', field: condition.field });
  }
  for (const preset of presets) {
    if (!filter.presets.includes(preset.name)) continue;
    const hides = presetTest(preset);
    if (hides) tests.push((entry) => !hides(entry));
  }

  return {
    lineFilter(labels) {
      let term: LineFilter['term'] = null;
      let own = false;
      for (const candidate of terms) {
        if (candidate.field !== null && Object.hasOwn(labels, candidate.field)) continue;
        if (term && candidate.text.length <= term.text.length) continue;
        term = { text: candidate.text, ignoreCase: candidate.ignoreCase };
        own = candidate.field === null;
      }
      // q and a field value may be on different lines of an entry.
      return { term, line: term && !own ? contains(term.text, term.ignoreCase) : line };
    },
    test: (entry) => tests.every((test) => test(entry)),
  };
}
