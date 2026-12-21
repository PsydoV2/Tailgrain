const DAY = 86_400_000;

export interface Zone {
  /** Wall clock (expressed as if it were UTC) -> epoch ms. */
  toUtc(local: number): number;
}

const zones = new Map<string, Zone>();
const UTC: Zone = { toUtc: (local) => local };

function createZone(name: string): Zone {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: name, hourCycle: 'h23', year: 'numeric', month: 'numeric',
      day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
  } catch {
    return UTC;
  }
  // Transitions fall on quarter hours in every current zone.
  const offsets = new Map<number, number>();
  const days = new Map<number, number>();
  const offsetAt = (utc: number): number => {
    const bucket = Math.floor(utc / 900_000);
    let offset = offsets.get(bucket);
    if (offset === undefined) {
      const at = bucket * 900_000;
      const p: Record<string, number> = {};
      for (const part of format.formatToParts(at)) p[part.type] = Number(part.value);
      offset = Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute, p.second) - at;
      if (offsets.size > 50_000) offsets.clear();
      offsets.set(bucket, offset);
    }
    return offset;
  };
  return {
    toUtc(local) {
      const day = Math.floor(local / DAY);
      let constant = days.get(day);
      if (constant === undefined) {
        const a = offsetAt((day - 1) * DAY);
        constant = a === offsetAt((day + 2) * DAY) ? a : NaN;
        if (days.size > 50_000) days.clear();
        days.set(day, constant);
      }
      if (constant === constant) return local - constant;
      const before = offsetAt(local - DAY);
      const first = local - before;
      // Overlap: the earlier occurrence. Gap: `first` lies after the jump.
      if (offsetAt(first) === before) return first;
      const second = local - offsetAt(local + DAY);
      return offsetAt(second) === local - second ? second : first;
    },
  };
}

export function getZone(name: string): Zone {
  if (name === 'UTC') return UTC;
  let zone = zones.get(name);
  if (!zone) zones.set(name, (zone = createZone(name)));
  return zone;
}

export interface TimeContext {
  zone: Zone;
  referenceTime: number;
}

const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** year < 0: unknown, inferred from referenceTime. offset null: use the zone. */
function build(
  ctx: TimeContext, year: number, month: number, day: number,
  hour: number, minute: number, second: number, ms: number, offset: number | null,
): number | null {
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= MONTH_DAYS[month - 1]!)) return null;
  if (!(hour < 24 && minute < 60 && second < 61)) return null;
  if (year < 0) {
    const latest = ctx.referenceTime + DAY;
    let y = new Date(latest).getUTCFullYear() + 1;
    for (const end = y - 9; y > end; y--) {
      if (month === 2 && day === 29 && new Date(Date.UTC(y, 1, 29)).getUTCDate() !== 29) continue;
      const t = build(ctx, y, month, day, hour, minute, second, ms, offset);
      if (t !== null && t <= latest) return t;
    }
    return null;
  }
  if (month === 2 && day === 29 && new Date(Date.UTC(year, 1, 29)).getUTCDate() !== 29) return null;
  const local = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  return offset === null ? ctx.zone.toUtc(local) : local - offset;
}

/** End index of the last successful match; avoids an allocation per line. */
export let timeEnd = 0;

function num(s: string, i: number, n: number): number {
  let v = 0;
  for (const end = i + n; i < end; i++) {
    const d = s.charCodeAt(i) - 48;
    if (!(d >= 0 && d <= 9)) return -1;
    v = v * 10 + d;
  }
  return v;
}

/** `Z`, `+01`, `+0100`, `+01:00`; returns ms and sets timeEnd, else null. */
function readOffset(s: string, i: number): number | null {
  const c = s.charCodeAt(i);
  if (c === 90 /* Z */) {
    timeEnd = i + 1;
    return 0;
  }
  if (c !== 43 && c !== 45) return null;
  const h = num(s, i + 1, 2);
  if (h < 0 || h > 18) return null;
  let j = i + 3;
  if (s.charCodeAt(j) === 58) j++;
  let m = num(s, j, 2);
  if (m < 0) {
    m = 0;
    j = i + 3;
  } else j += 2;
  timeEnd = j;
  return (c === 45 ? -1 : 1) * (h * 60 + m) * 60_000;
}

