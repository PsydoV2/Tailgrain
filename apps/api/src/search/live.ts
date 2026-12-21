// Follows plain files by polling. One tail per path; the read position moves
// with the content (fingerprint) when files are renamed or copied.
import { stat } from 'node:fs/promises';
import type { SearchFilter } from '@tailgrain/shared';
import type { LogFile, ParsedLine } from '../contracts.ts';
import { FileProblem, matchesFingerprint } from '../files/index.ts';
import { discoverSource } from './engine.ts';
import { toCandidate, toEntry } from './entry.ts';
import { SKIPPED, openContext, sameFile, trimLine, type Env, type FileContext } from './file.ts';
import { createMatcher, type Candidate, type Matcher } from './match.ts';
import { Reader } from './reader.ts';
import { TextView } from './text.ts';
import type { LiveBatch, LivePosition, RawEntry } from './types.ts';

const HOT_MS = 10 * 60_000;
const READ_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 500;
const MAX_HISTORY = 1000;
/** Formats detected on fewer lines are checked again when the file grows. */
const ENOUGH_LINES = 20;
/** Files which were last changed before the start are not news. */
const OLD_MS = 60_000;

interface Pending { offset: number; lines: string[]; bytes: number; truncated: boolean; parsed: ParsedLine | null; at: number }
interface Tail {
  file: LogFile;
  ctx: FileContext | null;
  sampled: number;
  /** Start of the next line to read. */
  position: number;
  /** Inside of an overlong line whose start was already used. */
  skipping: boolean;
  inode: bigint | null;
  changed: number;
  /** Held back, continuation lines may follow. */
  pending: Pending | null;
  lastTime: number | null;
}
interface Ready { entry: RawEntry; candidate: Candidate }

export interface LiveOutput {
  /** `positions`: where a restarted worker has to go on. */
  entries(batches: LiveBatch[], positions: LivePosition[]): void;
  /** source index + 1, -subscriber id, or 0. */
  announce(running: number): void;
}

/** Nothing is known about the content yet: may become a copy or a new file. */
const wasEmpty = (file: LogFile): boolean => file.fingerprint.startsWith('0:');
/** From this size on the fingerprint covers a full head. */
const FULL_HEAD = 1024;

const keyOf = (file: LogFile): string => `${file.source}\0${file.displayPath}`;
const positionOf = (tail: Tail): LivePosition => ({
  source: tail.file.source,
  path: tail.file.displayPath,
  fingerprint: tail.file.fingerprint,
  offset: tail.pending?.offset ?? tail.position,
});

export class LiveEngine {
  private readonly env: Env;
  private readonly output: LiveOutput;
  private readonly suspended: Set<string>;
  private readonly subscribers = new Map<number, { filter: SearchFilter; matcher: Matcher }>();
  private readonly tails = new Map<string, Tail>();
  private readonly known = new Set<string>();
  private history: LivePosition[];
  private readonly started = Date.now();
  private nextDiscovery = 0;

  constructor(env: Env, output: LiveOutput, suspended: string[] = [], positions: LivePosition[] = []) {
    this.env = env;
    this.output = output;
    this.suspended = new Set(suspended);
    this.history = positions;
  }

  subscribe(id: number, filter: SearchFilter): void {
    this.subscribers.set(id, { filter, matcher: createMatcher(filter, this.env.settings.presets) });
    if (this.sources().some((s) => !this.known.has(s.name))) this.nextDiscovery = 0;
  }

  unsubscribe(id: number): void {
    this.subscribers.delete(id);
  }

  private sources() {
    const wanted = [...this.subscribers.values()].map((s) => s.filter.sources);
    return this.env.settings.sources.filter((s) =>
      !this.suspended.has(s.name) && wanted.some((names) => !names.length || names.includes(s.name)));
  }

