// Overviews from discovery plus small samples: filters, source page, preview.
import {
  LEVELS, type FileInfo, type MetaResponse, type PreviewResponse, type PreviewRequest, type Problem, type SourceInfo,
} from '@tailgrain/shared';
import type { LogFile } from '../contracts.ts';
import { FileProblem } from '../files/index.ts';
import { looksLikeContinuation, normalizeLevel } from '../formats/index.ts';
import { MAX_PROBLEMS, discoverSource } from './engine.ts';
import { createEnv, openContext, sourceOf, tailSample, type Env, type FileContext } from './file.ts';
import { MTIME } from './reader.ts';

const MAX_VALUES = 1000;
const MAX_FIELDS = 500;
const META_MS = 700;
const META_FILES = 40;
const SOURCE_MS = 3000;
const SOURCE_FILES = 500;
const PREVIEW_FILES = 20;
const PREVIEW_LINE_CHARS = 8192;
const PARALLEL = 8;

/** Announces the source whose format is about to run (1-based, 0 = none). */
export type Announce = (source: number) => void;
export type RawMeta = Pick<MetaResponse, 'labels' | 'levels' | 'fields' | 'range'>;

function addLabels(target: Map<string, Set<string>>, files: LogFile[]): void {
  for (const file of files) {
    for (const [name, value] of Object.entries(file.labels)) {
      let values = target.get(name);
      if (!values) target.set(name, (values = new Set()));
      if (values.size < MAX_VALUES) values.add(value);
    }
  }
}
const labelRecord = (labels: Map<string, Set<string>>): Record<string, string[]> =>
  Object.fromEntries([...labels].map(([name, values]) => [name, [...values].sort()]));

async function withContext<T>(file: LogFile, env: Env, work: (ctx: FileContext) => Promise<T>): Promise<T | null> {
  let ctx: FileContext;
  try {
    ctx = await openContext(file, env);
  } catch (error) {
    if (error instanceof FileProblem) return null;
    throw error;
  }
  try {
    return await work(ctx);
  } finally {
    await ctx.reader.close();
  }
}

export async function runMeta(env: Env, skip: string[], announce: Announce): Promise<RawMeta> {
  const deadline = performance.now() + META_MS;
  const labels = new Map<string, Set<string>>();
  const levels = new Set<string>();
  const fields = new Set<string>();
  let from: number | null = null;
  let to: number | null = null;
  const seen = (time: number | null): void => {
    if (time === null) return;
    from = Math.min(from ?? time, time);
    to = Math.max(to ?? time, time);
  };
  const samples: { file: LogFile; source: number }[][] = [];
  for (const [index, source] of env.settings.sources.entries()) {
    const files = (await discoverSource(env, source.name, false)).files;
    addLabels(labels, files);
    for (const file of files) {
      const level = Object.hasOwn(file.labels, 'level') ? normalizeLevel(file.labels['level']) : null;
      if (level && levels.size < MAX_VALUES) levels.add(level);
    }
    if (skip.includes(source.name)) continue;
    const plain = files.filter((f) => !f.archived && f.size > 0).sort((a, b) => b.mtimeMs - a.mtimeMs);
    // Newest file of every series first: other series have other fields.
    const series = new Set<string>();
    const newest = plain.filter((f) => !series.has(f.series) && series.add(f.series));
    const order = new Set([...newest.slice(0, 1), ...plain.slice(-1), ...newest]);
    samples.push([...order].slice(0, META_FILES).map((file) => ({ file, source: index + 1 })));
  }
  // Round robin, so that a time limit does not hide whole sources.
  for (let i = 0; samples.some((list) => i < list.length); i++) {
    for (const list of samples) {
      const item = list[i];
      if (!item || (i > 1 && performance.now() > deadline)) continue;
      announce(item.source);
      await withContext(item.file, env, async (ctx) => {
        const entries = ctx.sample.flatMap(({ parsed }) => parsed ?? []);
        for (const entry of entries.concat(await tailSample(ctx, env))) {
          seen(entry.time);
          if (entry.level) levels.add(entry.level);
          for (const name of Object.keys(entry.fields)) if (fields.size < MAX_FIELDS) fields.add(name);
        }
        if (ctx.flat) seen(ctx.fallback);
      });
      announce(0);
    }
  }
  const known: string[] = [...LEVELS];
  return {
    labels: labelRecord(labels),
    levels: [...known, ...[...levels].filter((l) => !known.includes(l)).sort()],
    fields: [...fields].sort(),
    range: { from, to },
  };
}

const infos = new Map<string, FileInfo>();
export const clearInfoCache = (): void => infos.clear();

function describe(file: LogFile, ctx: FileContext | null, to: number | null): FileInfo {
  const lines = ctx?.sample.filter(({ text, parsed }) => text.trim() !== '' && (parsed !== null || !looksLikeContinuation(text))) ?? [];
  const matched = lines.filter(({ parsed }) => parsed !== null).length;
  return {
    file: file.displayPath, labels: file.labels, size: file.size, modified: MTIME(file), archived: file.archived,
    format: ctx?.format ?? '',
    hitRate: lines.length ? matched / lines.length : 0,
    from: ctx?.headTimes.length ? Math.min(...ctx.headTimes) : null,
    to,
  };
}

