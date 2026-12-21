// Login throttling per KONZEPT.md 10: lock per IP (IPv6 per /64), globally
// only delay. Wherever a delay is the only brake, attempts run one at a time,
// otherwise parallel requests would avoid it.

import { isIP } from 'node:net';

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;
const GLOBAL_FREE = 20;
const MAX_DELAY_MS = 5000;
const MAX_WAITING = 5;

export function throttleKey(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const [head = '', tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  // An embedded IPv4 tail occupies two groups.
  const rightSize = right.length + (right.at(-1)?.includes('.') ? 1 : 0);
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - rightSize).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

/** One attempt in flight, a short queue behind it. */
class Lane {
  private busy = false;
  private readonly waiting: (() => void)[] = [];

  /** false: the queue is full. */
  async enter(): Promise<boolean> {
    if (!this.busy) this.busy = true;
    else if (this.waiting.length >= MAX_WAITING) return false;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    return true;
  }

  leave(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.busy = false;
  }
}

interface Entry { failures: number; pending: number; lockedUntil: number; last: number; lane: Lane }

export interface Attempt {
  /** Wait this long before answering. */
  delayMs: number;
  fail(): void;
  succeed(): void;
  /** Always call when done. */
  release(): void;
}

export class Throttle {
  private readonly entries = new Map<string, Entry>();
  private global: number[] = [];
  private readonly globalLane = new Lane();
  private readonly now: () => number;
  private readonly max: number;

  constructor(now: () => number = Date.now, max = 10_000) {
    this.now = now;
    this.max = max;
  }

  /** @param lock false behind an unknown proxy, where all visitors share one IP. */
  async begin(ip: string, lock: boolean): Promise<Attempt | { retryAfter: number }> {
    const now = this.now();
    const key = throttleKey(ip);
    let entry = this.entries.get(key);
    if (entry && entry.pending === 0 && now - entry.last > LOCK_MS && entry.lockedUntil <= now) entry = undefined;
    entry ??= { failures: 0, pending: 0, lockedUntil: 0, last: now, lane: new Lane() };
    if (lock) {
      if (entry.lockedUntil > now) return { retryAfter: Math.ceil((entry.lockedUntil - now) / 1000) };
      // Parallel guesses count before their result is known.
      if (entry.failures + entry.pending >= MAX_FAILURES) return { retryAfter: 1 };
    }
    entry.pending++;
    entry.last = now;
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);

    const current = entry;
    const held: Lane[] = [];
    const release = () => {
      current.pending--;
      for (const lane of held.splice(0)) lane.leave();
    };
    const enter = async (lane: Lane) => {
      if (!(await lane.enter())) return false;
      held.push(lane);
      return true;
    };
    const full = () => {
      release();
      return { retryAfter: 1 };
    };
    if (!lock && !(await enter(current.lane))) return full();
    if (this.globalDelay() && !(await enter(this.globalLane))) return full();
    // Computed after the wait: it includes the failures of those ahead.
    const delayMs = Math.min(MAX_DELAY_MS, this.globalDelay() + (lock ? 0 : current.failures * 500));
    return {
      delayMs,
      fail: () => {
        current.failures++;
        current.last = this.now();
        if (lock && current.failures >= MAX_FAILURES) {
          current.lockedUntil = this.now() + LOCK_MS;
          current.failures = 0;
        }
        this.global.push(this.now());
        if (this.global.length > 1000) this.global.shift();
      },
      succeed: () => {
        current.failures = 0;
      },
      release,
    };
  }

  private globalDelay(): number {
    const now = this.now();
    this.global = this.global.filter((t) => now - t < LOCK_MS);
    return Math.max(0, this.global.length - GLOBAL_FREE) * 250;
  }
}
