import type { Stats } from 'node:fs';
import { readdir, realpath, stat, type FileHandle } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Problem, ProblemCode, Source } from '@tailgrain/shared';
import type { Discover, DiscoverOptions, DiscoverResult, LogFile } from '../contracts.ts';
import { Lru } from './cache.ts';
import { dateRange } from './date.ts';
import { FINGERPRINT_BYTES, HEAD_BYTES, fingerprintOf, isBinary, isGzip, isTar, isZip, type FileKind } from './detect.ts';
import { OutsideRootError, fileChunks, gunzip, inside, members, openVerified, readHead } from './io.ts';
import { compileGlob, compilePattern, type CompiledPattern, type PatternMatch } from './pattern.ts';
import { stripRotation } from './rotation.ts';

const PARALLEL = 64;
const PARALLEL_OPEN = 16;
const UINT32 = 2 ** 32;

interface Found { abs: string; rel: string; stats: Stats }
type Info =
  | { kind: FileKind; binary: boolean; fingerprint: string; unpacked: number }
  | { error: ProblemCode };
interface MemberInfo { name: string; size: number; mtimeMs: number; binary: boolean; fingerprint: string }
interface Listing { members: MemberInfo[]; problems: { code: ProblemCode; member?: string; detail?: string }[] }
interface Candidate { file: LogFile; unpacked: number }

const infos = new Lru<Info>(100_000);
const listings = new Lru<Listing>(200_000);

export function clearFileCache(): void {
  infos.clear();
  listings.clear();
}

async function pool<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

const denied = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EACCES' || code === 'EPERM';
};
const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const cacheKey = (f: Found): string => `${f.abs}\0${f.stats.size}\0${f.stats.mtimeMs}\0${f.stats.ctimeMs}`;

async function walk(
  source: Source, rootReal: string, opts: DiscoverOptions, problems: Problem[],
): Promise<Found[]> {
  const excludes = source.exclude_paths.map(compileGlob);
  const excluded = (rel: string): boolean => excludes.some((match) => match(rel));
  const { max_depth: maxDepth, max_files: maxFiles } = opts.limits;
  const problem = (code: ProblemCode, file?: string, detail?: string): void => {
    problems.push({ code, source: source.name, ...(file ? { file } : {}), ...(detail ? { detail } : {}) });
  };

  interface Dir { real: string; rel: string; depth: number }
  interface Item { abs: string; rel: string; link: boolean; real: string }
  const files: Item[] = [];
  const visited = new Set<string>([rootReal]);
  let level: Dir[] = [{ real: rootReal, rel: '', depth: 0 }];
  // Linked directories come last, so that the real location wins.
  let links: Dir[] = [];
  let tooDeep = false;

  while ((level.length > 0 || links.length > 0) && files.length <= maxFiles) {
    opts.signal?.throwIfAborted();
    if (level.length === 0) {
      level = links.filter((dir) => !visited.has(dir.real) && visited.add(dir.real));
      links = [];
    }
    const listed = await pool(level, PARALLEL, async (dir) => {
      try {
        return { dir, entries: (await readdir(dir.real, { withFileTypes: true })).sort(byName) };
      } catch (error) {
        if (denied(error)) {
          const gid = await stat(dir.real).then((s) => s.gid, () => null);
          problem('NOT_READABLE', dir.rel || '.', gid === null ? undefined : `gid=${gid}`);
        } else problem('READ_ERROR', dir.rel || '.');
        return null;
      }
    });
    const next: Dir[] = [];
    for (const item of listed) {
      if (!item) continue;
      for (const entry of item.entries) {
        const rel = item.dir.rel ? `${item.dir.rel}/${entry.name}` : entry.name;
        if (excluded(rel)) continue;
        const abs = join(item.dir.real, entry.name);
        let real = abs;
        let isDir = entry.isDirectory();
        let isFile = entry.isFile();
        const link = entry.isSymbolicLink();
        if (link) {
          try {
            real = await realpath(abs);
            const target = await stat(real);
            isDir = target.isDirectory();
            isFile = target.isFile();
          } catch {
            problem('SYMLINK_SKIPPED', rel);
            continue;
          }
          if (!inside(rootReal, real)) {
            problem('SYMLINK_SKIPPED', rel);
            continue;
          }
        }
        if (isDir) {
          if (item.dir.depth >= maxDepth) tooDeep = true;
          else if (link) links.push({ real, rel, depth: item.dir.depth + 1 });
          else if (!visited.has(real)) {
            visited.add(real);
            next.push({ real, rel, depth: item.dir.depth + 1 });
          }
        } else if (isFile) files.push({ abs, rel, link, real });
      }
    }
    level = next;
  }
  if (tooDeep) problem('LIMIT_DEPTH');

  // A link to a file which is listed anyway would show it twice.
  let unique = files;
  if (files.some((f) => f.link)) {
    const seen = new Set(files.filter((f) => !f.link).map((f) => f.real));
    unique = files.filter((f) => !f.link || (!seen.has(f.real) && seen.add(f.real)));
  }
  if (unique.length > maxFiles) {
    problem('LIMIT_FILES');
    unique = unique.slice(0, maxFiles);
  }
  const found = await pool(unique, PARALLEL, async (f) => {
    try {
      const stats = await stat(f.abs);
      return stats.isFile() ? { abs: f.abs, rel: f.rel, stats } : null;
    } catch {
      return null; // deleted or rotated meanwhile
    }
  });
  return found.filter((f) => f !== null);
}

