// Path patterns are matched by hand instead of via RegExp: several wildcards in one
// expression backtrack polynomially or worse on unlucky file names.

export interface DateParts { year: number | null; month: number | null; day: number | null }
export interface PatternMatch { labels: Record<string, string>; date: DateParts | null }
export interface CompiledPattern {
  match(displayPath: string): PatternMatch | null;
  /** Matches an archive file against the part before `!/`; null without `!/`. */
  matchOuter(path: string): PatternMatch | null;
}

type Token =
  | { kind: 'lit'; text: string }
  | { kind: 'star' }
  | { kind: 'one' }
  | { kind: 'cap'; name: string }
  | { kind: 'part'; code: string };
type Segment = Token[] | 'globstar' | 'bang';

const WIDTH: Record<string, number> = { Y: 4, m: 2, d: 2, H: 2, y: 2, j: 3, b: 3 };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Bounds the work when repeated names rule out memoization.
const MAX_STEPS = 50_000;

function dateTokens(format: string): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < format.length; i++) {
    const code = format[i + 1];
    if (format[i] === '%' && code !== undefined && code in WIDTH) {
      tokens.push({ kind: 'part', code });
      i++;
    } else tokens.push({ kind: 'lit', text: format[i]! });
  }
  return tokens;
}

function parse(pattern: string, glob: boolean): Segment[] {
  const segments: Segment[] = [];
  let tokens: Token[] = [];
  const lit = (text: string): void => {
    const last = tokens[tokens.length - 1];
    if (last?.kind === 'lit') last.text += text;
    else tokens.push({ kind: 'lit', text });
  };
  const end = (): void => {
    const only = tokens[0];
    segments.push(tokens.length === 2 && only?.kind === 'star' && tokens[1]?.kind === 'star' ? 'globstar' : tokens);
    tokens = [];
  };
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '/') end();
    else if (!glob && c === '!' && pattern[i + 1] === '/') {
      end();
      segments.push('bang');
      i++;
    } else if (c === '*') tokens.push({ kind: 'star' });
    else if (glob && c === '?') tokens.push({ kind: 'one' });
    else if (!glob && c === '{' && pattern.indexOf('}', i) > i) {
      const close = pattern.indexOf('}', i);
      const body = pattern.slice(i + 1, close);
      const colon = body.indexOf(':');
      const name = colon < 0 ? body : body.slice(0, colon);
      if (name === 'date') {
        for (const t of dateTokens(colon < 0 ? '%Y-%m-%d' : body.slice(colon + 1))) {
          if (t.kind !== 'lit') tokens.push(t);
          else if (t.text === '/') end();
          else lit(t.text);
        }
      } else tokens.push({ kind: 'cap', name });
      i = close;
    } else lit(c);
  }
  end();
  return segments;
}

function partValid(code: string, text: string): boolean {
  if (code === 'b') return MONTHS.includes(text.toLowerCase());
  if (!/^\d+$/.test(text)) return false;
  const n = Number(text);
  if (code === 'm') return n >= 1 && n <= 12;
  if (code === 'd') return n >= 1 && n <= 31;
  if (code === 'H') return n < 24;
  if (code === 'j') return n >= 1 && n <= 366;
  return true;
}

function toDate(parts: Map<string, string>): DateParts | null {
  const y = parts.get('Y');
  const yy = parts.get('y');
  const b = parts.get('b');
  const year = y ? Number(y) : yy ? 2000 + Number(yy) : null;
  let month = parts.has('m') ? Number(parts.get('m')) : b ? MONTHS.indexOf(b.toLowerCase()) + 1 : null;
  let day = parts.has('d') ? Number(parts.get('d')) : null;
  const j = parts.get('j');
  if (j && year !== null) {
    const d = new Date(Date.UTC(year, 0, Number(j)));
    month = d.getUTCMonth() + 1;
    day = d.getUTCDate();
  }
  // 2000 is a leap year, so an unknown year accepts Feb 29.
  if (month !== null && day !== null && new Date(Date.UTC(year ?? 2000, month - 1, day)).getUTCDate() !== day) return null;
  return { year, month, day };
}

