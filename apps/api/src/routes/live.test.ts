import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { post, setup, testServer } from '../lib/test-server.ts';
import { SseWriter } from './live.ts';

describe('live', () => {
  it('drops entries for a slow client and reports the count', () => {
    let out = '';
    const sink = { writableLength: 100, write: (chunk: string) => (out += chunk) };
    const writer = new SseWriter(sink, 10);
    writer.send('entries', { entries: [{}, {}] as never });
    writer.send('entries', { entries: [{}] as never });
    expect(out).toBe('');
    sink.writableLength = 0;
    writer.heartbeat();
    expect(out).toContain('event: skipped\ndata: {"count":3}');
  });

  it('ends the stream on logout and limits streams per session', async () => {
    const s = await testServer();
    const cookie = await setup(s);
    const { stream } = (await post(s.app, '/api/live', {}, cookie)).json() as { stream: string };
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    const response = await fetch(`${url}/api/live/${stream}`, { headers: { cookie } });
    expect(response.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    for (const listener of s.search.listeners) listener('skipped', { count: 7 });
    for (let i = 0; i < 9; i++) expect((await post(s.app, '/api/live', {}, cookie)).statusCode).toBe(200);
    expect((await post(s.app, '/api/live', {}, cookie)).statusCode).toBe(429);
    await post(s.app, '/api/logout', {}, cookie);
    const text = await response.text(); // resolves only if the server ends it
    expect(text).toContain('event: skipped');
    expect(s.search.listeners.size).toBe(0);
    await s.app.close();
  });

  it('ends the stream at the next heartbeat when the credentials change', async () => {
    const s = await testServer();
    const cookie = await setup(s);
    const { stream } = (await post(s.app, '/api/live', {}, cookie)).json() as { stream: string };
    const url = await s.app.listen({ port: 0, host: '127.0.0.1' });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const response = await fetch(`${url}/api/live/${stream}`, { headers: { cookie } });
      const file = path.join(s.paths.data, 'auth.json');
      writeFileSync(file, readFileSync(file, 'utf8').replace(/"hash":"[^"]+"/, '"hash":"$argon2-replaced"'));
      vi.advanceTimersByTime(15_000);
      await response.text(); // resolves only if the server ends it
      expect(s.search.listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    await s.app.close();
  });
});