async function inspectOpened(handle: FileHandle, size: number): Promise<Info> {
  const head = await readHead(fileChunks(handle, 0, HEAD_BYTES), HEAD_BYTES);
  if (isGzip(head)) {
    let unpackedHead: Buffer;
    try {
      unpackedHead = await readHead(gunzip(fileChunks(handle)), HEAD_BYTES);
    } catch {
      return { error: 'ARCHIVE_DAMAGED' };
    }
    if (isTar(unpackedHead)) return { kind: 'tar.gz', binary: false, fingerprint: '', unpacked: 0 };
    const trailer = Buffer.alloc(4);
    await handle.read(trailer, 0, 4, Math.max(size - 4, 0));
    return {
      kind: 'gz', binary: isBinary(unpackedHead), fingerprint: fingerprintOf(unpackedHead),
      unpacked: trailer.readUInt32LE(0),
    };
  }
  if (isZip(head)) return { kind: 'zip', binary: false, fingerprint: '', unpacked: 0 };
  if (isTar(head)) return { kind: 'tar', binary: false, fingerprint: '', unpacked: 0 };
  // The size seen here may be older than the content; the fingerprint only covers existing bytes.
  return { kind: 'plain', binary: isBinary(head), fingerprint: fingerprintOf(head), unpacked: size };
}

async function inspect(found: Found, rootReal: string): Promise<Info> {
  const key = `${rootReal}\0${cacheKey(found)}`;
  const cached = infos.get(key);
  if (cached) return cached;
  let info: Info;
  try {
    const handle = await openVerified(found.abs, rootReal);
    try {
      info = await inspectOpened(handle, found.stats.size);
    } finally {
      await handle.close();
    }
  } catch (error) {
    // Not cached: permissions and links can change without touching the file.
    if (denied(error)) return { error: 'NOT_READABLE' };
    return { error: error instanceof OutsideRootError ? 'SYMLINK_SKIPPED' : 'READ_ERROR' };
  }
  infos.set(key, info);
  return info;
}

async function listArchive(
  found: Found, container: 'zip' | 'tar' | 'tar.gz', rootReal: string, opts: DiscoverOptions,
): Promise<Listing> {
  const { archive_bytes: maxBytes, max_files: maxFiles } = opts.limits;
  const key = `${rootReal}\0${cacheKey(found)}\0${maxBytes}\0${maxFiles}`;
  const cached = listings.get(key);
  if (cached) return cached;
  const listing: Listing = { members: [], problems: [] };
  const names = new Set<string>();
  let total = 0;
  try {
    const handle = await openVerified(found.abs, rootReal);
    try {
      for await (const member of members(handle, container, opts.signal)) {
        const { name, size, mtimeMs } = member;
        if (name === null) {
          listing.problems.push({ code: 'ARCHIVE_DAMAGED', detail: 'unsafe member name' });
          continue;
        }
        if (names.has(name)) continue;
        names.add(name);
        if (member.encrypted) {
          listing.problems.push({ code: 'NOT_READABLE', member: name, detail: 'encrypted' });
          continue;
        }
        total += size;
        if (total > maxBytes) {
          listing.problems.push({ code: 'ARCHIVE_TOO_LARGE' });
          break;
        }
        if (names.size > maxFiles) {
          listing.problems.push({ code: 'LIMIT_FILES' });
          break;
        }
        // Read to the end of the head without breaking out, which would destroy a tar entry.
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of await member.stream()) {
          if (length < HEAD_BYTES) chunks.push(chunk);
          length += chunk.length;
          if (length >= HEAD_BYTES && container === 'zip') break;
        }
        const head = Buffer.concat(chunks).subarray(0, HEAD_BYTES);
        listing.members.push({ name, size, mtimeMs, binary: isBinary(head), fingerprint: fingerprintOf(head) });
      }
    } finally {
      await handle.close();
    }
  } catch (error) {
    opts.signal?.throwIfAborted();
    if (denied(error)) return { members: [], problems: [{ code: 'NOT_READABLE' }] };
    listing.problems.push({ code: 'ARCHIVE_DAMAGED' });
  }
  listings.set(key, listing, 1 + listing.members.length);
  return listing;
}

