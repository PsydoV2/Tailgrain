import { describe, expect, it } from 'vitest';
import { readNdjson } from './ndjson';

describe('ndjson', () => {
  it('survives any chunk border, also inside a character', async () => {
    const bytes = new TextEncoder().encode('{"a":"ü"}\n\n{"a":2}\n{"a":3}');
    for (let size = 1; size < 9; size++) {
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size));
          c.close();
        },
      });
      const out: unknown[] = [];
      for await (const line of readNdjson(stream)) out.push(line);
      expect(out).toEqual([{ a: 'ü' }, { a: 2 }, { a: 3 }]);
    }
  });
});