/** Hand-written `yyyy-mm-dd[T ]hh:mm[:ss[.f]][offset]`, also with `/`. */
function matchIso(s: string, i: number, ctx: TimeContext): number | null {
  const year = num(s, i, 4);
  const sep = s.charCodeAt(i + 4);
  if (year < 0 || (sep !== 45 && sep !== 47) || s.charCodeAt(i + 7) !== sep) return null;
  const t = s.charCodeAt(i + 10);
  if ((t !== 84 && t !== 32 && t !== 95) || s.charCodeAt(i + 13) !== 58) return null;
  const month = num(s, i + 5, 2);
  const day = num(s, i + 8, 2);
  const hour = num(s, i + 11, 2);
  const minute = num(s, i + 14, 2);
  if (month < 0 || day < 0 || hour < 0 || minute < 0) return null;
  let j = i + 16;
  let second = 0;
  let ms = 0;
  if (s.charCodeAt(j) === 58) {
    second = num(s, j + 1, 2);
    if (second < 0) return null;
    j += 3;
    const dot = s.charCodeAt(j);
    if (dot === 46 || dot === 44) {
      let scale = 100;
      let k = j + 1;
      for (; ; k++) {
        const d = s.charCodeAt(k) - 48;
        if (!(d >= 0 && d <= 9)) break;
        ms += d * scale;
        scale = scale >= 10 ? scale / 10 : 0;
      }
      if (k > j + 1) j = k;
      ms = Math.floor(ms);
    }
  }
  let end = j;
  const offset = readOffset(s, s.charCodeAt(j) === 32 ? j + 1 : j);
  if (offset !== null) end = timeEnd;
  const result = build(ctx, year, month, day, hour, minute, second, ms, offset);
  timeEnd = end;
  return result;
}

export const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const month = (name: string): number => MONTHS[name.slice(0, 3).toLowerCase()] ?? 0;
const millis = (fraction: string | undefined): number =>
  fraction ? Number((fraction + '00').slice(0, 3)) : 0;
const zoneText = (text: string | undefined): number | null => {
  if (!text) return null;
  if (text === 'GMT' || text === 'UTC') return 0;
  const end = timeEnd;
  const offset = readOffset(text, 0);
  timeEnd = end;
  return offset;
};

type Spelling = [RegExp, (m: RegExpExecArray, ctx: TimeContext) => number | null];
const SPELLINGS: Spelling[] = [
  // Apache access and `21-Dec-2026 10:00:00`, RFC 2822
  [
    /(?:[A-Z][a-z]{2}, )?(\d{1,2})[/ -]([A-Z][a-z]{2})[/ -](\d{4})[: ](\d\d):(\d\d):(\d\d)(?:[.,](\d{1,9}))?(?: ?([+-]\d\d:?\d\d|GMT|UTC|Z))?/y,
    (m, c) => build(c, +m[3]!, month(m[2]!), +m[1]!, +m[4]!, +m[5]!, +m[6]!, millis(m[7]), zoneText(m[8])),
  ],
  // syslog `Dec 21 10:00:00`, optionally with a year
  [
    /([A-Z][a-z]{2}) {1,2}(\d{1,2}),? (?:(\d{4}) )?(\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?/y,
    (m, c) => build(c, m[3] ? +m[3] : -1, month(m[1]!), +m[2]!, +m[4]!, +m[5]!, +m[6]!, millis(m[7]), null),
  ],
  // ctime / Apache error
  [
    /[A-Z][a-z]{2} ([A-Z][a-z]{2}) {1,2}(\d{1,2}) (\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))? (\d{4})/y,
    (m, c) => build(c, +m[7]!, month(m[1]!), +m[2]!, +m[3]!, +m[4]!, +m[5]!, millis(m[6]), null),
  ],
  [
    /(\d{1,2})\.(\d{1,2})\.(\d{4}),? (\d\d):(\d\d)(?::(\d\d)(?:[.,](\d{1,9}))?)?/y,
    (m, c) => build(c, +m[3]!, +m[2]!, +m[1]!, +m[4]!, +m[5]!, +(m[6] ?? 0), millis(m[7]), null),
  ],
];

