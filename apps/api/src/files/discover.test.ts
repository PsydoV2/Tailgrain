import { appendFileSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { limitsSchema, sourceSchema } from '@tailgrain/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DiscoverOptions, LogFile } from '../contracts.ts';
import { clearFileCache, discover, listDirectories, matchesFingerprint, openLogFile } from './index.ts';
import { makeTar, makeZip, put, tempDir } from './testutil.ts';

let logs: string;
let root: string;
beforeEach(() => {
  clearFileCache();
  logs = tempDir();
  root = join(logs, 'src');
  mkdirSync(root);
});
afterEach(() => rmSync(logs, { recursive: true, force: true }));

const body = (tag: string, lines = 100) =>
  Array.from({ length: lines }, (_, i) => `2026-03-01 ${tag} line ${i} ü\n`).join('');

async function run(extra: object = {}, opts: Partial<DiscoverOptions> = {}, limits: object = {}) {
  return discover(sourceSchema.parse({ name: 's', root, ...extra }), {
    logsRoot: logs, timezone: 'UTC', archives: true, limits: limitsSchema.parse(limits), ...opts,
  });
}
async function content(file: LogFile, range: { start?: number; end?: number; maxBytes?: number } = {}) {
  const chunks: Buffer[] = [];
  for await (const c of openLogFile(file, { maxBytes: 1e9, ...range })) chunks.push(c);
  return Buffer.concat(chunks).toString();
}
const paths = (files: LogFile[]) => files.map((f) => f.displayPath).sort();

describe('discover', () => {
  it('labels files, skips binaries and honours excludes', async () => {
    put(root, 'a.log', 'x\n');
    put(root, 'empty.log', '');
    put(root, 'd/b.log.1', 'y\n');
    put(root, 'd/blob.log', Buffer.from([1, 0, 2, 0]));
    put(root, 'u16.log', Buffer.from('﻿hi\n', 'utf16le'));
    put(root, 'skip/c.log', 'z\n');
    const result = await run({ exclude_paths: ['skip/**'] });
    expect(paths(result.files)).toEqual(['a.log', 'd/b.log.1', 'empty.log', 'u16.log']);
    expect(result.files.find((f) => f.displayPath === 'd/b.log.1'))
      .toMatchObject({ labels: { folder: 'd', file: 'b.log' }, series: 's/d/b.log', archived: false });
    expect(result.files.find((f) => f.displayPath === 'a.log')!.labels.folder).toBe('.');
    expect(result.problems).toEqual([{ code: 'BINARY_SKIPPED', source: 's', file: 'd/blob.log' }]);
    expect(await listDirectories(logs)).toContain(`${root.replaceAll('\\', '/')}/d`);
  });

  it('applies patterns including rotated variants', async () => {
    put(root, 'shop/error.log', 'a\n');
    put(root, 'shop/error.log.1', 'b\n');
    put(root, 'shop/error.log.2.gz', gzipSync('c\n'));
    put(root, 'shop/error.log-20260101', 'd\n');
    put(root, 'other.txt', 'e\n');
    const result = await run({ paths: ['{app}/{level}.log'] });
    expect(result.files).toHaveLength(4);
    for (const f of result.files) expect(f.labels).toEqual({ app: 'shop', level: 'error' });
    expect(new Set(result.files.map((f) => f.series)).size).toBe(1);
    expect(result.unmatched).toEqual(['other.txt']);
  });

  it('checks the root and the limits', async () => {
    put(root, 'a/b/c.log', 'x\n');
    put(root, 'd.log', 'x\n');
    put(root, 'e.log', 'x\n');
    expect((await run({ root: join(logs, 'nope') })).problems[0]!.code).toBe('ROOT_MISSING');
    expect((await run({ root: join(logs, '..') })).problems[0]!.code).toBe('ROOT_NOT_ALLOWED');
    expect((await run({}, {}, { max_depth: 1 })).problems[0]!.code).toBe('LIMIT_DEPTH');
    const limited = await run({}, {}, { max_files: 2 });
    expect(limited.files).toHaveLength(2);
    expect(limited.problems.map((p) => p.code)).toContain('LIMIT_FILES');
  });

  it('detects types by content and reads members', async () => {
    const tar = await makeTar({ 'x/a.log': body('A'), 'b.log': body('B'), '../evil.log': 'no\n' });
    put(root, 'one.log', gzipSync(body('gz')));
    put(root, 'two.bin', gzipSync(tar));
    put(root, 'three.log', tar);
    put(root, 'four.dat', makeZip({ 'in/ü.log': body('Z'), '/abs.log': 'no\n' }));
    const result = await run();
    expect(paths(result.files)).toEqual([
      'four.dat!/in/ü.log', 'one.log', 'three.log!/b.log', 'three.log!/x/a.log', 'two.bin!/b.log', 'two.bin!/x/a.log',
    ]);
    expect(result.problems.filter((p) => p.detail === 'unsafe member name')).toHaveLength(3);
    for (const file of result.files) {
      const all = await content(file);
      const tag = file.displayPath === 'one.log' ? 'gz' : file.member === 'b.log' ? 'B' : file.container === 'zip' ? 'Z' : 'A';
      expect(all).toBe(body(tag));
      expect(await content(file, { start: 10, end: 3000 })).toBe(Buffer.from(all).subarray(10, 3000).toString());
      expect(await matchesFingerprint(file, file.fingerprint)).toBe(true);
    }
    const listed = await run({}, { archives: false });
    expect(listed.files.filter((f) => f.container !== 'none')).toHaveLength(3);
    for (const f of listed.files.filter((x) => x.container !== 'none')) {
      expect(f).toMatchObject({ member: null, fingerprint: '', archived: true });
    }
  });

  it('stops early without leaking and honours abort and maxBytes', async () => {
    put(root, 'big.log.gz', gzipSync(body('big', 50_000)));
    put(root, 'big.tar', await makeTar({ 'm.log': body('m', 50_000) }));
    const { files } = await run();
    for (const file of files) {
      for await (const chunk of openLogFile(file, { maxBytes: 1e9 })) {
        expect(chunk.length).toBeGreaterThan(0);
        break;
      }
      await expect(content(file, { maxBytes: 1000 })).rejects.toMatchObject({ problem: { code: 'ARCHIVE_TOO_LARGE' } });
      const signal = AbortSignal.abort();
      await expect(openLogFile(file, { maxBytes: 1e9, signal })[Symbol.asyncIterator]().next()).rejects.toThrow(/abort/i);
    }
  });

  it('reports damaged and oversized archives and carries on', async () => {
    const tgz = gzipSync(await makeTar({ 'a.log': body('A', 2000), 'b.log': body('B', 2000) }));
    put(root, 'cut.tgz', tgz.subarray(0, tgz.length - 200));
    put(root, 'bad.zip', Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(40, 7)]));
    put(root, 'bad.gz', Buffer.from([0x1f, 0x8b, 8, 0, 9, 9, 9, 9, 9, 9, 9]));
    put(root, 'big.zip', makeZip({ 'h.log': Buffer.alloc(2_000_000, 'a') }));
    put(root, 'ok.log', 'ok\n');
    const result = await run({}, {}, { archive_bytes: 1_048_576 });
    expect(paths(result.files)).toContain('ok.log');
    const codes = Object.fromEntries(result.problems.map((p) => [p.file, p.code]));
    expect(codes).toMatchObject({
      'cut.tgz': 'ARCHIVE_DAMAGED', 'bad.zip': 'ARCHIVE_DAMAGED', 'bad.gz': 'ARCHIVE_DAMAGED',
      'big.zip': 'ARCHIVE_TOO_LARGE',
    });
  });

  it('keeps the fingerprint across growing, renaming and compressing', async () => {
    const abs = put(root, 'app.log', 'first line\n');
    const [small] = (await run()).files;
    appendFileSync(abs, body('more'));
    expect(await matchesFingerprint(small!, small!.fingerprint)).toBe(true);
    const [grown] = (await run()).files;
    renameSync(abs, `${abs}.1`);
    put(root, 'app.log', body('new'));
    put(root, 'app.log.2.gz', gzipSync(body('older')));
    const after = (await run()).files;
    const rotated = after.find((f) => f.displayPath === 'app.log.1')!;
    expect(await matchesFingerprint(rotated, grown!.fingerprint)).toBe(true);
    expect(await matchesFingerprint(after.find((f) => f.displayPath === 'app.log')!, grown!.fingerprint)).toBe(false);
    const packed = put(root, 'app.log.1.gz', gzipSync(await content(rotated)));
    rmSync(`${abs}.1`);
    const compressed = (await run()).files.find((f) => f.absPath.endsWith(packed.slice(-12)))!;
    expect(await matchesFingerprint(compressed, grown!.fingerprint)).toBe(true);
  });

  it('skips duplicates in a series and in mirrored archives', async () => {
    const data = body('dup');
    put(root, 'a.log', data);
    put(root, 'a.log.1.gz', gzipSync(data));
    put(root, 'b.log', 'small\n');
    put(root, 'b.log.1', 'small\n');
    const result = await run();
    expect(paths(result.files)).toEqual(['a.log', 'b.log', 'b.log.1']);
    expect(result.problems).toEqual([{ code: 'DUPLICATE_SKIPPED', source: 's', file: 'a.log.1.gz' }]);

    rmSync(root, { recursive: true });
    put(root, 'x/2026-03-01/error.log', data);
    put(root, 'x/Archive/2026-03-01.gz', gzipSync(await makeTar({ '2026-03-01/error.log': data })));
    const mirrored = await run({ paths: ['{app}/{date}/{level}.log', '{app}/Archive/{date}.gz!/{date}/{level}.log'] });
    expect(paths(mirrored.files)).toEqual(['x/2026-03-01/error.log']);
    expect(mirrored.problems[0]!.code).toBe('DUPLICATE_SKIPPED');
  });

  it('does not follow symlinks out of the source', async (context) => {
    put(logs, 'outside/secret.log', 'secret\n');
    put(root, 'in.log', 'in\n');
    try {
      // junctions need no privilege on Windows
      symlinkSync(join(logs, 'outside'), join(root, 'out'), 'junction');
      symlinkSync(root, join(root, 'loop'), 'junction');
    } catch {
      context.skip();
    }
    const result = await run();
    expect(paths(result.files)).toEqual(['in.log']);
    expect(result.problems).toEqual([{ code: 'SYMLINK_SKIPPED', source: 's', file: 'out' }]);
    const forged = { ...result.files[0]!, absPath: join(root, 'out', 'secret.log') };
    await expect(content(forged)).rejects.toMatchObject({ problem: { code: 'SYMLINK_SKIPPED' } });
  });
});