  async round(): Promise<void> {
    const now = Date.now();
    const sources = this.sources();
    if (now >= this.nextDiscovery) {
      this.nextDiscovery = now + this.env.tuning.liveDiscoverMs;
      for (const source of sources) await this.discover(source.name);
    }
    const names = new Set(sources.map((s) => s.name));
    const moved = new Set<string>();
    for (const tail of [...this.tails.values()]) {
      if (!names.has(tail.file.source) || now - tail.changed > HOT_MS) continue;
      if (!(await this.poll(tail))) moved.add(tail.file.source);
    }
    for (const name of moved) {
      await this.discover(name);
      for (const tail of [...this.tails.values()]) if (tail.file.source === name) await this.poll(tail);
    }
  }

  /** False if the path now holds something else. */
  private async poll(tail: Tail): Promise<boolean> {
    this.env.tick();
    const { file } = tail;
    const stats = await stat(file.absPath, { bigint: true }).catch(() => null);
    if (!stats) return false;
    const size = Number(stats.size);
    if ((tail.inode !== null && stats.ino !== tail.inode) || size < tail.position) return false;
    if (size > tail.position) {
      if (wasEmpty(file) || !(await matchesFingerprint(file, file.fingerprint))) return false;
      if (size !== file.size) tail.changed = Date.now();
      tail.file = { ...file, size, mtimeMs: Number(stats.mtimeMs) };
      await this.read(tail);
    }
    tail.inode = stats.ino;
    if (tail.pending && Date.now() - tail.pending.at >= this.env.tuning.liveHoldMs) {
      const ready: Ready[] = [];
      this.complete(tail, ready);
      this.deliver(tail, ready);
    }
    return true;
  }

  private async discover(name: string): Promise<void> {
    const first = !this.known.has(name);
    const files = (await discoverSource(this.env, name, false)).files.filter((f) => !f.archived);
    this.known.add(name);
    const old = [...this.tails.values()].filter((t) => t.file.source === name);
    const kept = new Set<Tail>();
    const fresh: LogFile[] = [];
    for (const file of files) {
      const tail = this.tails.get(keyOf(file));
      if (tail && file.size >= tail.position && !(wasEmpty(tail.file) && file.size > 0) && (await sameFile(file, tail.file.fingerprint))) {
        const inode = await stat(file.absPath, { bigint: true }).then((s) => s.ino, () => null);
        if (tail.inode === null || inode === tail.inode) {
          kept.add(tail);
          if (file.size > tail.position) tail.changed = Date.now();
          tail.file = file;
          continue;
        }
      }
      fresh.push(file);
    }
    const positions: (LivePosition & { followed: boolean })[] = [
      ...old.map((tail) => ({ ...positionOf(tail), followed: kept.has(tail) })),
      ...this.history.filter((h) => h.source === name).map((h) => ({ ...h, followed: false })),
    ];
    for (const tail of old) {
      if (kept.has(tail)) continue;
      this.tails.delete(keyOf(tail.file));
      this.history.push(positionOf(tail));
    }
    if (this.history.length > MAX_HISTORY) this.history = this.history.slice(-MAX_HISTORY);

    const created: LivePosition[] = [];
    for (const file of fresh) {
      let origin: (typeof positions)[number] | null = null;
      for (const candidate of positions) {
        if (candidate.fingerprint.startsWith('0:')) continue;
        // Shorter than what was read: a copy which is still being written, or
        // (same path, or too short to tell) a file which started again.
        if (candidate.offset > file.size && (candidate.path === file.displayPath || file.size < FULL_HEAD)) continue;
        if (origin && candidate.offset <= origin.offset) continue;
        if (await sameFile(file, candidate.fingerprint)) origin = candidate;
      }
      let position = 0;
      // A plain copy of a file which is still followed has nothing new.
      if (origin) position = origin.followed ? Math.max(file.size, origin.offset) : origin.offset;
      else if (first || file.mtimeMs < this.started - OLD_MS) position = file.size;
      this.tails.set(keyOf(file), {
        file, ctx: null, sampled: 0, position, skipping: false, inode: null,
        changed: position === file.size ? file.mtimeMs : Date.now(), pending: null, lastTime: null,
      });
      created.push({ source: name, path: file.displayPath, fingerprint: file.fingerprint, offset: position });
    }
    if (created.length) this.output.entries([], created);
  }

