// /data/settings.json (KONZEPT.md 6.4). Precedence: env > file > default.

import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  accessSync, constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync,
} from 'node:fs';
import {
  settingsSchema, type Settings, type SettingsHistoryItem, type SettingsResponse, type Warning,
} from '@tailgrain/shared';
import { isProxyEntry } from '../auth/client-ip.ts';
import type { EnvOverrides } from '../config.ts';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.ts';
import { writeFileAtomic } from '../lib/fs.ts';
import { errorLine } from './json.ts';
import { isAllowedRoot } from './roots.ts';

export const VERSION = 1;
const HISTORY_SIZE = 10;
const HISTORY_ID = /^\d{13}-[0-9a-f]{8}$/;

/** Converts a settings object of version n to n + 1. */
export const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {};

export interface StoreOptions {
  dataDir: string;
  logsDir: string;
  env?: EnvOverrides;
  pollMs?: number;
}

interface Parsed {
  settings: Settings;
  /** As written in the file, needed to keep env-locked values untouched. */
  raw: Record<string, unknown>;
  unknown: string[];
}

class UnsupportedVersion extends Error {}

const hashOf = (content: string) => createHash('sha256').update(content).digest('hex');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function unknownKeys(raw: unknown, parsed: unknown, prefix: string, out: string[]): void {
  if (Array.isArray(raw) && Array.isArray(parsed)) {
    raw.forEach((item, i) => unknownKeys(item, parsed[i], `${prefix}${i}.`, out));
  } else if (isObject(raw) && isObject(parsed)) {
    for (const [key, value] of Object.entries(raw)) {
      if (!Object.hasOwn(parsed, key)) out.push(prefix + key);
      else unknownKeys(value, parsed[key], `${prefix}${key}.`, out);
    }
  }
}

export class SettingsStore {
  readonly file: string;
  private readonly historyDir: string;
  private readonly logsDir: string;
  private readonly env: EnvOverrides;
  private readonly pollMs: number;
  private readonly listeners: (() => void)[] = [];

  private fileSettings: Settings | null = null; // null = defaults, computed
  private raw: Record<string, unknown> = {};
  private unknown: string[] = [];
  private invalid: string | null = null;
  private newerVersion = false;
  private revision = 'none';
  private stamp = '';
  private checkedAt = 0;
  private defaults: Settings | null = null;

  constructor(opts: StoreOptions) {
    this.file = path.join(opts.dataDir, 'settings.json');
    this.historyDir = path.join(opts.dataDir, 'history');
    this.logsDir = opts.logsDir;
    this.env = opts.env ?? { general: {}, limits: {}, locked: {} };
    this.pollMs = opts.pollMs ?? 2000;
    this.load();
  }

  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  /** Effective settings including env values. */
  get(): Settings {
    this.refresh();
    const base = this.fileSettings ?? this.computedDefaults();
    return {
      ...base,
      general: { ...base.general, ...this.env.general },
      limits: { ...base.limits, ...this.env.limits },
    };
  }

  response(): SettingsResponse {
    const settings = this.get();
    return { settings, revision: this.revision, locked: { ...this.env.locked }, readOnly: this.readOnly() };
  }

  warnings(): Warning[] {
    this.refresh();
    const out: Warning[] = [];
    if (this.invalid) out.push({ code: 'SETTINGS_INVALID', detail: this.invalid });
    if (this.unknown.length) out.push({ code: 'SETTINGS_UNKNOWN_KEYS', detail: this.unknown.join(', ') });
    return out;
  }

  readOnly(): boolean {
    if (this.newerVersion) return true;
    if (!existsSync(this.file)) return false;
    try {
      accessSync(this.file, constants.W_OK);
      return false;
    } catch {
      return true;
    }
  }

