// Test fixture: a server over temporary directories and a fake SearchApi.

import path from 'node:path';
import os from 'node:os';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { Auth } from '../auth/auth.ts';
import { loadConfig } from '../config.ts';
import type { LiveListener, SearchApi } from '../contracts.ts';
import { buildServer } from '../server.ts';
import { SettingsStore } from '../settings/store.ts';
import type { UpdateCheck } from '../updates.ts';

export const PASSWORD = 'correct horse battery';

export function fakeSearch() {
  const listeners = new Set<LiveListener>();
  const result = {
    entries: [], cursor: null, timedOut: false, completeUntil: null, archivesAvailable: false, problems: [],
    stats: { files: 0, bytes: 0, ms: 0 },
  };
  const api: SearchApi = {
    search: async () => result,
    related: async () => result,
    entry: async () => ({}) as never,
    meta: async () => ({}) as never,
    sources: async () => ({ sources: [], directories: [] }),
    preview: async () => ({}) as never,
    subscribe: (_filter, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reload: () => {},
    close: async () => {},
  };
  return { api, listeners };
}

export async function testServer(env: Record<string, string> = {}, dirs?: { data: string; logs: string; web: string }, updates?: UpdateCheck) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tailgrain-'));
  const paths = dirs ?? { data: path.join(root, 'data'), logs: path.join(root, 'logs'), web: path.join(root, 'web') };
  if (!dirs) {
    mkdirSync(path.join(paths.logs, 'app'), { recursive: true });
    mkdirSync(path.join(paths.web, 'assets'), { recursive: true });
    writeFileSync(path.join(paths.web, 'index.html'), '<html><head><base href="/"></head><body></body></html>');
    writeFileSync(path.join(paths.web, 'assets', 'a.js'), '1');
  }
  const config = loadConfig({
    TAILGRAIN_DATA_DIR: paths.data, TAILGRAIN_LOGS_DIR: paths.logs, TAILGRAIN_WEB_DIR: paths.web, ...env,
  });
  const printed: string[] = [];
  const store = new SettingsStore({ dataDir: config.dataDir, logsDir: config.logsDir, env: config.env, pollMs: 0 });
  const auth = new Auth({
    dataDir: config.dataDir, enabled: config.auth, passwordHashFile: config.passwordHashFile,
    print: (text) => printed.push(text), sleep: async () => {},
  });
  const search = fakeSearch();
  const app = await buildServer({ config, store, auth, search: search.api, updates });
  const code = () => {
    auth.ensureCode();
    return /code: {2}([A-Z0-9-]+)/.exec(printed.join('').split('Tailgrain setup ').at(-1)!)![1]!;
  };
  return { app, store, auth, search, config, paths, printed, code };
}

export const cookieOf = (response: { headers: Record<string, unknown> }) =>
  String([response.headers['set-cookie']].flat()[0]).split(';')[0]!;

export const post = (app: FastifyInstance, url: string, payload: object, cookie?: string, extra: InjectOptions = {}) =>
  app.inject({
    ...extra, method: 'POST', url, payload,
    headers: { ...(cookie ? { cookie } : {}), ...(extra.headers ?? {}) },
  });

export async function setup(server: Awaited<ReturnType<typeof testServer>>): Promise<string> {
  const response = await post(server.app, `${server.config.basePath}api/setup`, {
    step: 'finish', code: server.code(), username: 'admin', password: PASSWORD,
  });
  if (response.statusCode !== 200) throw new Error(response.body);
  return cookieOf(response);
}
