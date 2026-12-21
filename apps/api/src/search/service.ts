// Main-thread side of searching: validation, signing, worker management.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type {
  Entry, EntryRequest, EntryResponse, MetaResponse, PreviewRequest, PreviewResponse, Problem,
  RelatedRequest, SearchFilter, SearchRequest, SearchResponse, Settings, SourceInfo, SourcesResponse,
} from '@tailgrain/shared';
import { PAGE_SIZE, searchFilterSchema } from '@tailgrain/shared';
import type { CallOptions, LiveListener, SearchApi, SearchServiceDeps } from '../contracts.ts';
import { listDirectories } from '../files/index.ts';
import { BUILTIN_FORMATS } from '../formats/index.ts';
import { AppError, notFound } from '../lib/errors.ts';
import type { RawMeta } from './info.ts';
import { queryRegex } from './match.ts';
import { Pool, Stuck, WatchedWorker, tooSlow } from './pool.ts';
import { Signer } from './signing.ts';
import {
  DEFAULT_TUNING, type FormatHint, type Job, type LiveCommand, type LivePosition, type LiveReply, type RawCursor,
  type RawEntry, type RawEntryResponse, type RawRef, type RawSearchResponse, type SearchJob, type Tuning,
} from './types.ts';

const CACHE_MS = 5000;
const MAX_HINTS = 5000;
const MAX_POSITIONS = 5000;
const RESTART_MS = 1000;
const MB = 1024 * 1024;

interface Subscriber { filter: SearchFilter; listener: LiveListener }

/** Remembers a result for a moment; concurrent callers share one run. */
class Shared<T> {
  private value: Promise<T> | null = null;
  private expires = 0;
  private readonly load: () => Promise<T>;

  constructor(load: () => Promise<T>) {
    this.load = load;
  }

  get(): Promise<T> {
    if (this.value && Date.now() < this.expires) return this.value;
    const value = this.load();
    this.value = value;
    this.expires = Infinity;
    value.then(
      () => { if (this.value === value) this.expires = Date.now() + CACHE_MS; },
      () => { if (this.value === value) this.clear(); },
    );
    return value;
  }

  clear(): void {
    this.value = null;
  }
}

export class SearchService implements SearchApi {
  private readonly deps: SearchServiceDeps;
  private readonly tuning: Tuning;
  private readonly signer = new Signer();
  private readonly searches: Pool;
  private readonly overviews: Pool;
  private readonly hints = new Map<string, string>();
  private readonly metaCache = new Shared(() => this.loadMeta());
  private readonly sourcesCache = new Shared(() => this.loadSources());

  private live: WatchedWorker<LiveReply> | null = null;
  private restart: NodeJS.Timeout | null = null;
  private readonly subscribers = new Map<number, Subscriber>();
  /** Sources whose format blocked the live worker. */
  private readonly suspended = new Set<string>();
  private readonly positions = new Map<string, LivePosition>();
  private nextSubscriber = 1;
  private closed = false;

  constructor(deps: SearchServiceDeps, tuning: Partial<Tuning> = {}) {
    this.deps = deps;
    this.tuning = { ...DEFAULT_TUNING, ...tuning };
    const options = {
      logsRoot: deps.logsRoot,
      tuning: this.tuning,
      resourceLimits: () => this.resourceLimits(),
      onHints: (hints: FormatHint[]) => this.addHints(hints),
    };
    this.searches = new Pool({ ...options, size: () => deps.getSettings().limits.concurrent_searches });
    this.overviews = new Pool({ ...options, size: () => 2 });
  }

  private resourceLimits() {
    const { max_entry_bytes: entry, max_line_bytes: line } = this.deps.getSettings().limits;
    return { maxOldGenerationSizeMb: 96 + Math.ceil((4 * (entry + line)) / MB), maxYoungGenerationSizeMb: 16 };
  }

  private addHints(hints: FormatHint[]): void {
    for (const [file, format] of hints) this.hints.set(file, format);
    for (const key of this.hints.keys()) {
      if (this.hints.size <= MAX_HINTS) break;
      this.hints.delete(key);
    }
  }

  private async run<T>(pool: Pool, job: Job, opts: Partial<CallOptions> = {}): Promise<T> {
    try {
      return await pool.run<T>({ job, settings: this.deps.getSettings(), hints: [...this.hints] }, opts);
    } catch (error) {
      throw error instanceof Stuck ? tooSlow() : error;
    }
  }

