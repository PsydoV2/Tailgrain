interface Ring { ref: string; time: number }

/** Maps entries to a height: linear in time from the first to the last one,
 *  evenly spread if they all share one moment. */
export function ringPosition(entries: Ring[], height: number, margin: number): (entry: Ring) => number {
  const first = entries[0]?.time ?? 0;
  const span = (entries.at(-1)?.time ?? 0) - first;
  const room = Math.max(0, height - 2 * margin);
  if (span !== 0) return (e) => margin + Math.min(1, Math.max(0, (e.time - first) / span)) * room;
  const order = new Map(entries.map((e, i) => [e.ref, i]));
  return (e) => margin + (((order.get(e.ref) ?? 0) + 0.5) / Math.max(1, entries.length)) * room;
}