const EPOCH = /(\d{9,19})(?:\.(\d{1,9}))?(?![\w.:-])/y;

/** Unix time in s, ms, µs or ns, told apart by magnitude. */
export function fromEpoch(value: number): number | null {
  if (!(value > 0)) return null;
  const ms = value < 1e11 ? value * 1000 : value < 1e14 ? value : value < 1e17 ? value / 1e3 : value / 1e6;
  return ms <= 8.64e15 ? Math.floor(ms) : null;
}

/** Timestamp starting at `start`; on success timeEnd is the index behind it. */
export function matchTime(s: string, start: number, ctx: TimeContext): number | null {
  const c = s.charCodeAt(start);
  if (c >= 48 && c <= 57) {
    const iso = matchIso(s, start, ctx);
    if (iso !== null) return iso;
    EPOCH.lastIndex = start;
    const m = EPOCH.exec(s);
    if (m) {
      timeEnd = EPOCH.lastIndex;
      return fromEpoch(Number(m[2] ? `${m[1]}.${m[2]}` : m[1]));
    }
  }
  for (const [regex, read] of SPELLINGS) {
    regex.lastIndex = start;
    const m = regex.exec(s);
    if (m) {
      const end = regex.lastIndex;
      const result = read(m, ctx);
      timeEnd = end;
      return result;
    }
  }
  return null;
}

/** A value which consists of nothing but a timestamp. */
export function parseTime(value: string, ctx: TimeContext): number | null {
  let s = value.trim();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const result = matchTime(s, 0, ctx);
  return result !== null && timeEnd === s.length ? result : null;
}

const NAME = '([A-Za-z]{3,9})';
const DIRECTIVES: Record<string, [string, string]> = {
  Y: ['(\\d{4})', 'Y'], y: ['(\\d\\d)', 'y'], m: ['(\\d{1,2})', 'm'], d: ['(\\d{1,2})', 'd'],
  e: [' ?(\\d{1,2})', 'd'], H: ['(\\d{1,2})', 'H'], I: ['(\\d{1,2})', 'I'], M: ['(\\d\\d)', 'M'],
  S: ['(\\d\\d)', 'S'], f: ['(\\d{1,9})', 'f'], L: ['(\\d{1,9})', 'f'], b: [NAME, 'b'], B: [NAME, 'b'],
  h: [NAME, 'b'], p: ['([AaPp][Mm])', 'p'], z: ['(Z|[+-]\\d\\d(?::?\\d\\d)?)', 'z'], s: ['(\\d{1,19})', 's'],
};

export function compileStrftime(pattern: string): (value: string, ctx: TimeContext) => number | null {
  const keys: string[] = [];
  const expanded = pattern.replaceAll('%T', '%H:%M:%S').replaceAll('%F', '%Y-%m-%d');
  const source = expanded.replace(/%(.)|([\\^$.*+?()[\]{}|/])/g, (_, d: string | undefined, special: string) => {
    if (d === undefined) return `\\${special}`;
    if (d === '%') return '%';
    if (d === 'a' || d === 'A') return '[A-Za-z]{3,9}';
    if (d === 'j') return '\\d{1,3}';
    if (d === 'Z') return '(?:[A-Z]{2,5})';
    const directive = DIRECTIVES[d];
    if (!directive) return d;
    keys.push(directive[1]);
    return directive[0];
  });
  const regex = new RegExp(`^${source}$`);
  return (value, ctx) => {
    const m = regex.exec(value.trim());
    if (!m) return null;
    const p: Record<string, string> = {};
    for (let i = 0; i < keys.length; i++) p[keys[i]!] = m[i + 1]!;
    if (p.s) return fromEpoch(Number(p.s));
    let hour = Number(p.H ?? p.I ?? 0);
    if (p.p) hour = (hour % 12) + (p.p.toLowerCase() === 'pm' ? 12 : 0);
    const year = p.Y ? Number(p.Y) : p.y ? 2000 + Number(p.y) : -1;
    return build(
      ctx, year, p.b ? month(p.b) : Number(p.m ?? 1), Number(p.d ?? 1),
      hour, Number(p.M ?? 0), Number(p.S ?? 0), millis(p.f), zoneText(p.z),
    );
  };
}
