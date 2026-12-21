import type { DateParts } from './pattern.ts';

const formats = new Map<string, Intl.DateTimeFormat>();
const midnights = new Map<string, number>();

function offset(timezone: string, t: number): number {
  let format = formats.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formats.set(timezone, format);
  }
  const p: Record<string, number> = {};
  for (const { type, value } of format.formatToParts(t)) p[type] = Number(value);
  return Date.UTC(p['year']!, p['month']! - 1, p['day'], p['hour'], p['minute'], p['second']) - t;
}

/** Start of a local day; month and day may overflow like in Date.UTC. */
function midnight(timezone: string, year: number, month: number, day: number): number {
  const utc = Date.UTC(year, month, day);
  const key = `${timezone}/${utc}`;
  let value = midnights.get(key);
  if (value === undefined) {
    value = utc - offset(timezone, utc - offset(timezone, utc));
    if (midnights.size > 10_000) midnights.clear();
    midnights.set(key, value);
  }
  return value;
}

/** Half-open range of the period named in the path, with one day of tolerance on both sides. */
export function dateRange(date: DateParts | null, timezone: string): { dateFrom: number | null; dateTo: number | null } {
  if (!date || date.year === null) return { dateFrom: null, dateTo: null };
  const { year, month, day } = date;
  const m = month === null ? 0 : month - 1;
  const d = day ?? 1;
  const end: [number, number, number] =
    month === null ? [year + 1, 0, 1] : day === null ? [year, m + 1, 1] : [year, m, d + 1];
  return {
    dateFrom: midnight(timezone, year, m, d - 1),
    dateTo: midnight(timezone, end[0], end[1], end[2] + 1),
  };
}
