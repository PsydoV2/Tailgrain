import { Worker, type ResourceLimits } from 'node:worker_threads';
import type { SearchProgress } from '@tailgrain/shared';
import { AppError } from '../lib/errors.ts';
import {
  ABORT, BEAT, CONTROL_SLOTS, RUNNING, type FormatHint, type JobMessage, type Tuning, type WorkerReply,
} from './types.ts';

const CHECK_MS = 100;
const START_MS = 15_000;
const ABORT_MS = 200;
const QUEUE_MS = 5000;
const WARM_MS = 30_000;

export const tooSlow = (): AppError => new AppError(422, 'PATTERN_TOO_SLOW', 'This pattern is too expensive');
export const aborted = (): AppError => new AppError(499, 'ABORTED', 'The request was aborted');

/** What was running when the worker got stuck. */
export class Stuck extends Error {
  readonly running: number;
  constructor(running: number) {
    super('Worker is stuck');
    this.running = running;
  }
}

/** A worker thread whose life signs are watched while `watch(true)`. */
export class WatchedWorker<Reply extends { type: string }> {
  readonly control = new Int32Array(new SharedArrayBuffer(CONTROL_SLOTS * 4));
  dead = false;
  onMessage: (message: Reply) => void = () => {};
  /** Called once: Stuck after a hang, otherwise the reason of the crash. */
  onDeath: (error: Error) => void = () => {};
  private readonly worker: Worker;
  private ready = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    name: 'worker' | 'live-worker', options: { logsRoot: string; tuning: Tuning; resourceLimits: ResourceLimits },
  ) {
    const file = import.meta.url.endsWith('.ts') ? `./${name}.ts` : `./${name}.js`;
    const { logsRoot, tuning, resourceLimits } = options;
    this.worker = new Worker(new URL(file, import.meta.url), {
      workerData: { control: this.control.buffer, logsRoot, tuning }, resourceLimits,
    });
    this.silence = tuning.silenceMs;
    this.worker.on('message', (message: Reply) => {
      if (this.dead) return;
      if (message.type === 'ready') this.ready = true;
      else this.onMessage(message);
    });
    this.worker.on('error', (error) => this.die(error as Error));
    this.worker.on('exit', () => this.die(new Error('Worker exited')));
    this.worker.unref();
  }
  private readonly silence: number;

  post(message: unknown): void {
    this.worker.postMessage(message);
  }

  watch(on: boolean): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!on || this.dead) {
      this.worker.unref();
      return;
    }
    this.worker.ref();
    let beat = -1;
    let silent = 0;
    let starting = 0;
    // Counting checks instead of time: a paused process must not kill workers.
    this.timer = setInterval(() => {
      if (!this.ready) {
        starting += CHECK_MS;
        if (starting >= START_MS) this.kill(new Error('Worker did not start'));
        return;
      }
      const now = Atomics.load(this.control, BEAT);
      silent = now === beat ? silent + CHECK_MS : 0;
      beat = now;
      if (silent >= this.silence) this.kill(new Stuck(Atomics.load(this.control, RUNNING)));
    }, CHECK_MS);
  }

  kill(error: Error): void {
    void this.worker.terminate();
    this.die(error);
  }

  async stop(): Promise<void> {
    this.dead = true;
    this.watch(false);
    await this.worker.terminate();
  }

  private die(error: Error): void {
    if (this.dead) return;
    this.dead = true;
    this.watch(false);
    this.onDeath(error);
  }
}

export interface RunOptions {
  signal?: AbortSignal;
  onProgress?: ((p: SearchProgress) => void) | undefined;
}
interface PoolOptions {
  size: () => number;
  logsRoot: string;
  tuning: Tuning;
  /** Limits of one entry decide how much memory a worker needs. */
  resourceLimits: () => ResourceLimits;
  onHints: (hints: FormatHint[]) => void;
}

