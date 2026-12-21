import { describe, expect, it } from 'vitest';
import { clientInfo } from './client-ip.ts';
import { generateSetupCode } from './setup-code.ts';
import { throttleKey } from './throttle.ts';

describe('auth helpers', () => {
  it('walks X-Forwarded-For from the right through trusted proxies', () => {
    const trusted = ['10.0.0.0/8'];
    expect(clientInfo('10.0.0.1', '6.6.6.6, 198.51.100.7, 10.0.0.2', trusted).ip).toBe('198.51.100.7');
    expect(clientInfo('::ffff:10.0.0.1', 'garbage', trusted).ip).toBe('10.0.0.1');
    expect(clientInfo('203.0.113.1', '1.2.3.4', trusted)).toEqual({ ip: '203.0.113.1', viaTrusted: false, unknownProxy: null });
  });

  it('groups IPv6 by /64', () => {
    expect(throttleKey('2001:db8:0:0:1::1')).toBe(throttleKey('2001:db8::ffff'));
    expect(throttleKey('2001:db8:0:1::1')).not.toBe(throttleKey('2001:db8::1'));
  });

  it('generates readable codes', () => {
    expect(generateSetupCode()).toMatch(/^([A-HJ-NP-Z2-9]{4}-){2}[A-HJ-NP-Z2-9]{4}$/);
  });
});
