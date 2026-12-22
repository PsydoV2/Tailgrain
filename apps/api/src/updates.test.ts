import { describe, expect, it, vi } from 'vitest';
import { setup, testServer } from './lib/test-server.ts';
import { UpdateCheck } from './updates.ts';

const HOUR = 3_600_000;
const reply = (tag: unknown, status = 200) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ tag_name: tag }), { status }));
const create = (version: string, fetch: typeof globalThis.fetch, enabled = () => true) => new UpdateCheck({ version, enabled, fetch });

describe('update check', () => {
  it('reports only newer releases', async () => {
    for (const [current, tag, expected] of [
      ['0.1.0', 'v0.2.0', '0.2.0'], ['0.9.0', 'v0.10.0', '0.10.0'], ['0.2.0', 'v0.2.0', undefined],
      ['1.0.0', 'v0.9.9', undefined], ['0.1.0', 'v0.2.0-rc.1', undefined], ['0.1.0', '<b>', undefined], ['0.1.0', null, undefined],
    ] as const) {
      const updates = create(current, reply(tag));
      await updates.check();
      expect(updates.available()?.version, `${current} -> ${tag}`).toBe(expected);
    }
  });

  it('asks once a day, and after a failure once an hour', async () => {
    const good = reply('v0.2.0');
    const updates = create('0.1.0', good);
    for (const at of [1, HOUR + 2, 23 * HOUR, 24 * HOUR + 2]) await updates.check(at);
    expect(good).toHaveBeenCalledTimes(2);

    for (const bad of [reply('v0.2.0', 403), vi.fn<typeof fetch>(async () => { throw new Error('offline'); })]) {
      const failing = create('0.1.0', bad);
      for (const at of [1, HOUR - 1, HOUR + 2]) await failing.check(at);
      expect(bad).toHaveBeenCalledTimes(2);
      expect(failing.available()).toBeNull();
    }
  });

  it('stays silent when switched off or in development', async () => {
    const fetch = reply('v9.0.0');
    await create('0.1.0', fetch, () => false).check();
    await create('dev', fetch).check();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('tells signed-in users only', async () => {
    const updates = create('0.1.0', reply('v0.2.0'));
    await updates.check();
    const s = await testServer({}, undefined, updates);
    const cookie = await setup(s);
    expect((await s.app.inject('/api/session')).json().update).toBeNull();
    expect((await s.app.inject({ url: '/api/session', headers: { cookie } })).json().update).toEqual({
      version: '0.2.0', current: '0.1.0', url: 'https://github.com/PsydoV2/Tailgrain/releases/tag/v0.2.0',
    });
  });

  it('can be switched off by variable', async () => {
    const s = await testServer({ TAILGRAIN_UPDATE_CHECK: 'off' });
    expect(s.store.get().general.update_check).toBe(false);
    expect(s.config.env.locked).toEqual({ 'general.update_check': 'TAILGRAIN_UPDATE_CHECK' });
    await expect(testServer({ TAILGRAIN_UPDATE_CHECK: 'maybe' })).rejects.toThrow('TAILGRAIN_UPDATE_CHECK');
  });
});