  // ---- tokens
  private signEntry<T extends RawEntry>(entry: T): Omit<T, 'ref'> & { ref: string } {
    return { ...entry, ref: this.signer.sign('ref', entry.ref) };
  }

  private async runSearch(job: Omit<SearchJob, 'cursor'>, token: string | null, opts: CallOptions): Promise<SearchResponse> {
    // Not part of the hash: the time range, which the cursor itself fixes.
    const hash = createHash('sha256')
      .update(JSON.stringify([job.filter, job.archives, job.order, job.related])).digest('base64url').slice(0, 22);
    let cursor: RawCursor | null = null;
    if (token !== null) {
      const content = this.signer.verify<{ h: string; c: RawCursor }>('cursor', token);
      if (content?.h !== hash) throw new AppError(400, 'INVALID_CURSOR', 'This page is no longer valid');
      cursor = content.c;
    }
    const result = await this.run<RawSearchResponse>(this.searches, { type: 'search', job: { ...job, cursor } }, opts);
    return {
      ...result,
      entries: result.entries.map((entry): Entry => this.signEntry(entry)),
      cursor: result.cursor && this.signer.sign('cursor', { h: hash, c: result.cursor }),
    };
  }

  // ---- API
  async search(req: SearchRequest, opts: CallOptions): Promise<SearchResponse> {
    const { from, to, archives, order, cursor, limit, ...rest } = req;
    const filter = searchFilterSchema.parse(rest);
    validateRegex(filter);
    return this.runSearch({ filter, from, to, archives, order, limit, related: null }, cursor, opts);
  }

  async related(req: RelatedRequest, opts: CallOptions): Promise<SearchResponse> {
    const { field, value, scope, archives, cursor } = req;
    return this.runSearch({
      filter: searchFilterSchema.parse({}), from: null, to: null, archives, order: 'asc', limit: PAGE_SIZE,
      related: { field, value, scope },
    }, cursor, opts);
  }

  async entry(req: EntryRequest, opts: CallOptions): Promise<EntryResponse> {
    const ref = this.signer.verify<RawRef>('ref', req.ref);
    if (!ref) throw notFound('Unknown entry');
    const result = await this.run<RawEntryResponse>(this.overviews, { type: 'entry', ref, context: req.context }, opts);
    return {
      entry: this.signEntry(result.entry),
      before: result.before.map((e) => this.signEntry(e)),
      after: result.after.map((e) => this.signEntry(e)),
    };
  }

  async meta(): Promise<MetaResponse> {
    const raw = await this.metaCache.get();
    const settings = this.deps.getSettings();
    return {
      ...raw,
      sources: settings.sources.map((s) => s.name),
      linkFields: settings.link_fields,
      presets: settings.presets,
      views: settings.views,
      timezone: settings.general.timezone,
      formats: [...new Set([...BUILTIN_FORMATS, ...settings.formats.map((f) => f.name)])],
    };
  }

  async sources(): Promise<SourcesResponse> {
    const { sources, directories } = await this.sourcesCache.get();
    return {
      directories,
      sources: sources.map((source) => {
        const known = source.problems.some((p) => p.code === 'FORMAT_TOO_SLOW');
        if (!this.suspended.has(source.name) || known) return source;
        return { ...source, problems: [slowFormat(source.name), ...source.problems] };
      }),
    };
  }

  async preview(req: PreviewRequest): Promise<PreviewResponse> {
    return this.run<PreviewResponse>(this.overviews, { type: 'preview', req });
  }

  /** A format which blocks costs only its own source, not the whole overview. */
  private async overview<T>(type: 'meta' | 'sources'): Promise<T> {
    const settings: Settings = this.deps.getSettings();
    const skip = new Set(this.suspended);
    for (;;) {
      try {
        return await this.overviews.run<T>({ job: { type, skip: [...skip] }, settings, hints: [...this.hints] });
      } catch (error) {
        if (!(error instanceof Stuck)) throw error;
        const name = settings.sources[error.running - 1]?.name;
        if (name === undefined || skip.has(name)) throw tooSlow();
        skip.add(name);
      }
    }
  }

  private loadMeta(): Promise<RawMeta> {
    return this.overview<RawMeta>('meta');
  }

