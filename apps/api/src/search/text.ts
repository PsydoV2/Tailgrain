// Byte buffers as searchable text. ASCII-compatible encodings are viewed as
// latin1 (index = byte), so that offsets stay exact and a whole batch can be
// searched without decoding it; UTF-16 is viewed decoded (index = 2 bytes).
import { isAscii } from 'node:buffer';
import type { Source } from '@tailgrain/shared';
import { detectEncoding, type Encoding } from '../files/index.ts';

const BLOCK_BITS = 14;

export function resolveEncoding(encoding: Source['encoding'], head: Buffer): Encoding {
  return encoding === 'auto' ? detectEncoding(head) : encoding;
}

export class TextView {
  readonly buffer: Buffer;
  /** Offset of the first byte in the decompressed file. */
  readonly base: number;
  readonly text: string;
  readonly unit: 1 | 2;
  private readonly encoding: Encoding;
  private readonly blocks: boolean[] = [];
  private readonly allAscii: boolean;

  constructor(buffer: Buffer, base: number, encoding: Encoding) {
    this.base = base;
    this.encoding = encoding;
    this.unit = encoding === 'utf-16le' || encoding === 'utf-16be' ? 2 : 1;
    if (this.unit === 2) {
      const even = buffer.subarray(0, buffer.length & ~1);
      this.buffer = even;
      this.text = (encoding === 'utf-16be' ? Buffer.from(even).swap16() : even).toString('utf16le');
      this.allAscii = false;
      return;
    }
    this.buffer = buffer;
    this.text = buffer.toString('latin1');
    this.allAscii = isAscii(buffer);
    if (!this.allAscii) {
      for (let i = 0; i < buffer.length; i += 1 << BLOCK_BITS) {
        this.blocks.push(isAscii(buffer.subarray(i, i + (1 << BLOCK_BITS))));
      }
    }
  }

  offset(index: number): number {
    return this.base + index * this.unit;
  }

  /** Decoded text of [from, to), cut to maxBytes. */
  slice(from: number, to: number, maxBytes: number): string {
    let end = Math.min(to, from + Math.floor(maxBytes / this.unit));
    if (this.unit === 2 || this.allAscii) return this.text.slice(from, end);
    let ascii = true;
    for (let b = from >> BLOCK_BITS; ascii && b <= (end - 1) >> BLOCK_BITS; b++) ascii = this.blocks[b] ?? true;
    if (ascii) return this.text.slice(from, end);
    if (this.encoding === 'utf-8') {
      // Do not cut a character in half.
      if (end < to) for (let i = 0; i < 3 && end > from && (this.buffer[end]! & 0xc0) === 0x80; i++) end--;
      return this.buffer.toString('utf8', from, end);
    }
    return decoder(this.encoding).decode(this.buffer.subarray(from, end));
  }
}

const decoders = new Map<string, TextDecoder>();
function decoder(encoding: string): TextDecoder {
  let found = decoders.get(encoding);
  if (!found) decoders.set(encoding, (found = new TextDecoder(encoding)));
  return found;
}
