// One piece of a file. Files are cut at fixed multiples of segmentBytes, and a
// segment owns the entries whose first line begins inside of it. So the same
// entries (and estimated times) come out for every page and every direction.
import type { ParsedLine } from '../contracts.ts';
import { stripAnsi } from '../formats/index.ts';
import { SKIPPED, trimLine, type Env, type FileContext } from './file.ts';
import { termRegex, type LineFilter } from './match.ts';
import { TextView } from './text.ts';

const TICK_LINES = 256;

export interface Span { head: number; end: number; parsed: ParsedLine | null }

export class Segment {
  readonly view: TextView;
  readonly ctx: FileContext;
  private readonly env: Env;
  private readonly maxLine: number;
  private readonly escapes: boolean;
  /** Index of the first owned entry, of the first line which is not owned and
   *  the end of the last owned entry. */
  private first = 0;
  private own = 0;
  private end = 0;
  /** The file ends in this segment. */
  last = false;
  /** Time of the last entry before `timePos`. */
  private timePos = 0;
  private timeValue: number | null = null;
  private nextTime: number | null | undefined;
  private lines = 0;

  private constructor(ctx: FileContext, env: Env, view: TextView) {
    this.ctx = ctx;
    this.env = env;
    this.view = view;
    this.maxLine = env.settings.limits.max_line_bytes;
    this.escapes = view.text.includes('\x1b');
  }

  static async load(ctx: FileContext, env: Env, index: number, scratch?: Buffer): Promise<Segment> {
    const { segmentBytes, marginBytes } = env.tuning;
    const { max_entry_bytes: maxEntry, max_line_bytes: maxLine } = env.settings.limits;
    const start = index * segmentBytes;
    const stop = start + segmentBytes;
    const from = Math.max(0, start - marginBytes);
    const limit = stop + maxEntry + maxLine;
    for (let to = Math.min(stop + marginBytes, limit); ; to = Math.min(stop + (to - stop) * 4, limit)) {
      const buffer = await ctx.reader.read(from, to, scratch);
      env.tick();
      const segment = new Segment(ctx, env, new TextView(buffer, from, ctx.encoding));
      if (segment.locate(start, stop, buffer.length < to - from || to === limit)) return segment;
    }
  }

  /** False if more bytes are needed to finish the last entry. */
  private locate(start: number, stop: number, last: boolean): boolean {
    const { text, base, unit } = this.view;
    const lineFrom = (index: number): number => {
      if (index <= 0) return 0;
      const nl = text.indexOf('\n', index - 1);
      return nl < 0 ? text.length : nl + 1;
    };
    this.timePos = base === 0 ? 0 : lineFrom(1);
    const begin = lineFrom((start - base) / unit);
    this.own = Math.min((stop - base) / unit, text.length);
    this.last = last && this.own >= text.length;
    this.first = this.end = this.own;
    if (begin >= this.own) return true;

    let end = (stop - base) / unit >= text.length ? text.length : lineFrom(this.own);
    if (end >= text.length && !last) return false;
    while (end < text.length) {
      const next = text.indexOf('\n', end);
      if (next < 0 && !last) return false;
      if (!this.ctx.parser.multiline || this.parseLine(end) !== null) break;
      end = next < 0 ? text.length : next + 1;
      if (end >= text.length && !last) return false;
    }
    this.end = end;
    let first = begin;
    // Leading continuation lines belong to an entry of the previous segment.
    if (start > 0) while (first < end && this.parseLine(first) === null) first = this.lineEnd(first) + 1;
    this.first = Math.min(first, end);
    return true;
  }

  private tick(): void {
    if (++this.lines % TICK_LINES === 0) this.env.tick();
  }

  private lineEnd(index: number): number {
    const nl = this.view.text.indexOf('\n', index);
    return nl < 0 ? this.view.text.length : nl;
  }

  private lineText(index: number, end = this.lineEnd(index)): string {
    return trimLine(this.view.slice(index, end, this.maxLine));
  }

  private parseLine(index: number): ParsedLine | null {
    this.tick();
    return this.ctx.parse(this.lineText(index));
  }

  private lineStart(index: number, floor: number): number {
    if (index <= floor) return floor;
    return Math.max(this.view.text.lastIndexOf('\n', index - 1) + 1, floor);
  }

  /** Calls back for every entry which can satisfy the line filter. */
  each(filter: LineFilter | null, visit: (span: Span) => void): void {
    if (filter && (filter.term || filter.line)) this.eachCandidate(filter, visit);
    else this.eachEntry(visit);
  }

