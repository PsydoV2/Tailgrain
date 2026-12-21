// Hot path: whole regions of complete lines are decoded in one call and split as a string.
import type { Source } from '@tailgrain/shared';
import type { RawLine } from '../contracts.ts';

export type Encoding = Exclude<Source['encoding'], 'auto'>;

export function detectEncoding(firstBytes: Buffer): Encoding {
  if (firstBytes[0] === 0xff && firstBytes[1] === 0xfe) return 'utf-16le';
  if (firstBytes[0] === 0xfe && firstBytes[1] === 0xff) return 'utf-16be';
  return 'utf-8';
}

export interface ReadLinesOptions {
  startOffset: number;
  maxLineBytes: number;
  encoding: Source['encoding'];
  /** Sees the undecoded line including its terminator; false drops it. */
  rawFilter?: (line: Buffer) => boolean;
}

type Decode = (buffer: Buffer, from: number, to: number) => string;

function decoderFor(encoding: Encoding): Decode {
  if (encoding === 'utf-8') return (b, from, to) => b.toString('utf8', from, to);
  if (encoding === 'utf-16le') return (b, from, to) => b.toString('utf16le', from, to);
  if (encoding === 'utf-16be') {
    return (b, from, to) => Buffer.from(b.subarray(from, to - ((to - from) % 2))).swap16().toString('utf16le');
  }
  const decoder = new TextDecoder(encoding);
  return (b, from, to) => decoder.decode(b.subarray(from, to));
}

