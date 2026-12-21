import { describe, expect, it } from 'vitest';
import type { RawLine } from '../contracts.ts';
import { readLines, type ReadLinesOptions } from './lines.ts';

async function read(data: Buffer, chunk = data.length || 1, opts: Partial<ReadLinesOptions> = {}) {
  async function* chunks() {
    for (let i = 0; i < data.length; i += chunk) yield data.subarray(i, i + chunk);
  }
  const lines: RawLine[] = [];
  for await (const batch of readLines(chunks(), { startOffset: 0, maxLineBytes: 1024, encoding: 'auto', ...opts })) {
    lines.push(...batch);
  }
  return lines;
}

describe('readLines', () => {
  const text = 'äöü €\r\nsmile 😀\n\nplain\r\nlast';
  it.each([1, 2, 3, 5, 7, 1000])('keeps byte offsets with chunk size %i', async (size) => {
    const data = Buffer.from(text);
    const lines = await read(data, size);
    expect(lines.map((l) => l.text)).toEqual(['äöü €', 'smile 😀', '', 'plain', 'last']);
    for (const l of lines) {
      expect(data.subarray(l.offset, l.offset + l.length).toString().replace(/\r?\n$/, '')).toBe(l.text);
    }
    expect(lines.map((l) => l.complete)).toEqual([true, true, true, true, false]);
  });

  it.each([1, 3, 4, 1000])('reads UTF-16 LE and BE with chunk size %i', async (size) => {
    const le = Buffer.from('﻿a ਊ\r\nb😀\nend', 'utf16le');
    for (const data of [le, Buffer.from(le).swap16()]) {
      const lines = await read(data, size);
      expect(lines.map((l) => l.text)).toEqual(['a ਊ', 'b😀', 'end']);
      expect(lines.map((l) => l.offset)).toEqual([0, 12, 20]);
    }
  });

  it.each([10, 4096, 100_000])('cuts long lines and counts all bytes (chunk %i)', async (size) => {
    const data = Buffer.from(`x\n${'a'.repeat(1023)}€${'b'.repeat(5000)}\r\nnext\n${'c'.repeat(1024)}\r\n${'d'.repeat(1025)}\n`);
    const lines = await read(data, size);
    expect(lines.map((l) => [l.text.length, l.truncated])).toEqual(
      [[1, false], [1023, true], [4, false], [1024, false], [1024, true]]);
    expect(lines[1]!.length).toBe(1023 + 3 + 5000 + 2);
    expect(lines[2]!.offset).toBe(2 + lines[1]!.length);
  });

  it('handles empty input, BOM, single-byte encodings and rawFilter', async () => {
    expect(await read(Buffer.alloc(0))).toEqual([]);
    expect((await read(Buffer.from('﻿hi\n')))[0]).toMatchObject({ text: 'hi', length: 6 });
    expect((await read(Buffer.from([0x80, 0xe4, 10]), 1, { encoding: 'windows-1252' }))[0]!.text).toBe('€ä');
    expect((await read(Buffer.from([0xa4, 10]), 1, { encoding: 'iso-8859-15' }))[0]!.text).toBe('€');
    const kept = await read(Buffer.from('a\nbb\nc\n'), 100, { rawFilter: (l) => l[0] !== 0x62 });
    expect(kept.map((l) => [l.text, l.offset])).toEqual([['a', 0], ['c', 5]]);
  });
});