  /** @param origin Origin header of the browser which is saving. */
  save(input: unknown, revision: string, origin?: string): SettingsResponse {
    const settings = this.validate(input);
    this.refresh(true);
    if (this.readOnly()) throw new AppError(403, 'SETTINGS_READ_ONLY', 'The settings file is read-only');
    if (revision !== this.revision) {
      throw conflict('SETTINGS_CHANGED', 'The settings were changed in the meantime');
    }
    this.assertReachable(settings.general.public_url, origin);

    const out = structuredClone(settings) as unknown as Record<string, Record<string, unknown>>;
    for (const dotted of Object.keys(this.env.locked)) {
      const [section, key] = dotted.split('.') as [string, string];
      const previous = (this.raw[section] as Record<string, unknown> | undefined)?.[key];
      if (previous === undefined) delete out[section]![key];
      else out[section]![key] = previous;
    }
    const content = `${JSON.stringify(out, null, 2)}\n`;

    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      // Keep what is about to be overwritten.
      if (this.invalid) copyFileSync(this.file, `${this.file}.invalid`);
      writeFileAtomic(this.file, content);
    } catch {
      throw new AppError(409, 'DATA_NOT_WRITABLE', 'The data directory is not writable');
    }
    this.refresh(true);
    return this.response();
  }

  /** A public URL of another origin would reject every further POST, login included. */
  private assertReachable(publicUrl: string, origin: string | undefined): void {
    if (origin === undefined || !publicUrl || this.env.locked['general.public_url']) return;
    if (publicUrl === this.get().general.public_url) return;
    const target = new URL(publicUrl).origin;
    if (URL.canParse(origin) && new URL(origin).origin === target) return;
    throw conflict(
      'PUBLIC_URL_MISMATCH',
      `general.public_url (${target}) does not match the address you are using (${origin}); saving it would lock you out`,
    );
  }

  exportJson(): string {
    this.refresh();
    return `${JSON.stringify(this.fileSettings ?? this.computedDefaults(), null, 2)}\n`;
  }

  history(): SettingsHistoryItem[] {
    this.refresh();
    const items: SettingsHistoryItem[] = [];
    for (const id of this.historyIds()) {
      try {
        const { settings } = this.parse(readFileSync(this.historyFile(id), 'utf8'));
        items.push({
          id,
          savedAt: Number(id.slice(0, 13)),
          sources: settings.sources.length,
          formats: settings.formats.length,
        });
      } catch {
        // Unreadable states are not offered.
      }
    }
    return items;
  }

  restore(id: string, revision: string, origin?: string): SettingsResponse {
    if (!HISTORY_ID.test(id) || !existsSync(this.historyFile(id))) throw notFound('No such state');
    let settings: Settings;
    try {
      settings = this.parse(readFileSync(this.historyFile(id), 'utf8')).settings;
    } catch (error) {
      throw badRequest((error as Error).message);
    }
    return this.save(settings, revision, origin);
  }

  /** Schema plus the rules zod cannot express. Throws AppError. */
  validate(input: unknown): Settings {
    const settings = settingsSchema.parse(input);
    for (const source of settings.sources) this.assertRoot(source.root);
    const bad = settings.general.trusted_proxies.find((entry) => !isProxyEntry(entry));
    if (bad !== undefined) throw badRequest(`general.trusted_proxies: "${bad}" is not an IP or CIDR range`);
    return settings;
  }

  assertRoot(root: string): void {
    if (!isAllowedRoot(root, this.logsDir)) {
      throw badRequest(`Source root "${root}" is not inside ${this.logsDir}`);
    }
  }

  private parse(content: string): Parsed {
    let data: unknown;
    try {
      data = JSON.parse(content.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(`Line ${errorLine(content.replace(/^\uFEFF/, ''))}: ${(error as Error).message}`);
    }
    if (!isObject(data)) throw new Error('Line 1: the settings must be a JSON object');
    let raw = data;
    let version = raw.version ?? VERSION;
    while (typeof version === 'number' && version < VERSION && MIGRATIONS[version]) {
      raw = { ...MIGRATIONS[version]!(raw), version: ++version };
    }
    if (version !== VERSION) {
      const message = `Unsupported settings version ${JSON.stringify(version)}; this Tailgrain supports version ${VERSION}`;
      throw new UnsupportedVersion(message);
    }
    const result = settingsSchema.safeParse(raw);
    if (!result.success) {
      throw new Error(result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    }
    for (const source of result.data.sources) {
      if (!isAllowedRoot(source.root, this.logsDir)) {
        throw new Error(`sources: root "${source.root}" is not inside ${this.logsDir}`);
      }
    }
    const unknown: string[] = [];
    unknownKeys(raw, result.data, '', unknown);
    return { settings: result.data, raw, unknown };
  }

  private fileStamp(): string {
    try {
      const s = statSync(this.file);
      return `${s.mtimeMs}:${s.size}:${s.mode}`;
    } catch {
      return '';
    }
  }

  private refresh(force = false): void {
    const now = Date.now();
    if (!force && now - this.checkedAt < this.pollMs) return;
    this.checkedAt = now;
    if (!force && this.fileStamp() === this.stamp) {
      // Without a file the defaults follow the mounted directories.
      if (!this.stamp) this.defaults = null;
      return;
    }
    const before = this.revision;
    this.load();
    if (before !== this.revision) for (const listener of this.listeners) listener();
  }

  private load(): void {
    this.stamp = this.fileStamp();
    this.checkedAt = Date.now();
    this.defaults = null;
    this.invalid = null;
    this.newerVersion = false;
    let content: string;
    try {
      content = readFileSync(this.file, 'utf8');
    } catch (error) {
      this.revision = 'none';
      this.unknown = [];
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.fileSettings = null;
        this.raw = {};
      } else {
        this.invalid = `Cannot read ${this.file}: ${(error as Error).message}`;
        this.fileSettings ??= this.lastValid();
      }
      return;
    }
    this.revision = hashOf(content);
    try {
      const parsed = this.parse(content);
      this.fileSettings = parsed.settings;
      this.raw = parsed.raw;
      this.unknown = parsed.unknown;
      const version = (JSON.parse(content.replace(/^\uFEFF/, '')) as { version?: number }).version ?? VERSION;
      if (version < VERSION) this.tryWrite(`${this.file}.v${version}.bak`, content);
      this.remember(content);
    } catch (error) {
      this.invalid = (error as Error).message;
      this.newerVersion = error instanceof UnsupportedVersion;
      this.unknown = [];
      // At start there is nothing in memory yet: take the newest valid state.
      this.fileSettings ??= this.lastValid();
    }
  }

  private lastValid(): Settings | null {
    for (const id of this.historyIds()) {
      try {
        const parsed = this.parse(readFileSync(this.historyFile(id), 'utf8'));
        this.raw = parsed.raw;
        return parsed.settings;
      } catch {
        // Try the next older one.
      }
    }
    return null;
  }

  private historyFile(id: string): string {
    return path.join(this.historyDir, `${id}.json`);
  }

  /** Newest first. */
  private historyIds(): string[] {
    try {
      return readdirSync(this.historyDir)
        .map((name) => name.replace(/\.json$/, ''))
        .filter((id) => HISTORY_ID.test(id))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }

  private remember(content: string): void {
    const ids = this.historyIds();
    const short = hashOf(content).slice(0, 8);
    if (ids[0]?.endsWith(short)) return;
    // Strictly increasing, also for two saves within one millisecond.
    const time = Math.max(Date.now(), Number(ids[0]?.slice(0, 13) ?? 0) + 1);
    const id = `${time}-${short}`;
    if (!this.tryWrite(this.historyFile(id), content)) return;
    for (const old of [id, ...ids].slice(HISTORY_SIZE)) {
      try {
        unlinkSync(this.historyFile(old));
      } catch {
        // Pruning is best effort.
      }
    }
  }

  private tryWrite(file: string, content: string): boolean {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileAtomic(file, content);
      return true;
    } catch {
      return false;
    }
  }

  private computedDefaults(): Settings {
    if (this.defaults) return this.defaults;
    let sources: { name: string; root: string }[] = [];
    try {
      const entries = readdirSync(this.logsDir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.'));
      const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
      if (dirs.length === 0 || entries.some((e) => e.isFile())) {
        sources = [{ name: path.basename(this.logsDir).slice(0, 64) || 'logs', root: this.logsDir }];
      } else {
        const names = new Set<string>();
        for (const dir of dirs.slice(0, 256)) {
          let name = dir.slice(0, 64).trim() || 'logs';
          for (let n = 2; names.has(name); n++) name = `${dir.slice(0, 58).trim()}-${n}`;
          names.add(name);
          sources.push({ name, root: path.join(this.logsDir, dir) });
        }
      }
    } catch {
      // No logs directory: nothing to offer.
    }
    this.defaults = settingsSchema.parse({ sources });
    return this.defaults;
  }
}
