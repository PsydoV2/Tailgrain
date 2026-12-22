// Environment variables only (KONZEPT.md 6.3). Everything else lives in the
// settings file.

import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generalSchema, limitsSchema, type General, type Limits } from '@tailgrain/shared';
import { isProxyEntry } from './auth/client-ip.ts';

export interface EnvOverrides {
  general: Partial<General>;
  limits: Partial<Limits>;
  /** Dotted settings path -> variable name. */
  locked: Record<string, string>;
}

export interface Config {
  port: number;
  host: string;
  /** Always starts and ends with `/`. */
  basePath: string;
  auth: boolean;
  passwordHashFile: string | null;
  username: string;
  /** `dev` unless built as a release image. */
  version: string;
  dataDir: string;
  logsDir: string;
  webDir: string;
  env: EnvOverrides;
}

export class ConfigError extends Error {}

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const get = (name: string) => {
    const value = env[name]?.trim();
    return value === undefined || value === '' ? undefined : value;
  };
  const dev = env.NODE_ENV !== 'production';
  const repo = path.resolve(here, '../../..');
  const dir = (name: string, prod: string, devName: string) =>
    get(name) ? path.resolve(get(name)!) : dev ? path.join(repo, devName) : prod;

  const port = Number(get('PORT') ?? 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError(`PORT must be a port number, got "${get('PORT')}"`);
  }

  let basePath = get('TAILGRAIN_BASE_PATH') ?? '/';
  if (!basePath.startsWith('/')) basePath = `/${basePath}`;
  if (!basePath.endsWith('/')) basePath = `${basePath}/`;
  if (!/^\/([A-Za-z0-9._~-]+\/)*$/.test(basePath)) {
    throw new ConfigError(`TAILGRAIN_BASE_PATH must be a plain path such as /logs/, got "${basePath}"`);
  }

  const auth = get('TAILGRAIN_AUTH') ?? 'on';
  if (auth !== 'on' && auth !== 'off') {
    throw new ConfigError(`TAILGRAIN_AUTH must be "on" or "off", got "${auth}"`);
  }

  const overrides: EnvOverrides = { general: {}, limits: {}, locked: {} };
  for (const [section, schema] of [['general', generalSchema], ['limits', limitsSchema]] as const) {
    for (const [key, field] of Object.entries(schema.shape)) {
      const variable = `TAILGRAIN_${key.toUpperCase()}`;
      const raw = get(variable);
      if (raw === undefined) continue;
      let value: unknown = raw;
      if (key === 'trusted_proxies') {
        const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
        const bad = list.find((entry) => !isProxyEntry(entry));
        if (bad !== undefined) throw new ConfigError(`${variable}: "${bad}" is not an IP or CIDR range`);
        value = list;
      } else if (key === 'update_check') {
        value = { on: true, true: true, off: false, false: false }[raw.toLowerCase()];
        if (value === undefined) throw new ConfigError(`${variable} must be "on" or "off", got "${raw}"`);
      } else if (section === 'limits' && key !== 'search_timeout') {
        value = Number(raw);
      }
      const parsed = field.safeParse(value);
      if (!parsed.success) {
        throw new ConfigError(`${variable}: ${parsed.error.issues.map((i: { message: string }) => i.message).join('; ')}`);
      }
      (overrides[section] as Record<string, unknown>)[key] = parsed.data;
      overrides.locked[`${section}.${key}`] = variable;
    }
  }

  const passwordHashFile = get('TAILGRAIN_PASSWORD_HASH_FILE') ?? null;
  if (passwordHashFile && auth === 'on') {
    let hash = '';
    try {
      hash = readFileSync(passwordHashFile, 'utf8').trim();
    } catch (error) {
      throw new ConfigError(`TAILGRAIN_PASSWORD_HASH_FILE cannot be read: ${(error as Error).message}`);
    }
    if (!hash.startsWith('$argon2')) {
      throw new ConfigError('TAILGRAIN_PASSWORD_HASH_FILE does not contain an argon2 hash');
    }
  }

  return {
    port,
    host: get('HOST') ?? '0.0.0.0',
    basePath,
    auth: auth === 'on',
    passwordHashFile,
    username: get('TAILGRAIN_USERNAME') ?? 'admin',
    version: get('APP_VERSION') ?? 'dev',
    dataDir: dir('TAILGRAIN_DATA_DIR', '/data', 'dev-data'),
    logsDir: dir('TAILGRAIN_LOGS_DIR', '/logs', 'dev-logs'),
    webDir: get('TAILGRAIN_WEB_DIR') ? path.resolve(get('TAILGRAIN_WEB_DIR')!) : path.resolve(here, '../../web/dist'),
    env: overrides,
  };
}
