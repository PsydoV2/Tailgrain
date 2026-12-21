// The search itself. Work is split into units (a segment of a plain file or a
// whole compressed file), each with a bound: the first position in result order
// it can contribute to. Units run in the order of their bounds, so that
//  - the search ends once the page is full and lies before all open bounds,
//  - after a timeout everything before the smallest open bound is certain.
import { performance } from 'node:perf_hooks';
import { durationMs, type Problem, type SearchProgress } from '@tailgrain/shared';
import type { LogFile } from '../contracts.ts';
import { FileProblem, discover, matchesFingerprint } from '../files/index.ts';
import { toCandidate, toEntry } from './entry.ts';
import { openContext, sameFile, sourceOf, tailSample, trimLine, type Env, type FileContext } from './file.ts';
import { Heap } from './heap.ts';
import { createMatcher, type LineFilter } from './match.ts';
import { MTIME } from './reader.ts';
import { Segment, type Span } from './segment.ts';
import { TextView } from './text.ts';
import type { Key, RawCursor, RawEntry, RawSearchResponse, SearchJob } from './types.ts';

/** Tolerance for lines which are slightly out of order. */
const SLACK = 5 * 60_000;
/** A wrong time zone setting moves times by up to 14 h against the mtime. */
const ZONE_SLACK = 14 * 3_600_000;
const MAX_TIME = 8.64e15;
export const MAX_PROBLEMS = 100;
/** Sorts after every name. */
const LAST = '\uffff';
const PROGRESS_MS = 200;
const PARALLEL_OPEN = 16;

class Expired extends Error {}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const compareKeys = (a: Key, b: Key): number =>
  a.t - b.t || compareText(a.s, b.s) || compareText(a.f, b.f) || a.o - b.o || compareText(a.p, b.p);

interface State {
  file: LogFile;
  /** Used in keys: stays the same between pages while a short file grows. */
  fingerprint: string;
  ctx: FileContext | null;
  lineFilter: LineFilter;
  pin: RawCursor['pin'];
}
/** segment: -1 = file not opened yet */
interface Unit { state: State; bound: Key; segment: number }
interface Hit { key: Key; span: Span; estimated: boolean; state: State; entry: RawEntry | null }

export async function discoverSource(env: Env, name: string, archives: boolean) {
  const source = sourceOf(env.settings, name)!;
  const result = await discover(source, {
    logsRoot: env.logsRoot, timezone: env.settings.general.timezone, archives,
    limits: env.settings.limits, signal: env.signal,
  });
  env.tick();
  return result;
}

/** Finds a file again after it was renamed or compressed. */
export async function locate(
  env: Env, ref: { s: string; p: string; f: string }, allowArchives = true,
): Promise<LogFile | null> {
  if (!sourceOf(env.settings, ref.s)) return null;
  for (const archives of allowArchives ? [false, true] : [false]) {
    const files = (await discoverSource(env, ref.s, archives)).files.filter((f) => f.fingerprint !== '');
    const same = files.find((f) => f.displayPath === ref.p);
    if (same && (await sameFile(same, ref.f))) return same;
    for (const file of files) if (file.fingerprint === ref.f) return file;
    if (ref.f.startsWith('1024:')) continue;
    for (const file of files) {
      env.tick();
      if (await sameFile(file, ref.f)) return file;
    }
  }
  return null;
}

