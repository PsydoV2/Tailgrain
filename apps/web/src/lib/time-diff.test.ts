import { describe, expect, it } from 'vitest';
import { settingsSchema } from '@tailgrain/shared';
import { formatTime, fromLocalInput } from './time';
import { diffValues, reapply } from './diff';

describe('time', () => {
  it('converts wall time in a zone and back', () => {
    const ms = fromLocalInput('2026-12-21T10:00:00', 'Europe/Berlin')!;
    expect(ms).toBe(Date.parse('2026-12-21T09:00:00Z'));
    expect(formatTime(ms, 'Europe/Berlin', false)).toBe('2026-12-21 10:00:00');
  });
});

describe('settings diff', () => {
  const base = settingsSchema.parse({});
  it('names changes and reapplies only mine', () => {
    const mine = { ...base, general: { ...base.general, timezone: 'Europe/Berlin' } };
    const server = { ...base, general: { ...base.general, language: 'de' as const }, link_fields: ['x'] };
    expect(diffValues(base, mine)).toEqual([{ path: 'general.timezone', before: 'UTC', after: 'Europe/Berlin' }]);
    expect(reapply(base, mine, server)).toMatchObject({ general: { timezone: 'Europe/Berlin', language: 'de' }, link_fields: ['x'] });
  });
});
