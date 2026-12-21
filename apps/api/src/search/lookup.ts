// One entry in full, with its neighbours in the same file.
import { notFound } from '../lib/errors.ts';
import { locate } from './engine.ts';
import { toCandidate, toEntry } from './entry.ts';
import { openContext, type Env } from './file.ts';
import { Segment, type Span } from './segment.ts';
import type { RawEntryResponse, RawFullEntry, RawRef } from './types.ts';

export async function runEntry(ref: RawRef, context: number, env: Env): Promise<RawEntryResponse> {
  const file = await locate(env, ref);
  if (!file) throw notFound('The file of this entry no longer exists');
  const ctx = await openContext(file, env);

  const load = async (index: number): Promise<{ segment: Segment; spans: Span[] }> => {
    const segment = await Segment.load(ctx, env, index);
    const spans: Span[] = [];
    segment.each(null, ({ head, end }) => spans.push({ head, end, parsed: null }));
    return { segment, spans };
  };
  /** Spans in ascending order. */
  const build = (segment: Segment, spans: Span[]): RawFullEntry[] => spans.map(({ head, end }) => {
    const { lines, truncated } = segment.read({ head, end, parsed: null }, env.settings.limits.max_entry_bytes);
    const parsed = ctx.parse(lines[0] ?? '');
    const when = segment.time({ head, end, parsed });
    const entry = toEntry(file, segment.view.offset(head), when, toCandidate(file, ctx.format, parsed, lines), truncated);
    return { ...entry, raw: lines.join('\n') };
  });

  try {
    const index = Math.floor(ref.o / env.tuning.segmentBytes);
    const { segment, spans } = await load(index);
    const at = spans.findIndex((span) => segment.view.offset(span.end) > ref.o);
    if (at < 0 || segment.view.offset(spans[at]!.head) > ref.o) throw notFound('This entry no longer exists');
    const first = Math.max(0, at - context);
    const near = build(segment, spans.slice(first, at + 1 + context));
    let before = near.slice(0, at - first);
    let after = near.slice(at - first + 1);
    if (after.length < context && !segment.last) {
      const next = await load(index + 1);
      after = after.concat(build(next.segment, next.spans.slice(0, context - after.length)));
    }
    if (before.length < context && index > 0) {
      const previous = await load(index - 1);
      before = build(previous.segment, previous.spans.slice(before.length - context)).concat(before);
    }
    const preview = ({ raw: _raw, ...entry }: RawFullEntry) => entry;
    return { entry: near[at - first]!, before: before.map(preview), after: after.map(preview) };
  } finally {
    await ctx.reader.close();
  }
}