export async function runSearch(
  job: SearchJob, env: Env, onProgress: (p: SearchProgress) => void = () => {},
): Promise<RawSearchResponse> {
  const { settings, tuning } = env;
  const started = performance.now();
  const deadline = started + durationMs(settings.limits.search_timeout);
  const desc = job.order === 'desc';
  /** Negative: a comes before b in the result. */
  const compare = desc ? (a: Key, b: Key) => compareKeys(b, a) : compareKeys;
  const { from, to } = job.cursor ?? job;
  const low = from ?? -MAX_TIME;
  const high = to ?? MAX_TIME + 1;
  const start: Key = job.cursor?.k ?? (desc
    ? { t: MAX_TIME, s: LAST, f: LAST, o: Infinity, p: LAST }
    : { t: -MAX_TIME, s: '', f: '', o: -1, p: '' });

  const problems: Problem[] = [];
  const addProblem = (problem: Problem): void => {
    if (problems.length < MAX_PROBLEMS) problems.push(problem);
  };
  const stats = { files: 0, bytes: 0, ms: 0 };
  let matches = 0;
  let filesTotal = 0;
  let lastProgress = started;
  /** Set while a unit runs which may be given up at the deadline. */
  let canExpire = false;
  const baseTick = env.tick;
  const tick = (): void => {
    baseTick();
    const now = performance.now();
    if (now - lastProgress > PROGRESS_MS) {
      lastProgress = now;
      onProgress({ files: stats.files, filesTotal, bytes: stats.bytes, matches });
    }
    if (canExpire && now > deadline) throw new Expired();
  };
  env = { ...env, tick };

  const matcher = createMatcher(job.filter, job.related ? [] : settings.presets, job.related);
  const queue = new Heap<Unit>((a, b) => compare(a.bound, b.bound) < 0);
  const push = (state: State, segment: number, bound: Key): void => {
    // Nothing before the start position is wanted any more.
    queue.push({ state, segment, bound: compare(bound, start) < 0 ? start : bound });
  };
  /** Earliest possible position at the given time. */
  const boundAt = (t: number): Key => (desc
    ? { t: Math.min(t, high - 1, MAX_TIME), s: LAST, f: LAST, o: Number.MAX_SAFE_INTEGER, p: LAST }
    : { t: Math.max(t, low, -MAX_TIME), s: '', f: '', o: -1, p: '' });

  // ---- hits: the best limit+1, with previews only for those which survive a segment
  const capacity = job.limit + 1;
  let hits: Hit[] = [];
  let worst: Key | null = null;
  const trim = (): void => {
    hits.sort((a, b) => compare(a.key, b.key));
    if (hits.length > capacity) hits.length = capacity;
    if (hits.length === capacity) worst = hits[capacity - 1]!.key;
  };

  function scan(state: State, segment: Segment): void {
    const { ctx, file, fingerprint } = state as State & { ctx: FileContext };
    segment.each(state.lineFilter, (span) => {
      const { time, estimated } = segment.time(span);
      if (time < low || time >= high) return;
      const key: Key = { t: time, s: file.source, f: fingerprint, o: segment.view.offset(span.head), p: file.displayPath };
      if (compare(key, start) <= 0 || (worst && compare(key, worst) >= 0)) return;
      const { lines } = segment.read(span, settings.limits.max_entry_bytes);
      if (!matcher.test(toCandidate(file, ctx.format, span.parsed, lines))) return;
      matches++;
      hits.push({ key, span: { ...span, parsed: null }, estimated, state, entry: null });
      if (hits.length >= capacity * 4) trim();
    });
    trim();
    for (const hit of hits) {
      if (hit.entry) continue;
      const { lines, truncated } = segment.read(hit.span, settings.limits.max_entry_bytes);
      const candidate = toCandidate(file, ctx.format, ctx.parse(lines[0] ?? ''), lines);
      hit.entry = toEntry(file, hit.key.o, { time: hit.key.t, estimated: hit.estimated }, candidate, truncated);
    }
  }

  // ---- files
  const segmentsOf = (file: LogFile): number => Math.max(1, Math.ceil(file.size / tuning.segmentBytes));

  /** First time at the start of a segment, null if unknown. */
  async function probe(ctx: FileContext, segment: number): Promise<number | null> {
    const at = segment * tuning.segmentBytes;
    const view = new TextView(await ctx.reader.read(at, at + tuning.marginBytes), at, ctx.encoding);
    let position = view.text.indexOf('\n') + 1;
    while (position > 0 && position < view.text.length) {
      const next = view.text.indexOf('\n', position);
      if (next < 0) break;
      env.tick();
      const time = ctx.parse(trimLine(view.slice(position, next, settings.limits.max_line_bytes)))?.time ?? null;
      if (time !== null) return time;
      position = next + 1;
    }
    return null;
  }

  /** Number of leading segments which begin before `time`; assumes rough order. */
  async function segmentsBefore(ctx: FileContext, time: number, count: number): Promise<number> {
    let left = 1;
    let right = count;
    while (left < right) {
      const middle = (left + right) >> 1;
      const at = await probe(ctx, middle);
      if (at === null) return desc ? count : 1;
      if (at <= time) left = middle + 1;
      else right = middle;
    }
    return left;
  }

  async function prepare(state: State): Promise<FileContext> {
    const pin = state.pin ?? job.cursor?.pin;
    const ctx = await openContext(state.file, env, pin && pin[0] === state.fingerprint ? pin[1] : null);
    if (!ctx.headTimes.length) state.pin = [state.fingerprint, ctx.fallback];
    return (state.ctx = ctx);
  }

  async function open(state: State): Promise<void> {
    const { file } = state;
    const ctx = await prepare(state);
    const tail = desc && !ctx.flat && !ctx.reader.sequential
      ? (await tailSample(ctx, env)).flatMap((p) => p.time ?? []) : [];
    ctx.sample = []; // many files can be open at the same time
    stats.files++;
    if (ctx.flat && (ctx.fallback < low || ctx.fallback >= high)) return close(state);
    const headTime = ctx.headTimes.length ? Math.min(...ctx.headTimes) : null;
    if (headTime !== null && headTime - SLACK >= high) return close(state);
    const latest = Math.min(MTIME(file) + ZONE_SLACK, file.dateTo ?? Infinity);
    if (ctx.reader.sequential) {
      if (ctx.flat) push(state, 0, flatBound(state, desc ? segmentsOf(file) : 0));
      else push(state, 0, boundAt(desc ? latest : headTime === null ? -MAX_TIME : headTime - SLACK));
      // Many files can wait at the same time: reopened when it is their turn.
      await ctx.reader.close();
      return;
    }
    const count = segmentsOf(file);
    if (ctx.flat) {
      const inside = start.t === ctx.fallback && start.s === file.source && start.f === state.fingerprint;
      const at = inside && start.o >= 0 ? Math.min(Math.floor(start.o / tuning.segmentBytes), count - 1) : desc ? count - 1 : 0;
      push(state, at, flatBound(state, at));
    } else if (desc) {
      const bound = tail.length ? Math.max(...tail) + SLACK : MTIME(file) + ZONE_SLACK;
      if (bound < low) return close(state);
      const at = await segmentsBefore(ctx, Math.min(high - 1, start.t) + SLACK, count);
      push(state, at - 1, boundAt(bound));
    } else {
      const at = await segmentsBefore(ctx, Math.max(low, start.t) - SLACK, count);
      push(state, at - 1, boundAt(headTime === null ? -MAX_TIME : headTime - SLACK));
    }
  }

  /** Files without times: the exact position of a segment is known. */
  function flatBound({ ctx, file, fingerprint }: State, segment: number): Key {
    if (ctx!.reader.sequential) return boundAt(ctx!.fallback);
    const o = desc ? (segment + 1) * tuning.segmentBytes : segment * tuning.segmentBytes - 1;
    return { t: ctx!.fallback, s: file.source, f: fingerprint, o, p: desc ? LAST : '' };
  }

  async function close(state: State): Promise<void> {
    if (!state.ctx) return;
    stats.bytes += state.ctx.reader.bytes;
    state.ctx.reader.bytes = 0;
    if (state.ctx.reader.problem) addProblem(state.ctx.reader.problem);
    await state.ctx.reader.close();
    state.ctx = null;
  }

  let scratch: Buffer | null = null;
  const loadSegment = (ctx: FileContext, index: number): Promise<Segment> => {
    if (!ctx.reader.sequential && ctx.file.size > tuning.segmentBytes / 4) {
      scratch ??= Buffer.allocUnsafeSlow(tuning.segmentBytes + 2 * tuning.marginBytes);
    }
    return Segment.load(ctx, env, index, scratch ?? undefined);
  };

  async function runSegment(unit: Unit): Promise<void> {
    const { state, segment: index } = unit;
    // Rotated since it was opened? Then go on with the renamed file.
    if (segmentsOf(state.file) > 1 && !(await matchesFingerprint(state.file, state.file.fingerprint))) {
      const { source, displayPath, fingerprint } = state.file;
      const moved = await locate(env, { s: source, p: displayPath, f: fingerprint });
      await close(state);
      if (!moved) return addProblem({ code: 'READ_ERROR', source, file: displayPath });
      state.file = moved;
      if (moved.archived) return void queue.push({ ...unit, segment: 0 });
      await prepare(state);
    }
    const ctx = state.ctx!;
    const segment = await loadSegment(ctx, index);
    stats.bytes += ctx.reader.bytes;
    ctx.reader.bytes = 0;
    scan(state, segment);
    const next = desc ? index - 1 : index + 1;
    if (ctx.reader.problem || next < 0 || next >= segmentsOf(state.file)) return close(state);
    if (ctx.flat) return push(state, next, flatBound(state, next));
    const time = desc ? segment.firstTime() : segment.lastTime();
    let bound = unit.bound;
    if (time !== null) {
      if (desc ? time + SLACK < low : time - SLACK >= high) return close(state);
      const chained = boundAt(desc ? time + SLACK : time - SLACK);
      if (compare(chained, bound) > 0) bound = chained;
    }
    push(state, next, bound);
  }

  async function runWhole(state: State): Promise<void> {
    const ctx = state.ctx ?? (await prepare(state));
    for (let index = 0; ; index++) {
      const segment = await loadSegment(ctx, index);
      stats.bytes += ctx.reader.bytes;
      ctx.reader.bytes = 0;
      scan(state, segment);
      if (segment.last) break;
      const time = segment.firstTime();
      if (time !== null && time - SLACK >= high) break;
    }
    await close(state);
  }

  // ---- run
  let archivesAvailable = false;
  const names = job.related || !job.filter.sources.length
    ? settings.sources.map((s) => s.name)
    : settings.sources.map((s) => s.name).filter((name) => job.filter.sources.includes(name));
  const labelFilter = job.related ? [] : Object.entries(job.filter.labels).filter(([, values]) => values.length);
  for (const name of names) {
    const found = await discoverSource(env, name, job.archives);
    found.problems.forEach(addProblem);
    for (const file of found.files) {
      const overlaps = MTIME(file) + ZONE_SLACK >= low &&
        (file.dateTo === null || file.dateTo > low) && (file.dateFrom === null || file.dateFrom < high);
      if (!overlaps) continue;
      const labelled = labelFilter.every(([label, values]) =>
        Object.hasOwn(file.labels, label) && values.includes(file.labels[label]!));
      if (file.archived && !job.archives) {
        // The labels inside of an archive are not known yet.
        if (labelled || file.container !== 'none') archivesAvailable = true;
        continue;
      }
      if (!labelled || file.size === 0 && !file.archived) continue;
      let { fingerprint } = file;
      const known = job.cursor?.k;
      if (known && known.s === name && known.f !== fingerprint && known.f !== LAST && known.f !== '' && (await sameFile(file, known.f))) {
        fingerprint = known.f;
      }
      filesTotal++;
      push(
        { file, fingerprint, ctx: null, lineFilter: matcher.lineFilter(file.labels), pin: null }, -1,
        boundAt(desc ? Math.min(MTIME(file) + ZONE_SLACK, file.dateTo ?? Infinity) : file.dateFrom ?? -MAX_TIME),
      );
    }
  }

  const runUnit = (unit: Unit): Promise<void> => {
    if (unit.segment < 0) return open(unit.state);
    return unit.state.file.archived ? runWhole(unit.state) : runSegment(unit);
  };

  let timedOut = false;
  try {
    for (let unit = queue.peek(); unit; unit = queue.peek()) {
      if (worst && compare(worst, unit.bound) < 0) break;
      env.tick();
      // Without progress since the start position a continuation would loop.
      const advanced = compare(start, unit.bound) < 0;
      if (advanced && performance.now() > deadline) {
        timedOut = true;
        break;
      }
      queue.pop();
      // Opening is mostly waiting for the disk, so do several at once.
      const batch = [unit];
      while (unit.segment < 0 && batch.length < PARALLEL_OPEN && (queue.peek()?.segment ?? 0) < 0) batch.push(queue.pop()!);
      canExpire = advanced;
      const results = await Promise.allSettled(batch.map(runUnit));
      canExpire = false;
      for (const [i, result] of results.entries()) {
        if (result.status === 'fulfilled') continue;
        if (result.reason instanceof Expired) {
          queue.push(batch[i]!);
          timedOut = true;
        } else if (result.reason instanceof FileProblem) {
          addProblem(result.reason.problem);
          await close(batch[i]!.state);
        } else throw result.reason;
      }
      if (timedOut) {
        hits = hits.filter((hit) => hit.entry);
        break;
      }
    }
  } finally {
    canExpire = false;
    for (let unit = queue.peek(); unit; unit = queue.peek()) {
      if (timedOut) break;
      queue.pop();
      await close(unit.state);
    }
  }

  // ---- result
  let more = hits.length > job.limit;
  let completeUntil: number | null = null;
  let cursor: RawCursor | null = null;
  const frontier = timedOut ? queue.peek()! : null;
  if (frontier) {
    hits = hits.filter((hit) => compare(hit.key, frontier.bound) < 0);
    more = hits.length > job.limit;
    timedOut = !more;
  }
  if (frontier && !more) {
    completeUntil = frontier.bound.t;
    cursor = { k: frontier.bound, from, to, pin: frontier.state.pin };
  } else if (more) {
    const last = hits[job.limit - 1]!;
    cursor = { k: last.key, from, to, pin: last.state.pin };
  }
  for (let unit = queue.pop(); unit; unit = queue.pop()) await close(unit.state);
  stats.ms = Math.round(performance.now() - started);
  return {
    entries: hits.slice(0, job.limit).map((hit) => hit.entry!),
    cursor, timedOut, completeUntil, archivesAvailable, problems, stats,
  };
}
