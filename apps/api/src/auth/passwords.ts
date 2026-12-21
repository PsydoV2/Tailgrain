import argon2 from 'argon2';
import { AppError } from '../lib/errors.ts';

const OPTIONS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
const PARALLEL = 2;
const MAX_QUEUE = 16;

/** Each operation takes 19 MiB, so many logins must not run at once. */
export class Passwords {
  private running = 0;
  private readonly queue: (() => void)[] = [];
  private dummy: Promise<string> | null = null;

  hash(password: string): Promise<string> {
    return this.limited(() => argon2.hash(password, OPTIONS));
  }

  /** Without a hash a dummy is verified, so the timing stays the same. */
  async verify(hash: string | null, password: string): Promise<boolean> {
    const target = hash ?? (await (this.dummy ??= this.hash('dummy password')));
    const ok = await this.limited(() => argon2.verify(target, password).catch(() => false));
    return ok && hash !== null;
  }

  private async limited<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= PARALLEL) {
      if (this.queue.length >= MAX_QUEUE) {
        throw new AppError(429, 'RATE_LIMITED', 'Too many requests, try again shortly');
      }
      await new Promise<void>((resolve) => this.queue.push(resolve));
    } else {
      this.running++;
    }
    try {
      return await work();
    } finally {
      // The slot passes directly to the next waiter.
      const next = this.queue.shift();
      if (next) next();
      else this.running--;
    }
  }
}
