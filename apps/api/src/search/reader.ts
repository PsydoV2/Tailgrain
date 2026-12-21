import type { Problem } from '@tailgrain/shared';
import type { LogFile } from '../contracts.ts';
import { FileProblem, openLogFile } from '../files/index.ts';

export const MTIME = (file: LogFile): number => Math.floor(file.mtimeMs);

/** Random access for plain files, a forward-moving window for compressed ones. */
export class Reader {
  /** Set after a failed read; the file ends there as far as we know. */
  problem: Problem | null = null;
  bytes = 0;
  readonly file: LogFile;
  readonly sequential: boolean;
  private readonly maxBytes: number;
  private readonly signal: AbortSignal;
  private stream: AsyncIterator<Buffer> | null = null;
  private chunks: Buffer[] = [];
  private base = 0;
  private length = 0;
  private done = false;

  constructor(file: LogFile, maxBytes: number, signal: AbortSignal) {
    this.file = file;
    this.sequential = file.archived;
    this.maxBytes = maxBytes;
    this.signal = signal;
  }

  /** Shorter than requested only at the end of the file. */
  async read(start: number, end: number, scratch?: Buffer): Promise<Buffer> {
    return this.sequential ? this.readForward(start, end) : this.readPlain(start, end, scratch);
  }

  private async readPlain(start: number, end: number, scratch?: Buffer): Promise<Buffer> {
    const stop = Math.min(end, this.file.size);
    if (stop <= start) return Buffer.alloc(0);
    const target = scratch && scratch.length >= stop - start ? scratch : Buffer.allocUnsafe(stop - start);
    let length = 0;
    try {
      for await (const chunk of openLogFile(this.file, { start, end: stop, maxBytes: Infinity, signal: this.signal })) {
        chunk.copy(target, length);
        length += chunk.length;
      }
    } catch (error) {
      this.fail(error);
    }
    this.bytes += length;
    return target.subarray(0, length);
  }

  private async readForward(start: number, end: number): Promise<Buffer> {
    if (!this.stream || start < this.base) {
      await this.close();
      this.stream = openLogFile(this.file, { start, maxBytes: this.maxBytes, signal: this.signal })[Symbol.asyncIterator]();
      this.base = start;
      this.done = false;
    }
    const drop = (): void => {
      while (this.chunks.length && this.base + this.chunks[0]!.length <= start) {
        const gone = this.chunks.shift()!.length;
        this.base += gone;
        this.length -= gone;
      }
    };
    drop();
    while (!this.done && this.base + this.length < end) {
      try {
        const next = await this.stream.next();
        if (next.done) this.done = true;
        else {
          this.chunks.push(next.value);
          this.length += next.value.length;
          this.bytes += next.value.length;
          drop();
        }
      } catch (error) {
        this.done = true;
        this.fail(error);
      }
    }
    const target = Buffer.allocUnsafe(Math.max(0, Math.min(end, this.base + this.length) - start));
    let at = this.base - start;
    for (const chunk of this.chunks) {
      if (at >= target.length) break;
      chunk.copy(target, Math.max(at, 0), Math.max(-at, 0));
      at += chunk.length;
    }
    return target;
  }

  private fail(error: unknown): void {
    this.signal.throwIfAborted();
    this.problem = error instanceof FileProblem
      ? error.problem
      : { code: 'READ_ERROR', source: this.file.source, file: this.file.displayPath };
  }

  async close(): Promise<void> {
    const { stream } = this;
    this.stream = null;
    this.chunks = [];
    this.length = 0;
    await stream?.return?.(undefined);
  }
}
