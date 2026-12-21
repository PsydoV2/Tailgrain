import { describe, expect, it } from 'vitest';
import { parseFieldFilter } from './field-filter';

describe('field filter', () => {
  it('parses operators', () => {
    expect(parseFieldFilter('status>=500')).toEqual({ field: 'status', op: '>=', value: '500' });
    expect(parseFieldFilter(' user.id != 42 ')).toEqual({ field: 'user.id', op: '!=', value: '42' });
    expect(parseFieldFilter('msg~"a=b c"')).toEqual({ field: 'msg', op: '~', value: 'a=b c' });
  });
  it('rejects plain text', () => {
    expect(parseFieldFilter('hello world')).toBeNull();
    expect(parseFieldFilter('=5')).toBeNull();
  });
});
