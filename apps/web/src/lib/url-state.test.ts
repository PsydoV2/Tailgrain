import { describe, expect, it } from 'vitest';
import { decodeQuery, emptyQuery, encodeQuery, timeWindow, type QueryState } from './url-state';

describe('url state', () => {
  it('round trips', () => {
    const state: QueryState = {
      filter: {
        sources: ['a', 'b'], labels: { app: ['shop', 'x&y'] }, levels: ['error'],
        fields: [{ field: 'status', op: '>=', value: '500' }], q: '#a b&c=d', regex: true, case: true,
        exclude: 'health', presets: ['noise'],
      },
      range: 'custom', from: 1000, to: 2000, archives: true, columns: ['status'],
      related: { field: 'id', value: 'abc', scope: 'text' },
    };
    expect(decodeQuery(encodeQuery(state))).toEqual(state);
  });
  it('distinguishes default presets from none', () => {
    expect(decodeQuery('').filter.presets).toBeNull();
    const none = emptyQuery();
    none.filter.presets = [];
    expect(decodeQuery(encodeQuery(none)).filter.presets).toEqual([]);
  });
  it('computes the time window', () => {
    expect(timeWindow(emptyQuery(), 90_000_000)).toEqual({ from: 3_600_000, to: null });
    expect(timeWindow({ ...emptyQuery(), range: '' }, 1)).toEqual({ from: null, to: null });
  });
});
