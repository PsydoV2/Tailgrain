const cache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = cache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    cache.set(timeZone, f);
  }
  return f;
}

function parts(ms: number, zone: string): Record<string, string> {
  return Object.fromEntries(formatter(zone).formatToParts(ms).map((p) => [p.type, p.value]));
}

/** `2026-12-21 10:00:00.123` in the given zone. */
export function formatTime(ms: number, zone: string, millis = true): string {
  const p = parts(ms, zone);
  const tail = millis ? `.${String(((ms % 1000) + 1000) % 1000).padStart(3, '0')}` : '';
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}${tail}`;
}

export const toLocalInput = (ms: number | null, zone: string): string =>
  ms === null ? '' : formatTime(ms, zone, false).replace(' ', 'T');

/** Inverse of toLocalInput (value of a datetime-local input read in `zone`). */
export function fromLocalInput(value: string, zone: string): number | null {
  const wall = Date.parse(`${value}Z`);
  if (Number.isNaN(wall)) return null;
  const offset = (at: number) => Date.parse(`${formatTime(at, zone, false).replace(' ', 'T')}Z`) - Math.floor(at / 1000) * 1000;
  // Second pass corrects the offset across a DST change.
  return wall - offset(wall - offset(wall));
}
