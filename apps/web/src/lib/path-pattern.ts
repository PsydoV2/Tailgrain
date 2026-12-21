// Turns a real path into clickable blocks and blocks into a path pattern (KONZEPT.md 4.2).

export type Role =
  | { kind: 'fixed' }
  | { kind: 'any' }
  | { kind: 'deep' }
  | { kind: 'date'; format: string }
  | { kind: 'name'; name: string };

export interface Block {
  text: string;
  /** Delimiter before this block: '', '/', '!/', '-', '_' or '.'. */
  sep: string;
  role: Role;
}

const year = '(?:19|20)\\d\\d';
const month = '(?:0[1-9]|1[0-2])';
const day = '(?:0[1-9]|[12]\\d|3[01])';
const DATES: [string, string][] = [
  [`${year}-${month}-${day}`, '%Y-%m-%d'],
  [`${year}_${month}_${day}`, '%Y_%m_%d'],
  [`${year}\\.${month}\\.${day}`, '%Y.%m.%d'],
  [`${day}\\.${month}\\.${year}`, '%d.%m.%Y'],
  [`${day}-${month}-${year}`, '%d-%m-%Y'],
  [`${year}${month}${day}(?:[01]\\d|2[0-3])`, '%Y%m%d%H'],
  [`${year}${month}${day}`, '%Y%m%d'],
  [`${year}-${month}`, '%Y-%m'],
];
const DATE_SPLIT = new RegExp(`(?<![0-9])(${DATES.map(([r]) => r).join('|')})(?![0-9])`);

export function dateFormat(text: string): string | null {
  return DATES.find(([r]) => new RegExp(`^(?:${r})$`).test(text))?.[1] ?? null;
}

const LEVEL_WORD = /^(trace|debug|info|warn|warning|error|fatal|critical|notice)$/i;

function segmentBlocks(segment: string, sep: string): Block[] {
  const blocks: Block[] = [];
  let pending = sep;
  // Odd indexes of the split are the dates.
  segment.split(DATE_SPLIT).forEach((chunk, i) => {
    if (!chunk) return;
    const pieces = i % 2 ? [chunk] : chunk.split(/([-_.])/);
    for (const piece of pieces) {
      if (!piece) continue;
      if (i % 2 === 0 && /^[-_.]$/.test(piece)) {
        pending += piece;
        continue;
      }
      const format = i % 2 ? dateFormat(piece) : null;
      const role: Role = format
        ? { kind: 'date', format }
        : LEVEL_WORD.test(piece)
          ? { kind: 'name', name: 'level' }
          : { kind: 'fixed' };
      blocks.push({ text: piece, sep: pending, role });
      pending = '';
    }
  });
  // A trailing delimiter (`app.log-`) must not get lost.
  if (pending && pending !== sep) blocks.push({ text: '', sep: pending, role: { kind: 'fixed' } });
  return blocks;
}

export function tokenizePath(path: string): Block[] {
  const blocks: Block[] = [];
  const parts = path.split(/(!\/|\/)/);
  for (let i = 0; i < parts.length; i += 2) blocks.push(...segmentBlocks(parts[i]!, i ? parts[i - 1]! : ''));
  const first = blocks[0];
  if (first && first.role.kind === 'fixed' && blocks[1]?.sep === '/') first.role = { kind: 'name', name: 'app' };
  return blocks;
}

/** Joins a block with the next one, e.g. `my` + `-app`; only inside one segment. */
export function mergeBlocks(blocks: Block[], index: number): Block[] {
  const a = blocks[index];
  const b = blocks[index + 1];
  if (!a || !b || b.sep.includes('/')) return blocks;
  const merged: Block = { text: a.text + b.sep + b.text, sep: a.sep, role: a.role };
  return [...blocks.slice(0, index), merged, ...blocks.slice(index + 2)];
}

function token(block: Block): string {
  const r = block.role;
  switch (r.kind) {
    case 'fixed': return block.text;
    case 'any': return '*';
    case 'deep': return '**';
    case 'date': return `{date:${r.format}}`;
    case 'name': return `{${r.name}}`;
  }
}

export function buildPattern(blocks: Block[]): string {
  return blocks
    .map((b) => b.sep + token(b))
    .join('')
    // `*-*` style runs inside one segment mean the same as a single `*`.
    .replace(/(?<!\*)\*(?:[-_.]\*(?!\*))+/g, '*');
}
