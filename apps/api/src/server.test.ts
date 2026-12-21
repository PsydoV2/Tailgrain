import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import argon2 from 'argon2';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from './lib/errors.ts';
import { cookieOf, PASSWORD, post, setup, testServer } from './lib/test-server.ts';

const login = (s: Awaited<ReturnType<typeof testServer>>, password = PASSWORD, extra = {}, username = 'admin') =>
  post(s.app, '/api/login', { username, password }, undefined, extra);

describe('setup and sessions', () => {
  it('needs the code and closes afterwards', async () => {
    const s = await testServer();
    const code = s.code();
    expect((await post(s.app, '/api/setup', { step: 'check', code: 'AAAA-BBBB-CCCC' })).statusCode).toBe(403);
    expect((await post(s.app, '/api/setup', { step: 'finish', username: 'admin', password: PASSWORD, code: '' })).statusCode).toBe(403);
    expect((await post(s.app, '/api/setup', { step: 'check', code: code.toLowerCase().replaceAll('-', '') })).statusCode).toBe(200);
    const cookie = await setup(s);
    expect((await s.app.inject({ url: '/api/settings', headers: { cookie } })).statusCode).toBe(200);
    const again = await post(s.app, '/api/setup', { step: 'finish', code, username: 'evil', password: PASSWORD });
    expect(again.statusCode).toBe(409);
  });

  it('replaces the code after five wrong ones', async () => {
    const s = await testServer();
    const first = s.code();
    for (let i = 0; i < 5; i++) await post(s.app, '/api/setup', { step: 'check', code: 'x' });
    expect(s.code()).not.toBe(first);
    expect((await post(s.app, '/api/setup', { step: 'check', code: first })).statusCode).toBe(403);
  });

  it('rejects every non-public API route without a session', async () => {
    const s = await testServer();
    const publicRoutes = ['/api/setup', '/api/login', '/api/session'];
    const routes = s.app.routeList.filter((r) => r.url.startsWith('/api/') && !publicRoutes.includes(r.url) && r.method !== 'HEAD');
    expect(routes.length).toBeGreaterThanOrEqual(16);
    for (const { method, url } of routes) {
      const response = await s.app.inject({ method: method as 'GET', url, payload: method === 'POST' ? {} : undefined });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('locks again when auth.json disappears', async () => {
    const s = await testServer();
    const cookie = await setup(s);
    rmSync(path.join(s.paths.data, 'auth.json'));
    expect((await s.app.inject({ url: '/api/settings', headers: { cookie } })).statusCode).toBe(401);
    expect((await s.app.inject('/api/session')).json().setupRequired).toBe(true);
  });

  it('resets through the request file', async () => {
    const s = await testServer();
    const cookie = await setup(s);
    writeFileSync(path.join(s.paths.data, 'reset-request'), 'ABCD-EFGH-JKLM\n');
    s.auth.checkReset();
    expect((await s.app.inject({ url: '/api/settings', headers: { cookie } })).statusCode).toBe(401);
    expect((await post(s.app, '/api/setup', { step: 'check', code: 'abcd efgh jklm' })).statusCode).toBe(200);
  });

  it('gives the same answer for wrong user and password, then locks per /64', async () => {
    const s = await testServer();
    await setup(s);
    const from = (ip: string) => ({ remoteAddress: ip });
    const a = await login(s, 'wrong password!!', from('2001:db8::1'));
    const b = await login(s, PASSWORD, from('2001:db8::2'), 'nobody');
    expect([a.statusCode, a.body]).toEqual([b.statusCode, b.body]);
    for (let i = 0; i < 3; i++) await login(s, 'wrong password!!', from('2001:db8::3'));
    const locked = await login(s, PASSWORD, from('2001:db8::4'));
    expect(locked.statusCode).toBe(429);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(800);
    expect((await login(s, PASSWORD, from('2001:db8:0:1::1'))).statusCode).toBe(200);
  });

  it('ignores forged X-Forwarded-For', async () => {
    const s = await testServer();
    await setup(s);
    const from = (i: number) => ({ remoteAddress: '203.0.113.9', headers: { 'x-forwarded-for': `198.51.100.${i}` } });
    for (let i = 0; i < 5; i++) await login(s, 'wrong password!!', from(i));
    expect((await login(s, PASSWORD, from(9))).statusCode).toBe(429);
  });

  it('only delays behind an unknown proxy and warns', async () => {
    const s = await testServer();
    await setup(s);
    const proxy = { remoteAddress: '::ffff:172.18.0.2', headers: { 'x-forwarded-for': '198.51.100.1' } };
    for (let i = 0; i < 8; i++) await login(s, 'wrong password!!', proxy);
    const ok = await login(s, PASSWORD, proxy);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().warnings).toContainEqual({ code: 'UNKNOWN_PROXY', detail: '172.18.0.2' });
  });

  it('marks the cookie Secure only for HTTPS from a trusted proxy', async () => {
    const s = await testServer({ TAILGRAIN_TRUSTED_PROXIES: '10.0.0.0/8' });
    await setup(s);
    const proto = { 'x-forwarded-proto': 'https' };
    const trusted = await login(s, PASSWORD, { remoteAddress: '10.1.1.1', headers: proto });
    const direct = await login(s, PASSWORD, { remoteAddress: '203.0.113.1', headers: proto });
    expect(String(trusted.headers['set-cookie'])).toMatch(/tailgrain\.sid=.*HttpOnly.*Secure.*SameSite=Lax/);
    expect(String(direct.headers['set-cookie'])).not.toContain('Secure');
  });

  it('ends the other sessions on password change', async () => {
    const s = await testServer();
    const first = await setup(s);
    const second = cookieOf(await login(s));
    const change = { current: PASSWORD, next: 'another long password' };
    expect((await post(s.app, '/api/password', { ...change, current: 'no' }, first)).statusCode).toBe(403);
    expect((await post(s.app, '/api/password', change, first)).statusCode).toBe(200);
    expect((await s.app.inject({ url: '/api/meta', headers: { cookie: first } })).statusCode).toBe(200);
    expect((await s.app.inject({ url: '/api/meta', headers: { cookie: second } })).statusCode).toBe(401);
    await post(s.app, '/api/logout', {}, first);
    expect((await s.app.inject({ url: '/api/meta', headers: { cookie: first } })).statusCode).toBe(401);
  });

  it('delays one at a time behind an unknown proxy and limits the queue', async () => {
    const s = await testServer();
    await setup(s);
    const proxy = { remoteAddress: '192.168.1.66', headers: { 'x-forwarded-for': '1.2.3.4' } };
    const waits: (() => void)[] = [];
    Object.assign(s.auth, { sleep: () => new Promise<void>((resolve) => waits.push(resolve)) });
    expect((await login(s, PASSWORD, proxy)).statusCode).toBe(200);
    expect(waits).toHaveLength(0);
    await login(s, 'wrong password!!', proxy);
    const done: number[] = [];
    const jobs = Array.from({ length: 20 }, () =>
      login(s, 'wrong password!!', proxy).then((r) => done.push(r.statusCode)));
    await vi.waitFor(() => expect(done).toHaveLength(14));
    expect(done.every((code) => code === 429)).toBe(true);
    for (let i = 1; i <= 6; i++) {
      await vi.waitFor(() => expect(waits).toHaveLength(i));
      // Nobody else starts to sleep while this one does.
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(waits).toHaveLength(i);
      waits[i - 1]!();
    }
    await Promise.all(jobs);
    expect(done.filter((code) => code === 401)).toHaveLength(6);
  });

  it('does not let parallel requests avoid the global delay', async () => {
    const s = await testServer();
    await setup(s);
    for (let i = 0; i < 21; i++) await login(s, 'wrong password!!', { remoteAddress: `203.0.113.${i}` });
    let sleeping = 0;
    let most = 0;
    Object.assign(s.auth, {
      sleep: async () => {
        most = Math.max(most, ++sleeping);
        await new Promise((resolve) => setTimeout(resolve, 20));
        sleeping--;
      },
    });
    const codes = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      login(s, 'wrong password!!', { remoteAddress: `198.51.100.${i}` }).then((r) => r.statusCode)));
    expect(most).toBe(1);
    expect(codes.filter((code) => code === 429)).toHaveLength(6);
  });

  it('ends sessions when the password hash file is replaced', async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'tailgrain-hash-')), 'hash');
    writeFileSync(file, await argon2.hash(PASSWORD));
    // Old enough to be cached.
    utimesSync(file, new Date(0), new Date(0));
    const s = await testServer({ TAILGRAIN_PASSWORD_HASH_FILE: file });
    const cookie = cookieOf(await login(s));
    const get = () => s.app.inject({ url: '/api/settings', headers: { cookie } });
    expect((await get()).statusCode).toBe(200);
    writeFileSync(file, await argon2.hash('another long password'));
    expect((await get()).statusCode).toBe(401);
    expect((await s.app.inject({ url: '/api/session', headers: { cookie } })).json().authenticated).toBe(false);
  });

  it('rejects a login which was in flight during a password change', async () => {
    const s = await testServer();
    const first = await setup(s);
    const verify = s.auth.passwords.verify.bind(s.auth.passwords);
    let finish = () => {};
    const gate = new Promise<void>((resolve) => (finish = resolve));
    let held = false;
    s.auth.passwords.verify = async (hash, password) => {
      const ok = await verify(hash, password);
      if (!held) {
        held = true;
        await gate;
      }
      return ok;
    };
    const slow = login(s).then((r) => r);
    await vi.waitFor(() => expect(held).toBe(true));
    const change = { current: PASSWORD, next: 'another long password' };
    expect((await post(s.app, '/api/password', change, first)).statusCode).toBe(200);
    finish();
    const cookie = cookieOf(await slow);
    expect((await s.app.inject({ url: '/api/meta', headers: { cookie } })).statusCode).toBe(401);
    expect((await s.app.inject({ url: '/api/meta', headers: { cookie: first } })).statusCode).toBe(200);
  });

  it('refuses a public_url which would lock the browser out', async () => {
    const s = await testServer();
    const cookie = await setup(s);
    const current = async () => (await s.app.inject({ url: '/api/settings', headers: { cookie } })).json();
    const save = async (url: string, headers: Record<string, string> = { origin: 'http://h:1', host: 'h:1' }) => {
      const { settings, revision } = await current();
      settings.general.public_url = url;
      return post(s.app, '/api/settings', { settings, revision }, cookie, { headers });
    };
    expect((await save('http://[')).statusCode).toBe(400);
    const wrong = await save('https://elsewhere.example');
    expect([wrong.statusCode, wrong.json().error.code]).toEqual([409, 'PUBLIC_URL_MISMATCH']);
    expect((await save('http://H:1/logs/')).statusCode).toBe(200);
    // Scripts send no Origin.
    expect((await save('https://elsewhere.example', {})).statusCode).toBe(200);
    expect((await save('http://h:1', {})).statusCode).toBe(200);

    const items = (await s.app.inject({ url: '/api/settings/history', headers: { cookie } })).json().items;
    const headers = { origin: 'http://h:1', host: 'h:1' };
    const codes: string[] = [];
    for (const item of items as { id: string }[]) {
      const { revision } = await current();
      const response = await post(s.app, '/api/settings/history', { id: item.id, revision }, cookie, { headers });
      if (response.statusCode !== 200) codes.push(response.json().error.code);
    }
    expect(codes).toContain('PUBLIC_URL_MISMATCH');
  });

  it('needs no session with auth off', async () => {
    const s = await testServer({ TAILGRAIN_AUTH: 'off' });
    expect((await s.app.inject('/api/settings')).statusCode).toBe(200);
    expect((await s.app.inject('/api/session')).json().warnings).toContainEqual({ code: 'AUTH_DISABLED' });
  });
});