export async function* readLines(
  chunks: AsyncIterable<Buffer>, opts: ReadLinesOptions,
): AsyncGenerator<RawLine[]> {
  const { maxLineBytes, rawFilter } = opts;
  let encoding: Encoding | null = opts.encoding !== 'auto' ? opts.encoding : opts.startOffset > 0 ? 'utf-8' : null;
  let decode: Decode | null = null;
  let unit = 1;
  let offset = opts.startOffset;
  let pending: Buffer | null = null; // too few bytes to detect, or half a UTF-16 code unit

  // The unfinished line: at most `keep` bytes are stored, the rest is only counted.
  const keep = maxLineBytes + 8;
  let parts: Buffer[] = [];
  let kept = 0;
  let length = 0;
  let tail: [number, number] = [0, 0]; // last two bytes, to recognize a CR beyond the cut

  const remember = (buffer: Buffer): void => {
    if (buffer.length === 0) return;
    length += buffer.length;
    tail = buffer.length > 1 ? [buffer[buffer.length - 2]!, buffer[buffer.length - 1]!] : [tail[1], buffer[0]!];
    if (kept < keep) {
      const copy = Buffer.from(buffer.subarray(0, keep - kept));
      parts.push(copy);
      kept += copy.length;
    }
  };

  /** `bytes` holds the line or, for long lines, its beginning; `size` is its real length. */
  const line = (bytes: Buffer, from: number, size: number, last: [number, number], complete: boolean): RawLine | null => {
    const at = offset;
    offset += size;
    if (rawFilter && !rawFilter(bytes.subarray(from, Math.min(from + size, bytes.length)))) return null;
    let content = size;
    if (unit === 1) {
      let [a, b] = last;
      if (complete) {
        content--;
        b = a;
      }
      if (content > 0 && b === 13) content--;
    } else {
      const low = encoding === 'utf-16le' ? 0 : 1;
      if (complete) content -= 2;
      // Without terminator `last` is the final code unit; with one the CR is still in `bytes`.
      const cr = complete
        ? content >= 2 && from + content <= bytes.length
          && bytes[from + content - 2 + low] === 13 && bytes[from + content - 1 - low] === 0
        : content >= 2 && last[low] === 13 && last[1 - low] === 0;
      if (cr) content -= 2;
    }
    const truncated = content > maxLineBytes;
    let cut = truncated ? maxLineBytes : content;
    if (truncated) {
      if (encoding === 'utf-8') {
        while (cut > 0 && (bytes[from + cut]! & 0xc0) === 0x80) cut--;
      } else if (unit === 2) {
        cut -= cut % 2;
        const high = bytes[from + cut - (encoding === 'utf-16le' ? 1 : 2)]!;
        if (high >= 0xd8 && high <= 0xdb) cut -= 2;
      }
    }
    let text = decode!(bytes, from, from + cut);
    if (at === 0 && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { offset: at, length: size, text, truncated, complete };
  };

  const flush = (complete: boolean): RawLine | null => {
    const bytes = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
    const result = line(bytes, 0, length, tail, complete);
    parts = [];
    kept = 0;
    length = 0;
    tail = [0, 0];
    return result;
  };

  /** Index behind the next line feed, or -1. */
  const lineEnd = (buffer: Buffer, from: number): number => {
    if (unit === 1) {
      const i = buffer.indexOf(10, from);
      return i < 0 ? -1 : i + 1;
    }
    const low = encoding === 'utf-16le' ? 0 : 1;
    for (let i = buffer.indexOf(10, from); i >= 0; i = buffer.indexOf(10, i + 1)) {
      const start = i - low;
      if (start % 2 === 0 && buffer[start + 1 - low] === 0) return start + 2;
    }
    return -1;
  };

  const single = (buffer: Buffer, from: number, to: number): RawLine | null =>
    line(buffer, from, to - from, [to - from > 1 ? buffer[to - 2]! : 0, buffer[to - 1]!], true);

  /** Decodes [from, to), which ends with a line feed, at once. */
  const region = (buffer: Buffer, from: number, to: number, batch: RawLine[]): void => {
    const text = decode!(buffer, from, to);
    const oneToOne = text.length === to - from; // then string and byte positions agree
    let byte = from;
    let char = 0;
    while (byte < to) {
      const charEnd = text.indexOf('\n', char) + 1;
      const byteEnd = oneToOne ? byte + charEnd - char : buffer.indexOf(10, byte) + 1;
      const size = byteEnd - byte;
      if (size - 2 > maxLineBytes || offset === 0) {
        batch.push(single(buffer, byte, byteEnd)!);
      } else {
        let stop = charEnd - 1;
        if (stop > char && text.charCodeAt(stop - 1) === 13) stop--;
        // size - 2 <= max may still be one byte too long for a bare LF
        if (size - (charEnd - stop) > maxLineBytes) batch.push(single(buffer, byte, byteEnd)!);
        else {
          batch.push({ offset, length: size, text: text.slice(char, stop), truncated: false, complete: true });
          offset += size;
        }
      }
      byte = byteEnd;
      char = charEnd;
    }
  };

  const splitChunk = (buffer: Buffer): RawLine[] => {
    const batch: RawLine[] = [];
    let from = 0;
    if (length > 0) {
      const end = lineEnd(buffer, 0);
      if (end < 0) {
        remember(buffer);
        return batch;
      }
      remember(buffer.subarray(0, end));
      const result = flush(true);
      if (result) batch.push(result);
      from = end;
    }
    if (unit === 1 && !rawFilter) {
      const last = buffer.lastIndexOf(10);
      if (last >= from) {
        region(buffer, from, last + 1, batch);
        from = last + 1;
      }
    } else {
      for (let end = lineEnd(buffer, from); end >= 0; end = lineEnd(buffer, from)) {
        const result = single(buffer, from, end);
        if (result) batch.push(result);
        from = end;
      }
    }
    remember(buffer.subarray(from));
    return batch;
  };

  const start = (buffer: Buffer): void => {
    encoding ??= detectEncoding(buffer);
    decode = decoderFor(encoding);
    unit = encoding === 'utf-16le' || encoding === 'utf-16be' ? 2 : 1;
  };

  for await (const chunk of chunks) {
    let buffer: Buffer = pending ? Buffer.concat([pending, chunk]) : chunk;
    pending = null;
    if (!decode) {
      if (!encoding && buffer.length < 2) {
        pending = buffer;
        continue;
      }
      start(buffer);
    }
    if (buffer.length % unit !== 0) {
      pending = Buffer.from(buffer.subarray(buffer.length - 1));
      buffer = buffer.subarray(0, buffer.length - 1);
    }
    const batch = splitChunk(buffer);
    if (batch.length > 0) yield batch;
  }
  if (pending) {
    if (!decode) start(pending);
    remember(pending);
  }
  if (length > 0) {
    const result = flush(false);
    if (result) yield [result];
  }
}