function matchFile(patterns: CompiledPattern[], path: string): PatternMatch | null {
  for (const pattern of patterns) {
    const hit = pattern.match(path);
    if (hit) return hit;
  }
  const stripped = stripRotation(path);
  if (stripped === path) return null;
  for (const pattern of patterns) {
    const hit = pattern.match(stripped);
    if (hit) return hit;
  }
  return null;
}

function defaultMatch(path: string): PatternMatch {
  const slash = path.lastIndexOf('/');
  return {
    labels: { folder: slash < 0 ? '.' : path.slice(0, slash), file: stripRotation(path.slice(slash + 1)) },
    date: null,
  };
}

function dropDuplicates(candidates: Candidate[], source: string, patterns: boolean, problems: Problem[]): LogFile[] {
  const dropped = new Set<Candidate>();
  const dedupe = (group: Candidate[]): void => {
    const same = new Map<string, Candidate[]>();
    for (const c of group) {
      // Shorter files may share their whole content by chance.
      if (dropped.has(c) || !c.file.fingerprint.startsWith(`${FINGERPRINT_BYTES}:`)) continue;
      const key = `${c.file.fingerprint}/${c.unpacked % UINT32}`;
      const list = same.get(key);
      if (list) list.push(c);
      else same.set(key, [c]);
    }
    for (const list of same.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) =>
        Number(a.file.archived) - Number(b.file.archived) || b.file.mtimeMs - a.file.mtimeMs);
      for (const c of list.slice(1)) {
        dropped.add(c);
        problems.push({ code: 'DUPLICATE_SKIPPED', source, file: c.file.displayPath });
      }
    }
  };
  const groupBy = (key: (c: Candidate) => string | null): Candidate[][] => {
    const groups = new Map<string, Candidate[]>();
    for (const c of candidates) {
      const k = key(c);
      if (k === null) continue;
      const list = groups.get(k);
      if (list) list.push(c);
      else groups.set(k, [c]);
    }
    return [...groups.values()].filter((g) => g.length > 1);
  };
  groupBy((c) => c.file.series).forEach(dedupe);
  // A daily folder which also exists as an archive: same labels and date, other series.
  if (patterns && candidates.some((c) => c.file.member !== null)) {
    groupBy((c) => (c.file.labels['date'] ? JSON.stringify(Object.entries(c.file.labels).sort()) : null))
      .filter((g) => g.some((c) => c.file.member !== null))
      .forEach(dedupe);
  }
  return candidates.filter((c) => !dropped.has(c)).map((c) => c.file);
}