export function dateLabel({ year, month, day }: DateParts): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return [year, month === null ? null : two(month), day === null ? null : two(day)].filter((v) => v !== null).join('-');
}

function matcher(segments: Segment[]): (path: string) => PatternMatch | null {
  const names = segments.flatMap((s) =>
    typeof s === 'string' ? [] : s.flatMap((t) => (t.kind === 'cap' ? [t.name] : t.kind === 'part' ? [`%${t.code}`] : [])),
  );
  const repeated = new Set(names).size !== names.length;

  return (path) => {
    const parts: (string | null)[] = [];
    path.split('!/').forEach((p, i) => {
      if (i > 0) parts.push(null);
      parts.push(...p.split('/'));
    });
    const caps = new Map<string, string>();
    const dates = new Map<string, string>();
    const failed = new Set<string>();
    let steps = 0;

    const walk = (pi: number, si: number): boolean => {
      const seg = segments[pi];
      if (seg === undefined) return si === parts.length;
      if (seg === 'globstar') {
        for (let k = si; k <= parts.length; k++) {
          if (walk(pi + 1, k)) return true;
          if (parts[k] === null) break;
        }
        return false;
      }
      const part = parts[si];
      if (part === undefined) return false;
      if (seg === 'bang' || part === null) return seg === 'bang' && part === null && walk(pi + 1, si + 1);
      return token(seg, 0, part, 0, pi, si);
    };

    const bind = (map: Map<string, string>, key: string, value: string, next: () => boolean): boolean => {
      const old = map.get(key);
      if (old !== undefined) return old === value && next();
      map.set(key, value);
      if (next()) return true;
      map.delete(key);
      return false;
    };

    const token = (seg: Token[], ti: number, text: string, pos: number, pi: number, si: number): boolean => {
      if (++steps > MAX_STEPS && repeated) return false;
      const t = seg[ti];
      if (t === undefined) return pos === text.length && walk(pi + 1, si + 1);
      const next = (to: number): boolean => token(seg, ti + 1, text, to, pi, si);
      switch (t.kind) {
        case 'lit':
          return text.startsWith(t.text, pos) && next(pos + t.text.length);
        case 'one':
          return pos < text.length && next(pos + 1);
        case 'part': {
          const value = text.slice(pos, pos + WIDTH[t.code]!);
          return value.length === WIDTH[t.code] && partValid(t.code, value)
            && bind(dates, t.code, value, () => next(pos + value.length));
        }
        default: {
          const key = `${pi},${si},${ti},${pos}`;
          if (!repeated && failed.has(key)) return false;
          for (let to = t.kind === 'cap' ? pos + 1 : pos; to <= text.length; to++) {
            if (t.kind === 'star' ? next(to) : bind(caps, t.name, text.slice(pos, to), () => next(to))) return true;
          }
          failed.add(key);
          return false;
        }
      }
    };

    if (!walk(0, 0)) return null;
    const labels: Record<string, string> = Object.fromEntries(caps);
    if (dates.size === 0) return { labels, date: null };
    const date = toDate(dates);
    if (!date) return null;
    labels['date'] = dateLabel(date);
    return { labels, date };
  };
}

export function compilePattern(pattern: string): CompiledPattern {
  const segments = parse(pattern, false);
  const bang = segments.indexOf('bang');
  const outer = bang < 0 ? null : matcher(segments.slice(0, bang));
  return { match: matcher(segments), matchOuter: (path) => outer?.(path) ?? null };
}

/** exclude_paths: `*`, `**`, `?`. */
export function compileGlob(glob: string): (path: string) => boolean {
  const match = matcher(parse(glob, true));
  return (path) => match(path) !== null;
}
