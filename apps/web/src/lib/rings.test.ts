import { expect, it } from 'vitest';
import { ringPosition } from './rings';

const ring = (ref: string, time: number) => ({ ref, time });

it('places entries linearly in time, in both sort orders', () => {
  const desc = [ring('a', 100), ring('b', 90), ring('c', 0)];
  const at = ringPosition(desc, 120, 10);
  expect(desc.map(at)).toEqual([10, 20, 110]);
  const asc = desc.toReversed();
  expect(asc.map(ringPosition(asc, 120, 10))).toEqual([10, 100, 110]);
});

it('keeps entries outside the range at the edge', () => {
  const at = ringPosition([ring('a', 100), ring('b', 0)], 120, 10);
  expect(at(ring('x', 200))).toBe(10);
});

it('spreads entries of one moment evenly', () => {
  const same = [ring('a', 5), ring('b', 5)];
  expect(same.map(ringPosition(same, 120, 10))).toEqual([35, 85]);
});