export const discover: Discover = async (source, opts) => {
  const result: DiscoverResult = { files: [], problems: [], unmatched: [] };
  const { problems, unmatched } = result;
  const fail = (code: ProblemCode, detail?: string): DiscoverResult => {
    problems.push({ code, source: source.name, ...(detail ? { detail } : {}) });
    return result;
  };

  const logsReal = await realpath(opts.logsRoot).catch(() => resolve(opts.logsRoot));
  let rootReal: string;
  try {
    rootReal = await realpath(source.root);
    if (!inside(logsReal, rootReal)) return fail('ROOT_NOT_ALLOWED');
    const stats = await stat(rootReal);
    if (!stats.isDirectory()) return fail('ROOT_MISSING');
  } catch (error) {
    if (denied(error)) return fail('NOT_READABLE');
    return fail(inside(resolve(opts.logsRoot), resolve(source.root)) ? 'ROOT_MISSING' : 'ROOT_NOT_ALLOWED');
  }

  const found = await walk(source, rootReal, opts, problems);
  opts.signal?.throwIfAborted();
  const patterns = source.paths.map(compilePattern);
  const excludes = source.exclude_paths.map(compileGlob);
  const timezone = source.timezone ?? opts.timezone;
  const inspected = await pool(found, PARALLEL_OPEN, async (f) => {
    opts.signal?.throwIfAborted();
    return inspect(f, rootReal);
  });

  const candidates: Candidate[] = [];
  const add = (
    f: Found, hit: PatternMatch, unpacked: number,
    rest: Pick<LogFile, 'member' | 'displayPath' | 'container' | 'compression' | 'size' | 'mtimeMs' | 'fingerprint'>,
  ): void => {
    const bang = rest.displayPath.indexOf('!/');
    const base = bang < 0
      ? stripRotation(rest.displayPath)
      : rest.displayPath.slice(0, bang + 2) + stripRotation(rest.displayPath.slice(bang + 2));
    candidates.push({
      unpacked,
      file: {
        source: source.name,
        absPath: f.abs,
        rootReal,
        series: `${source.name}/${base}`,
        archived: rest.container !== 'none' || rest.compression !== 'none',
        labels: hit.labels,
        ...dateRange(hit.date, timezone),
        ...rest,
      },
    });
  };

  for (let i = 0; i < found.length; i++) {
    const f = found[i]!;
    const info = inspected[i]!;
    if ('error' in info) {
      problems.push({
        code: info.error, source: source.name, file: f.rel,
        ...(info.error === 'NOT_READABLE' ? { detail: `gid=${f.stats.gid}` } : {}),
      });
      continue;
    }
    if (info.binary) {
      problems.push({ code: 'BINARY_SKIPPED', source: source.name, file: f.rel });
      continue;
    }
    const whole = { size: f.stats.size, mtimeMs: f.stats.mtimeMs, member: null, displayPath: f.rel };
    if (info.kind === 'plain' || info.kind === 'gz') {
      const hit = patterns.length ? matchFile(patterns, f.rel) : defaultMatch(f.rel);
      if (!hit) unmatched.push(f.rel);
      else {
        add(f, hit, info.unpacked, {
          ...whole, container: 'none', compression: info.kind === 'gz' ? 'gz' : 'none', fingerprint: info.fingerprint,
        });
      }
      continue;
    }
    const container = info.kind;
    let outer: PatternMatch | null = null;
    for (const pattern of patterns) outer ??= pattern.matchOuter(f.rel);
    if (patterns.length && !outer) {
      unmatched.push(f.rel);
      continue;
    }
    if (!opts.archives) {
      add(f, outer ?? defaultMatch(f.rel), 0, { ...whole, container, compression: 'none', fingerprint: '' });
      continue;
    }
    const listing = await listArchive(f, container, rootReal, opts);
    for (const p of listing.problems) {
      problems.push({
        code: p.code, source: source.name, file: p.member ? `${f.rel}!/${p.member}` : f.rel,
        ...(p.detail ? { detail: p.detail } : {}),
      });
    }
    for (const member of listing.members) {
      const displayPath = `${f.rel}!/${member.name}`;
      if (excludes.some((match) => match(displayPath))) continue;
      if (member.binary) {
        problems.push({ code: 'BINARY_SKIPPED', source: source.name, file: displayPath });
        continue;
      }
      const hit = patterns.length ? matchFile(patterns, displayPath) : defaultMatch(displayPath);
      if (!hit) unmatched.push(displayPath);
      else {
        add(f, hit, member.size, {
          member: member.name, displayPath, container, compression: 'none',
          size: member.size, mtimeMs: member.mtimeMs, fingerprint: member.fingerprint,
        });
      }
    }
  }

  result.files = dropDuplicates(candidates, source.name, patterns.length > 0, problems);
  if (result.files.length > opts.limits.max_files) {
    result.files.length = opts.limits.max_files;
    if (!problems.some((p) => p.code === 'LIMIT_FILES')) fail('LIMIT_FILES');
  }
  return result;
};

/** Directories below logsRoot, two levels deep, offered as source roots. */
export async function listDirectories(logsRoot: string): Promise<string[]> {
  const directories: string[] = [];
  const visit = async (path: string, depth: number): Promise<void> => {
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort(byName)) {
      if (!entry.isDirectory() || directories.length >= 1000) continue;
      const child = join(path, entry.name);
      directories.push(child.replaceAll('\\', '/'));
      if (depth < 2) await visit(child, depth + 1);
    }
  };
  await visit(resolve(logsRoot), 1);
  return directories;
}
