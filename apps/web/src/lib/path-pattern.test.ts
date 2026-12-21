import { describe, expect, it } from 'vitest';
import { buildPattern, dateFormat, mergeBlocks, tokenizePath, type Block } from './path-pattern';

const assign = (blocks: Block[], text: string, name: string) =>
  blocks.map((b) => (b.text === text ? { ...b, role: { kind: 'name' as const, name } } : b));

describe('path pattern', () => {
  it('proposes app, date and level for day folders', () => {
    expect(buildPattern(tokenizePath('shop/2026-01-01/error.log'))).toBe('{app}/{date:%Y-%m-%d}/{level}.log');
  });
  it('splits inside a file name', () => {
    expect(buildPattern(assign(tokenizePath('service-20260101.log'), 'service', 'service'))).toBe('{service}-{date:%Y%m%d}.log');
  });
  it('keeps the archive marker', () => {
    expect(buildPattern(tokenizePath('shop/2026-01-01.tar.gz!/web/info.log'))).toBe('{app}/{date:%Y-%m-%d}.tar.gz!/web/{level}.log');
  });
  it('joins blocks and supports wildcards', () => {
    const blocks = mergeBlocks(tokenizePath('my-api.log'), 0);
    expect(blocks[0]!.text).toBe('my-api');
    expect(buildPattern(blocks.map((b, i) => (i ? b : { ...b, role: { kind: 'any' as const } })))).toBe('*.log');
    expect(buildPattern(tokenizePath('app.log-20260101'))).toBe('app.log-{date:%Y%m%d}');
  });
  it('recognises dates', () => {
    expect(dateFormat('21.12.2026')).toBe('%d.%m.%Y');
    expect(dateFormat('20261341')).toBeNull();
  });
});