describe('http', () => {
  it('limits what a client without login can hold', async () => {
    const s = await testServer();
    expect(s.app.server.requestTimeout).toBe(30_000);
    expect(s.app.server.maxConnections).toBe(1000);
    const big = { filler: 'x'.repeat(9000) };
    let cookie: string | undefined;
    for (const url of ['/api/login', '/api/setup', '/api/logout', '/api/password']) {
      cookie = url === '/api/logout' ? await setup(s) : cookie;
      expect((await post(s.app, url, big, cookie)).statusCode, url).toBe(413);
    }
    // Unknown URLs answer without reading the body.
    expect((await post(s.app, '/nope', { filler: 'x'.repeat(2_000_000) })).statusCode).toBe(404);
  });

  it('checks the Origin of POSTs', async () => {
    const s = await testServer();
    await setup(s);
    expect((await login(s, PASSWORD, { headers: { origin: 'https://evil.example', host: 'logs.test' } })).statusCode).toBe(403);
    expect((await login(s, PASSWORD, { headers: { origin: 'null' } })).statusCode).toBe(403);
    expect((await login(s, PASSWORD, { headers: { origin: 'http://logs.test', host: 'logs.test' } })).statusCode).toBe(200);
  });

  it('sends the security headers', async () => {
    const s = await testServer();
    const { headers } = await s.app.inject('/api/session');
    expect(headers['content-security-policy']).toBe(
      "default-src 'none';script-src 'self';style-src 'self';img-src 'self';font-src 'self';connect-src 'self';form-action 'self';base-uri 'self';frame-ancestors 'none'",
    );
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['cache-control']).toBe('no-store');
    expect(headers['strict-transport-security']).toBeUndefined();
  });

  it('serves everything under the base path with <base> and caching', async () => {
    const s = await testServer({ TAILGRAIN_BASE_PATH: '/logs' });
    expect((await s.app.inject('/logs/healthz')).body).toBe('ok');
    expect((await s.app.inject('/healthz')).statusCode).toBe(404);
    expect((await s.app.inject('/api/session')).statusCode).toBe(404);
    for (const url of ['/logs/', '/logs/index.html', '/logs/some/view']) {
      const page = await s.app.inject(url);
      expect(page.body).toContain('<base href="/logs/">');
      expect(page.headers['cache-control']).toBe('no-cache');
    }
    expect((await s.app.inject('/logs/assets/a.js')).headers['cache-control']).toContain('immutable');
    expect((await s.app.inject('/logs/assets/missing.js')).statusCode).toBe(404);
    expect((await s.app.inject('/logs/api/nope')).statusCode).toBe(404);
    const cookie = await setup(s);
    expect((await s.app.inject({ url: '/logs/api/meta', headers: { cookie } })).statusCode).toBe(200);
  });

  it('streams search results and reports early errors as HTTP errors', async () => {
    const s = await testServer();
    const cookie = await setup(s);
    s.search.api.search = async (_req, { onProgress }) => {
      for (let i = 0; i < 5; i++) onProgress!({ files: i, filesTotal: 5, bytes: 0, matches: 0 });
      throw new AppError(422, 'PATTERN_TOO_SLOW', 'slow');
    };
    const late = await post(s.app, '/api/search', {}, cookie);
    expect(late.statusCode).toBe(200);
    expect(late.body.trim().split('\n').map((l) => JSON.parse(l).type)).toEqual(['progress', 'error']);
    s.search.api.search = async () => {
      throw new AppError(429, 'TOO_MANY_SEARCHES', 'busy');
    };
    expect((await post(s.app, '/api/search', {}, cookie)).statusCode).toBe(429);
    expect((await post(s.app, '/api/related', { field: 'id', value: '1' }, cookie)).body).toContain('"type":"result"');
  });
});