  private async read(tail: Tail): Promise<void> {
    const { env } = this;
    const { max_line_bytes: maxLine, max_entry_bytes: maxEntry } = env.settings.limits;
    const ready: Ready[] = [];
    this.output.announce(env.settings.sources.findIndex((s) => s.name === tail.file.source) + 1);
    try {
      if (!tail.ctx || tail.sampled < ENOUGH_LINES) {
        tail.ctx = await openContext(tail.file, env);
        tail.sampled = tail.ctx.sample.length;
        tail.ctx.sample = [];
      }
      const { ctx } = tail;
      const reader = new Reader(tail.file, Infinity, env.signal);
      const buffer = await reader.read(tail.position, tail.position + Math.max(READ_BYTES, maxLine * 2));
      if (reader.problem) return;
      const view = new TextView(buffer, tail.position, ctx.encoding);
      const now = Date.now();
      let at = 0;
      while (at < view.text.length) {
        env.tick();
        let end = view.text.indexOf('\n', at);
        const complete = end >= 0;
        if (!complete) end = view.text.length;
        // A half line is read again, unless it is too long to be kept anyway.
        if (!complete && (end - at) * view.unit <= maxLine) break;
        const text = trimLine(view.slice(at, end, maxLine));
        const offset = view.offset(at);
        const cut = (end - at) * view.unit > maxLine;
        const rest = tail.skipping;
        tail.skipping = !complete;
        at = complete ? end + 1 : end;
        tail.position = view.offset(at);
        if (rest) continue;
        const parsed = ctx.parse(text);
        const { pending } = tail;
        if (parsed === null && pending) {
          pending.at = now;
          if (pending.bytes + text.length > maxEntry) pending.truncated = true;
          else {
            pending.lines.push(text);
            pending.bytes += text.length + 1;
            pending.truncated ||= cut;
          }
          continue;
        }
        this.complete(tail, ready);
        if (parsed === SKIPPED) continue;
        tail.pending = { offset, lines: [text], bytes: text.length, truncated: cut, parsed, at: now };
        if (!ctx.parser.multiline) this.complete(tail, ready);
      }
    } catch (error) {
      if (!(error instanceof FileProblem)) throw error;
    } finally {
      this.output.announce(0);
    }
    this.deliver(tail, ready);
  }

  private complete(tail: Tail, ready: Ready[]): void {
    const { pending, ctx, file } = tail;
    if (!pending || !ctx) return;
    tail.pending = null;
    const own = pending.parsed?.time ?? null;
    if (own !== null) tail.lastTime = own;
    const time = own ?? tail.lastTime ?? Math.floor(file.mtimeMs);
    const candidate = toCandidate(file, ctx.format, pending.parsed, pending.lines);
    const entry = toEntry(file, pending.offset, { time, estimated: own === null }, candidate, pending.truncated);
    ready.push({ entry, candidate });
  }

  private deliver(tail: Tail, ready: Ready[]): void {
    const batches: LiveBatch[] = [];
    const { source, labels } = tail.file;
    for (const [id, { filter, matcher }] of this.subscribers) {
      if (!ready.length || (filter.sources.length && !filter.sources.includes(source))) continue;
      const labelled = Object.entries(filter.labels).every(([name, values]) =>
        !values.length || (Object.hasOwn(labels, name) && values.includes(labels[name]!)));
      if (!labelled) continue;
      this.output.announce(-id);
      const entries: RawEntry[] = [];
      for (const { entry, candidate } of ready) {
        this.env.tick();
        if (matcher.test(candidate)) entries.push(entry);
      }
      this.output.announce(0);
      const skipped = Math.max(0, entries.length - MAX_ENTRIES);
      if (entries.length) batches.push({ id, entries: entries.slice(skipped), skipped });
    }
    this.output.entries(batches, [positionOf(tail)]);
  }
}