/** Workers which run one job at a time and stay warm for a while. */
export class Pool {
  private readonly options: PoolOptions;
  private readonly idle: { worker: WatchedWorker<WorkerReply>; timer: NodeJS.Timeout }[] = [];
  private readonly busy = new Set<WatchedWorker<WorkerReply>>();
  private readonly waiting: (() => void)[] = [];
  private running = 0;
  private nextId = 1;
  private closed = false;

  constructor(options: PoolOptions) {
    this.options = options;
  }

  async run<T>(message: Omit<JobMessage, 'id'>, { signal, onProgress }: RunOptions = {}): Promise<T> {
    if (signal?.aborted) throw aborted();
    await this.acquire(signal);
    try {
      if (this.closed) throw aborted();
      return await this.execute<T>(message, signal, onProgress);
    } finally {
      this.running--;
      this.wake();
    }
  }

  private wake(): void {
    while (this.waiting.length && this.running < this.options.size()) {
      this.running++;
      this.waiting.shift()!();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (this.running < this.options.size() && !this.waiting.length) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const finish = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const start = (): void => {
        finish();
        resolve();
      };
      const giveUp = (error: Error): void => {
        finish();
        this.waiting.splice(this.waiting.indexOf(start), 1);
        reject(error);
      };
      const onAbort = (): void => giveUp(aborted());
      const timer = setTimeout(
        () => giveUp(new AppError(429, 'TOO_MANY_SEARCHES', 'Too many searches at the same time')), QUEUE_MS);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(start);
    });
  }

  private take(): WatchedWorker<WorkerReply> {
    for (let item = this.idle.pop(); item; item = this.idle.pop()) {
      clearTimeout(item.timer);
      if (!item.worker.dead) return item.worker;
    }
    const { logsRoot, tuning, resourceLimits } = this.options;
    return new WatchedWorker('worker', { logsRoot, tuning, resourceLimits: resourceLimits() });
  }

  private release(worker: WatchedWorker<WorkerReply>): void {
    worker.watch(false);
    worker.onMessage = () => {};
    worker.onDeath = () => {};
    if (worker.dead) return;
    if (this.closed) return void worker.stop();
    const item = {
      worker,
      timer: setTimeout(() => {
        this.idle.splice(this.idle.indexOf(item), 1);
        void worker.stop();
      }, WARM_MS),
    };
    item.timer.unref();
    this.idle.push(item);
  }

  private execute<T>(
    message: Omit<JobMessage, 'id'>, signal: AbortSignal | undefined, onProgress: RunOptions['onProgress'],
  ): Promise<T> {
    const worker = this.take();
    const id = this.nextId++;
    this.busy.add(worker);
    return new Promise<T>((resolve, reject) => {
      let abortTimer: NodeJS.Timeout | null = null;
      const finish = (): void => {
        if (abortTimer) clearTimeout(abortTimer);
        signal?.removeEventListener('abort', onAbort);
        this.busy.delete(worker);
        this.release(worker);
      };
      const onAbort = (): void => {
        Atomics.store(worker.control, ABORT, 1);
        abortTimer = setTimeout(() => worker.kill(aborted()), ABORT_MS);
      };
      worker.onDeath = (error) => {
        finish();
        reject(signal?.aborted ? aborted() : error);
      };
      worker.onMessage = (reply) => {
        if (reply.type === 'ready' || reply.id !== id) return;
        if (reply.type === 'progress') {
          if (!signal?.aborted) onProgress?.(reply.progress);
          return;
        }
        finish();
        if (signal?.aborted) reject(aborted());
        else if (reply.type === 'result') {
          this.options.onHints(reply.hints);
          resolve(reply.result as T);
        } else reject(reply.status === 500 ? new Error(reply.message) : new AppError(reply.status, reply.code, reply.message));
      };
      Atomics.store(worker.control, ABORT, 0);
      worker.watch(true);
      worker.post({ ...message, id } satisfies JobMessage);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const idle = this.idle.splice(0);
    for (const item of idle) clearTimeout(item.timer);
    for (const worker of [...this.busy]) worker.kill(aborted());
    await Promise.all(idle.map((item) => item.worker.stop()));
  }
}