  private eachEntry(visit: (span: Span) => void): void {
    let head = this.first;
    let parsed = head < this.own ? this.parseLine(head) : null;
    while (head < this.own && head < this.end) {
      let next: ParsedLine | null = null;
      let end = this.lineEnd(head) + 1;
      while (end < this.end && (next = this.parseLine(end)) === null) end = this.lineEnd(end) + 1;
      end = Math.min(end, this.end);
      if (parsed !== SKIPPED) visit({ head, end, parsed });
      head = end;
      parsed = next;
    }
  }

  private eachCandidate({ term, line }: LineFilter, visit: (span: Span) => void): void {
    const { text } = this.view;
    const regex = term && termRegex(term);
    let hit = -1;
    let escape = -1;
    // Color codes may split the term, so such lines are looked at one by one.
    const find = (from: number): number => {
      if (!regex) return from;
      if (hit < from) {
        regex.lastIndex = from;
        hit = regex.exec(text)?.index ?? Infinity;
      }
      if (this.escapes && escape < from) {
        const at = text.indexOf('\x1b', from);
        escape = at < 0 ? Infinity : at;
      }
      return this.escapes ? Math.min(hit, escape) : hit;
    };
    let floor = this.first;
    let position = floor;
    while (position < this.end) {
      const at = find(position);
      if (at >= this.end) break;
      const start = this.lineStart(at, position);
      const lineEnd = this.lineEnd(at);
      this.tick();
      let content = this.lineText(start, lineEnd);
      if (this.escapes) content = stripAnsi(content);
      if (line && !line(content)) {
        position = lineEnd + 1;
        continue;
      }
      let head = start;
      let parsed = this.parseLine(head);
      while (parsed === null && head > floor) {
        head = this.lineStart(head - 1, floor);
        parsed = this.parseLine(head);
      }
      if (head >= this.own) break;
      let end = lineEnd + 1;
      if (this.ctx.parser.multiline) {
        while (end < this.end && this.parseLine(end) === null) end = this.lineEnd(end) + 1;
      }
      end = Math.min(end, this.end);
      if (parsed !== SKIPPED) visit({ head, end, parsed });
      floor = position = end;
    }
  }

  /** Time of an entry; spans have to be asked for in ascending order. */
  time({ head, parsed }: Span): { time: number; estimated: boolean } {
    if (this.ctx.flat) return { time: this.ctx.fallback, estimated: true };
    if (parsed?.time != null) {
      this.timePos = head;
      this.timeValue = parsed.time;
      return { time: parsed.time, estimated: false };
    }
    let found: number | null = null;
    for (let at = head; found === null && at > this.timePos;) {
      at = this.lineStart(at - 1, this.timePos);
      found = this.parseLine(at)?.time ?? null;
    }
    this.timeValue = found ?? this.timeValue;
    this.timePos = Math.max(this.timePos, head);
    if (this.timeValue === null && this.view.base > 0 && this.nextTime === undefined) this.nextTime = this.firstTime();
    return { time: this.timeValue ?? this.nextTime ?? this.ctx.fallback, estimated: true };
  }

  /** First own time of an entry in this segment. */
  firstTime(): number | null {
    for (let at = this.first; at < this.own; at = this.lineEnd(at) + 1) {
      const time = this.parseLine(at)?.time ?? null;
      if (time !== null) return time;
    }
    return null;
  }

  lastTime(): number | null {
    for (let at = this.own; at > this.first;) {
      at = this.lineStart(at - 1, this.first);
      const time = this.parseLine(at)?.time ?? null;
      if (time !== null) return time;
    }
    return null;
  }

  /** Lines of an entry, cut to maxBytes in total. */
  read({ head, end }: Span, maxBytes: number): { lines: string[]; truncated: boolean } {
    const { unit } = this.view;
    const lines: string[] = [];
    let left = maxBytes;
    let truncated = (end - head) * unit > maxBytes;
    for (let at = head; at < end && left > 0;) {
      this.tick();
      const lineEnd = Math.min(this.lineEnd(at), end);
      if ((lineEnd - at) * unit > this.maxLine) truncated = true;
      let text = trimLine(this.view.slice(at, lineEnd, Math.min(this.maxLine, left)));
      if (at === 0 && this.view.base === 0 && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      lines.push(text);
      left -= (lineEnd - at + 1) * unit;
      at = lineEnd + 1;
    }
    return { lines, truncated };
  }
}
