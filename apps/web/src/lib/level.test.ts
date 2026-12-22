import { expect, it } from 'vitest';
import { levelClass } from './level';

it('styles known levels in any case and leaves the rest neutral', () => {
  expect(levelClass('info')).toBe('level level-info');
  expect(levelClass('REQUEST')).toBe('level level-request');
  expect(levelClass('AUDIT')).toBe('level level-other');
  expect(levelClass(null)).toBe('level level-none');
});
