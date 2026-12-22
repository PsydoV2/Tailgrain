import { describe, expect, it } from 'vitest';
import type { Entry } from '@tailgrain/shared';
import { columnTracks } from './columns';

const entry = (part: Partial<Entry>) => ({ level: 'info', source: 'app', message: '', fields: {}, ...part }) as Entry;

describe('columnTracks', () => {
  it('fits fields to their longest value, within limits', () => {
    const entries = [entry({ fields: { id: 'x'.repeat(36), long: 'y'.repeat(500) } }), entry({ fields: { status: 200 } })];
    expect(columnTracks(entries, ['id', 'status', 'long', 'missing'], true).template)
      .toBe('15.5em 9ch 9ch 37ch 7ch 41ch 8ch minmax(30em, 1fr)');
  });

  it('makes room for the longest visible line when lines do not wrap', () => {
    const entries = [entry({ message: `short\n${'z'.repeat(200)}\n${'z'.repeat(300)}` })];
    expect(columnTracks(entries, [], false).template).toContain('minmax(max(30em, 212ch), 1fr)');
    expect(columnTracks([entry({ message: 'z'.repeat(9000) })], [], false).template).toContain('1012ch');
  });
});
