import { describe, expect, it } from 'vitest';
import { splitHighlights } from './highlight';

describe('highlight', () => {
  it('splits and merges overlaps', () => {
    expect(splitHighlights('An Error, errors', ['error', 'ror'])).toEqual([
      { text: 'An ', hit: false }, { text: 'Error', hit: true }, { text: ', ', hit: false },
      { text: 'error', hit: true }, { text: 's', hit: false },
    ]);
    expect(splitHighlights('Error', ['error'], true)).toEqual([{ text: 'Error', hit: false }]);
  });
  it('treats regex characters as text', () => {
    expect(splitHighlights('a.*b', ['.*'])[1]).toEqual({ text: '.*', hit: true });
  });
});
