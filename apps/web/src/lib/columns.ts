import type { Entry } from '@tailgrain/shared';

const MAX_FIELD = 40;
const MAX_LINE = 1000;

/** Grid tracks of the list. The rows are separate grids, so the widths come from the
 *  loaded entries instead of the browser; the font is monospaced, so `ch` fits. */
export function columnTracks(entries: Entry[], columns: string[], wrap: boolean): { template: string; minWidth: string } {
  const longest = (min: number, max: number, text: (e: Entry) => string) =>
    Math.min(max, entries.reduce((n, e) => Math.max(n, text(e).length), min));
  const fixed = [
    '15.5em',
    `${longest(8, 20, (e) => e.level ?? '') + 1}ch`,
    `${longest(8, 24, (e) => e.source) + 1}ch`,
    ...columns.map((c) => `${longest(Math.min(MAX_FIELD, Math.max(6, c.length)), MAX_FIELD, (e) => String(e.fields[c] ?? '')) + 1}ch`),
  ];
  const line = (e: Entry) => e.message.split('\n', 2).reduce((a, b) => (b.length > a.length ? b : a), '');
  // The extra room is for the note on shortened entries.
  const message = wrap ? '30em' : `max(30em, ${longest(0, MAX_LINE, line) + 12}ch)`;
  return {
    template: [...fixed, `minmax(${message}, 1fr)`].join(' '),
    minWidth: `calc(${[...fixed, message, `${fixed.length} * var(--column-gap)`, '2 * var(--gutter)'].join(' + ')})`,
  };
}
