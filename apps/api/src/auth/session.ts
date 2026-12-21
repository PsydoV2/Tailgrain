// Bounded in-memory session store: a restart logs everybody out.

import { randomBytes } from 'node:crypto';
import cookie from '@fastify/cookie';
import session from '@fastify/session';
import type { FastifyInstance, Session } from 'fastify';

export const SESSION_TTL_MS = 7 * 24 * 60 * 60_000;
const MAX_SESSIONS = 1000;
export const COOKIE_NAME = 'tailgrain.sid';

declare module 'fastify' {
  interface Session {
    username?: string;
    /** Digest of the credentials the sign-in was verified against. */
    credentials?: string;
  }
}

type Done = (error?: NodeJS.ErrnoException | null) => void;
type Stored = Session & { __fastifySessionMetadata?: { generation?: string } };
interface Item { session: Stored; expires: number }

export class SessionStore {
  private readonly items = new Map<string, Item>();
  private readonly listeners = new Set<(id: string) => void>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  get size(): number {
    return this.items.size;
  }

  /** Called whenever a session ends, so that its streams can be closed. */
  onEnd(listener: (id: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  expiresAt(id: string): number | null {
    const item = this.items.get(id);
    if (item && item.expires <= this.now()) {
      this.remove(id);
      return null;
    }
    return item?.expires ?? null;
  }

  credentialsOf(id: string): string | undefined {
    return this.items.get(id)?.session.credentials;
  }

  set(id: string, value: Stored, done: Done): void {
    this.items.set(id, { session: value, expires: this.items.get(id)?.expires ?? this.now() + SESSION_TTL_MS });
    if (this.items.size > MAX_SESSIONS) this.remove(this.items.keys().next().value!);
    done();
  }

  get(id: string, done: (error: Error | null, value?: Stored | null) => void): void {
    done(null, this.expiresAt(id) === null ? null : this.items.get(id)!.session);
  }

  compareAndSet(id: string, generation: string, value: Stored, done: Done): void {
    const item = this.items.get(id);
    if (this.expiresAt(id) === null || (item!.session.__fastifySessionMetadata?.generation ?? id) !== generation) {
      done(Object.assign(new Error('The session does not exist or has changed'), { code: 'ENOENT' }));
      return;
    }
    item!.session = value;
    done();
  }

  destroy(id: string, done: Done): void {
    this.remove(id);
    done();
  }

  destroyAll(except?: string): void {
    for (const id of [...this.items.keys()]) if (id !== except) this.remove(id);
  }

  private remove(id: string): void {
    if (this.items.delete(id)) for (const listener of this.listeners) listener(id);
  }
}

export async function registerSessions(app: FastifyInstance, store: SessionStore, basePath: string): Promise<void> {
  await app.register(cookie);
  await app.register(session, {
    secret: randomBytes(32).toString('hex'),
    cookieName: COOKIE_NAME,
    store: store as never,
    cookie: { httpOnly: true, sameSite: 'lax', secure: 'auto', path: basePath, maxAge: SESSION_TTL_MS },
    saveUninitialized: false,
    rolling: false,
  });
}
