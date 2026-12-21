// Single account: auth.json, or the password hash file, plus the setup code
// which protects the first start and every reset.

import path from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { AppError } from '../lib/errors.ts';
import { writeFileAtomic } from '../lib/fs.ts';
import { Passwords } from './passwords.ts';
import { SessionStore } from './session.ts';
import { generateSetupCode, sameCode } from './setup-code.ts';
import { Throttle } from './throttle.ts';

export const RESET_FILE = 'reset-request';
const MARKER_FILE = 'setup-done';
const AUTH_FILE = 'auth.json';
/** A younger file may change again without a new timestamp: do not cache it. */
const SETTLED_MS = 2000;

const digestOf = (hash: string) => createHash('sha256').update(hash).digest('hex');

export interface AuthOptions {
  dataDir: string;
  enabled: boolean;
  passwordHashFile?: string | null;
  username?: string;
  print?: (text: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface Credentials { username: string; hash: string }

export function setupCodeBlock(code: string): string {
  const line = '='.repeat(60);
  return `\n${line}\n  Tailgrain setup code:  ${code}\n  Open Tailgrain in your browser and enter this code.\n${line}\n`;
}

export class Auth {
  readonly enabled: boolean;
  readonly managed: boolean;
  readonly sessions: SessionStore;
  readonly throttle: Throttle;
  readonly passwords = new Passwords();
  readonly sleep: (ms: number) => Promise<void>;
  /** Last private, unlisted address which sent X-Forwarded-For. */
  unknownProxy: string | null = null;

  private readonly opts: AuthOptions;
  private readonly print: (text: string) => void;
  private code: string | null = null;
  private failures = 0;
  private cache: { stamp: string; value: Credentials | null } | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(opts: AuthOptions) {
    this.opts = opts;
    this.enabled = opts.enabled;
    this.managed = Boolean(opts.passwordHashFile);
    this.sessions = new SessionStore(opts.now);
    this.throttle = new Throttle(opts.now);
    this.print = opts.print ?? ((text) => console.log(text));
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private file(name: string): string {
    return path.join(this.opts.dataDir, name);
  }

  /** Handles a pending reset, prints the setup code if needed, watches for resets. */
  start(pollMs = 1000): void {
    if (!this.enabled || this.managed) return;
    this.checkReset();
    if (this.setupRequired()) {
      if (existsSync(this.file(MARKER_FILE))) {
        this.print('The account file is missing or damaged. Access stays locked until the setup code is used.');
      }
      this.ensureCode();
    }
    this.timer = setInterval(() => this.checkReset(), pollMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  credentials(): Credentials | null {
    let stamp: string;
    let settled: boolean;
    try {
      const s = statSync(this.opts.passwordHashFile ?? this.file(AUTH_FILE), { bigint: true });
      stamp = `${s.mtimeNs}:${s.ctimeNs}:${s.size}:${s.ino}`;
      settled = Date.now() - Number(s.mtimeMs) > SETTLED_MS;
    } catch {
      this.cache = null;
      return null;
    }
    if (this.cache?.stamp === stamp) return this.cache.value;
    const value = this.readCredentials();
    this.cache = settled && value ? { stamp, value } : null;
    return value;
  }

  /** Whether a sign-in with this digest still matches the account. */
  current(digest: string | undefined): boolean {
    const credentials = this.credentials();
    return credentials !== null && digest === digestOf(credentials.hash);
  }

  private readCredentials(): Credentials | null {
    try {
      if (this.opts.passwordHashFile) {
        const hash = readFileSync(this.opts.passwordHashFile, 'utf8').trim();
        return hash ? { username: this.opts.username ?? 'admin', hash } : null;
      }
      const data = JSON.parse(readFileSync(this.file(AUTH_FILE), 'utf8')) as Partial<Credentials>;
      if (typeof data.username !== 'string' || typeof data.hash !== 'string' || !data.hash.startsWith('$argon2')) {
        return null;
      }
      return { username: data.username, hash: data.hash };
    } catch {
      return null;
    }
  }

  setupRequired(): boolean {
    return this.enabled && !this.managed && this.credentials() === null;
  }

  private newCode(code = generateSetupCode(), announce = true): void {
    this.code = code;
    this.failures = 0;
    if (announce) this.print(setupCodeBlock(code));
  }

  ensureCode(): void {
    if (this.code === null) this.newCode();
  }

  /** Throws unless the code is right; five wrong ones replace it. */
  checkCode(input: string): void {
    this.checkReset();
    if (!this.setupRequired()) throw new AppError(409, 'SETUP_CLOSED', 'Setup is already done');
    this.ensureCode();
    if (sameCode(input, this.code!)) return;
    if (++this.failures >= 5) this.newCode();
    throw new AppError(403, 'INVALID_SETUP_CODE', 'The setup code is not correct');
  }

  /** Returns the digest for the session. */
  async finishSetup(code: string, username: string, password: string): Promise<string> {
    this.checkCode(code);
    const hash = await this.passwords.hash(password);
    // A parallel request may have finished in the meantime.
    this.checkCode(code);
    this.writeCredentials({ username, hash });
    this.code = null;
    this.sessions.destroyAll();
    return digestOf(hash);
  }

  /** Digest of exactly the credentials the password was verified against, else null. */
  async login(username: string, password: string): Promise<string | null> {
    const credentials = this.credentials();
    const ok = await this.passwords.verify(credentials?.hash ?? null, password);
    return ok && credentials?.username === username ? digestOf(credentials.hash) : null;
  }

  /** @param verified digest of the credentials the current password was checked against. */
  async changePassword(next: string, verified: string): Promise<string> {
    const hash = await this.passwords.hash(next);
    // A reset or another change may have happened in the meantime.
    const credentials = this.credentials();
    if (!credentials || digestOf(credentials.hash) !== verified) {
      throw new AppError(409, 'PASSWORD_CHANGED', 'The account was changed in the meantime');
    }
    this.writeCredentials({ username: credentials.username, hash });
    return digestOf(hash);
  }

  private writeCredentials(credentials: Credentials): void {
    try {
      mkdirSync(this.opts.dataDir, { recursive: true });
      writeFileAtomic(this.file(AUTH_FILE), `${JSON.stringify(credentials)}\n`, 0o600);
      writeFileAtomic(this.file(MARKER_FILE), '');
      this.cache = null;
    } catch {
      throw new AppError(409, 'DATA_NOT_WRITABLE', 'The data directory is not writable');
    }
  }

  /** `tailgrain reset-password` drops the new code into the data directory. */
  checkReset(): void {
    if (!this.enabled || this.managed) return;
    let code: string;
    try {
      code = readFileSync(this.file(RESET_FILE), 'utf8').trim();
    } catch {
      return;
    }
    try {
      for (const name of [AUTH_FILE, RESET_FILE]) if (existsSync(this.file(name))) unlinkSync(this.file(name));
    } catch {
      return;
    }
    this.sessions.destroyAll();
    // The command already printed the code.
    this.newCode(code || undefined, !code);
  }
}