  private async loadSources(): Promise<SourcesResponse> {
    const [sources, directories] = await Promise.all([
      this.overview<SourceInfo[]>('sources'), listDirectories(this.deps.logsRoot),
    ]);
    const root = resolve(this.deps.logsRoot).replaceAll('\\', '/');
    return { sources, directories: [root, ...directories] };
  }

  // ---- live
  subscribe(filter: SearchFilter, listener: LiveListener): () => void {
    validateRegex(filter);
    const id = this.nextSubscriber++;
    this.subscribers.set(id, { filter, listener });
    for (const source of this.suspended) if (covers(filter, source)) listener('problem', slowFormat(source));
    if (this.live) this.command({ type: 'subscribe', id, filter });
    else if (!this.restart) this.startLive();
    return () => this.unsubscribe(id);
  }

  private unsubscribe(id: number): void {
    if (!this.subscribers.delete(id)) return;
    if (this.subscribers.size) this.command({ type: 'unsubscribe', id });
    else {
      this.stopLive();
      this.positions.clear();
    }
  }

  private command(command: LiveCommand): void {
    if (this.live && !this.live.dead) this.live.post(command);
  }

  private startLive(): void {
    if (this.closed || !this.subscribers.size) return;
    const settings = this.deps.getSettings();
    const { logsRoot } = this.deps;
    const worker = new WatchedWorker<LiveReply>('live-worker', {
      logsRoot, tuning: this.tuning, resourceLimits: this.resourceLimits(),
    });
    this.live = worker;
    worker.onMessage = (message) => {
      if (message.type !== 'entries') return;
      for (const position of message.positions) {
        const key = `${position.source}\0${position.fingerprint}`;
        this.positions.delete(key);
        this.positions.set(key, position);
        if (this.positions.size > MAX_POSITIONS) this.positions.delete(this.positions.keys().next().value!);
      }
      for (const { id, entries, skipped } of message.batches) {
        const subscriber = this.subscribers.get(id);
        if (!subscriber) continue;
        if (skipped) subscriber.listener('skipped', { count: skipped });
        subscriber.listener('entries', { entries: entries.map((e): Entry => this.signEntry(e)) });
      }
    };
    worker.onDeath = (error) => {
      if (this.live !== worker) return;
      this.live = null;
      const blamed = error instanceof Stuck && this.blame(error.running, settings);
      if (blamed) this.startLive();
      else {
        this.restart = setTimeout(() => {
          this.restart = null;
          this.startLive();
        }, RESTART_MS);
        this.restart.unref();
      }
    };
    worker.watch(true);
    worker.post({
      type: 'start', settings, suspended: [...this.suspended], positions: [...this.positions.values()],
    } satisfies LiveCommand);
    for (const [id, { filter }] of this.subscribers) this.command({ type: 'subscribe', id, filter });
  }

  /** Takes out whatever blocked the live worker; false if unknown. */
  private blame(running: number, settings: Settings): boolean {
    if (running < 0) {
      const subscriber = this.subscribers.get(-running);
      this.subscribers.delete(-running);
      subscriber?.listener('problem', { code: 'FORMAT_TOO_SLOW', source: '', detail: 'search pattern' });
      return true;
    }
    const name = settings.sources[running - 1]?.name;
    if (name === undefined) return false;
    this.suspended.add(name);
    for (const { filter, listener } of this.subscribers.values()) {
      if (covers(filter, name)) listener('problem', slowFormat(name));
    }
    return true;
  }

  private stopLive(): Promise<void> {
    if (this.restart) clearTimeout(this.restart);
    this.restart = null;
    const { live } = this;
    this.live = null;
    return live ? live.stop() : Promise.resolve();
  }

  reload(): void {
    this.metaCache.clear();
    this.sourcesCache.clear();
    this.hints.clear();
    this.suspended.clear();
    void this.stopLive();
    this.startLive();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.subscribers.clear();
    await Promise.all([this.stopLive(), this.searches.close(), this.overviews.close()]);
  }
}

const slowFormat = (source: string): Problem => ({ code: 'FORMAT_TOO_SLOW', source });
const covers = (filter: SearchFilter, source: string): boolean =>
  !filter.sources.length || filter.sources.includes(source);

/** Compiles only; running a pattern is left to the workers. */
function validateRegex(filter: SearchFilter): void {
  if (!filter.regex || !filter.q) return;
  try {
    queryRegex(filter);
  } catch (error) {
    throw new AppError(400, 'INVALID_REGEX', (error as Error).message);
  }
}
