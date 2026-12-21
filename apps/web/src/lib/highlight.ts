export interface Part { text: string; hit: boolean }

/** Plain text terms only: running a user regex here could freeze the tab. */
export function splitHighlights(text: string, terms: string[], caseSensitive = false): Part[] {
  const fold = (s: string) => {
    if (caseSensitive) return s;
    const lower = s.toLowerCase();
    // Some characters change length when lowercased, which would shift the offsets.
    return lower.length === s.length ? lower : s;
  };
  const hay = fold(text);
  const ranges: [number, number][] = [];
  for (const term of terms) {
    if (!term) continue;
    const needle = fold(term);
    for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
      ranges.push([i, i + needle.length]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const parts: Part[] = [];
  let pos = 0;
  for (const [start, end] of ranges) {
    if (end <= pos) continue;
    const from = Math.max(start, pos);
    if (from > pos) parts.push({ text: text.slice(pos, from), hit: false });
    parts.push({ text: text.slice(from, end), hit: true });
    pos = end;
  }
  if (pos < text.length) parts.push({ text: text.slice(pos), hit: false });
  return parts;
}
