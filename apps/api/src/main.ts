// Entry point of the server.

import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Auth } from './auth/auth.ts';
import { ConfigError, loadConfig, type Config } from './config.ts';
import { buildServer } from './server.ts';
import { SettingsStore } from './settings/store.ts';
import { UpdateCheck } from './updates.ts';

export function loadConfigOrExit(): Config {
  try {
    return loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(`Configuration error: ${error.message}`);
    process.exit(1);
  }
}

export async function serve(): Promise<void> {
  const config = loadConfigOrExit();
  try {
    mkdirSync(config.dataDir, { recursive: true });
  } catch {
    // Reported as DATA_NOT_WRITABLE in the UI.
  }
  const store = new SettingsStore({ dataDir: config.dataDir, logsDir: config.logsDir, env: config.env });
  for (const warning of store.warnings()) console.warn(`${warning.code}: ${warning.detail}`);
  const auth = new Auth({
    dataDir: config.dataDir,
    enabled: config.auth,
    passwordHashFile: config.passwordHashFile,
    username: config.username,
  });
  const { SearchService } = await import('./search/service.ts');
  const search = new SearchService({ getSettings: () => store.get(), logsRoot: config.logsDir });
  const updates = new UpdateCheck({ version: config.version, enabled: () => store.get().general.update_check });
  const app = await buildServer({ config, store, auth, search, updates, logger: true });
  // Picks up hand edits also while nobody sends requests (live mode).
  const poll = setInterval(() => store.get(), 3000);
  poll.unref();

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    clearInterval(poll);
    auth.stop();
    updates.stop();
    await app.close();
    await search.close();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void shutdown());

  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    console.error(`Cannot listen on ${config.host}:${config.port}: ${(error as Error).message}`);
    process.exit(1);
  }
  if (!config.auth) console.warn('TAILGRAIN_AUTH=off: everybody who reaches this server can read the logs.');
  auth.start();
  updates.start();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await serve();