async function fileInfo(file: LogFile, env: Env): Promise<FileInfo> {
  if (file.archived || file.size === 0) return describe(file, null, null);
  const info = await withContext(file, env, async (ctx) => {
    const times = ctx.headTimes.concat((await tailSample(ctx, env)).flatMap((p) => p.time ?? []));
    return describe(file, ctx, times.length ? Math.max(...times) : null);
  });
  return info ?? describe(file, null, null);
}

export async function runSources(env: Env, skip: string[], announce: Announce): Promise<SourceInfo[]> {
  const deadline = performance.now() + SOURCE_MS;
  const result: SourceInfo[] = [];
  for (const [index, source] of env.settings.sources.entries()) {
    const found = await discoverSource(env, source.name, false);
    const shown = found.files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, SOURCE_FILES);
    const problems: Problem[] = found.problems;
    if (source.format !== 'auto' && !env.registry.names.includes(source.format)) {
      problems.unshift({ code: 'FORMAT_UNKNOWN', source: source.name, detail: source.format });
    }
    if (skip.includes(source.name)) problems.unshift({ code: 'FORMAT_TOO_SLOW', source: source.name });
    const files = new Array<FileInfo>(shown.length);
    let next = 0;
    announce(index + 1);
    const work = async (): Promise<void> => {
      while (next < shown.length) {
        const i = next++;
        const file = shown[i]!;
        const key = `${source.name}\0${file.absPath}\0${file.size}\0${file.mtimeMs}\0${JSON.stringify(file.labels)}`;
        const cached = infos.get(key);
        if (cached) files[i] = cached;
        else if (skip.includes(source.name) || performance.now() > deadline) files[i] = describe(file, null, null);
        else {
          files[i] = await fileInfo(file, env);
          if (infos.size >= 5000) infos.clear();
          infos.set(key, files[i]);
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, work));
    announce(0);
    result.push({
      name: source.name, root: source.root, files, filesTotal: found.files.length, problems: problems.slice(0, MAX_PROBLEMS),
    });
  }
  return result;
}

export async function runPreview(req: PreviewRequest, env: Env): Promise<PreviewResponse> {
  const settings = { ...env.settings, sources: [req.source], formats: req.formats ?? env.settings.formats };
  // Formats under test must not reuse what was detected with the saved ones.
  env = createEnv({ ...env, settings });
  const { name } = sourceOf(settings, req.source.name)!;
  let found = await discoverSource(env, name, false);
  if (found.files.length > 0 && found.files.every((f) => f.archived)) found = await discoverSource(env, name, true);
  const readable = found.files.filter((f) => !f.archived || f.fingerprint !== '');
  const candidates = readable.filter((f) => f.size > 0).sort((a, b) =>
    Number(a.archived) - Number(b.archived) || b.mtimeMs - a.mtimeMs);
  // One file of every series first: they are most likely to differ.
  const series = new Set<string>();
  const first = candidates.filter((f) => !series.has(f.series) && series.add(f.series));
  const chosen = [...new Set([...first, ...candidates])].slice(0, PREVIEW_FILES);
  const files: FileInfo[] = [];
  const samples: PreviewResponse['lines'][] = [];
  for (const file of chosen) {
    const done = await withContext(file, env, async (ctx) => {
      const tail = ctx.reader.sequential ? [] : await tailSample(ctx, env);
      const times = ctx.headTimes.concat(tail.flatMap((p) => p.time ?? []));
      files.push(describe(file, ctx, times.length && !ctx.reader.sequential ? Math.max(...times) : null));
      samples.push(ctx.sample.filter(({ text }) => text.trim() !== '').slice(0, req.limit).map(({ text, parsed }) => ({
        file: file.displayPath,
        raw: text.slice(0, PREVIEW_LINE_CHARS),
        matched: parsed !== null,
        continuation: parsed === null && looksLikeContinuation(text),
        time: parsed?.time ?? null,
        level: parsed?.level ?? null,
        message: (parsed?.message ?? text).slice(0, PREVIEW_LINE_CHARS),
        fields: parsed?.fields ?? {},
      })));
      return true;
    });
    if (!done) files.push(describe(file, null, null));
  }
  // Fair share per file, then grouped by file again.
  const share = samples.map(() => 0);
  for (let left = req.limit, progress = true; left > 0 && progress;) {
    progress = false;
    for (let i = 0; i < samples.length && left > 0; i++) {
      if (share[i]! >= samples[i]!.length) continue;
      share[i]!++;
      left--;
      progress = true;
    }
  }
  const labels = new Map<string, Set<string>>();
  addLabels(labels, found.files);
  return {
    filesMatched: found.files.length,
    filesUnmatched: found.unmatched.length,
    files,
    unmatched: found.unmatched.slice(0, 20),
    lines: samples.flatMap((lines, i) => lines.slice(0, share[i])),
    labels: labelRecord(labels),
    problems: found.problems.slice(0, MAX_PROBLEMS),
  };
}
