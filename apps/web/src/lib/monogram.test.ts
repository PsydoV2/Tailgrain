import { expect, it } from 'vitest';
import { monogram } from './monogram';

it('shortens names to two letters', () => {
  expect(monogram('Fehler')).toBe('Fe');
  expect(monogram('alle Requests heute')).toBe('AR');
  expect(monogram('5xx-errors')).toBe('5E');
  expect(monogram('ü')).toBe('Ü');
  expect(monogram('🔥')).toBe('🔥');
});
