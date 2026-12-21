// Low-level access: verified opening and streaming through compression and archives.
import { constants } from 'node:fs';
import { open, readlink, realpath, stat, type FileHandle } from 'node:fs/promises';
import { sep } from 'node:path';
import { Readable, pipeline } from 'node:stream';
import { createGunzip } from 'node:zlib';
import tar from 'tar-stream';
import yauzl from 'yauzl';

export const CHUNK_BYTES = 262_144;

export class OutsideRootError extends Error {}

export function inside(root: string, path: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** Opens first and checks afterwards, so that a swapped symlink cannot lead outside. */
export async function openVerified(path: string, rootReal: string): Promise<FileHandle> {
  // O_NONBLOCK: a FIFO must not hang the open call.
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile()) throw new OutsideRootError('not a regular file');
    let real: string;
    if (process.platform === 'linux') {
      real = await readlink(`/proc/self/fd/${handle.fd}`);
    } else {
      real = await realpath(path);
      const named = await stat(real, { bigint: true });
      if (named.dev !== opened.dev || named.ino !== opened.ino) throw new OutsideRootError('file was replaced');
    }
    if (!inside(rootReal, real)) throw new OutsideRootError('outside of the source root');
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** Ends early without an error if the file is truncated meanwhile. */
export async function* fileChunks(
  handle: FileHandle, start = 0, end = Infinity, signal?: AbortSignal,
): AsyncGenerator<Buffer> {
  let position = start;
  // Start small: most callers only need the head of a file.
  let size = end - start < CHUNK_BYTES ? Math.max(end - start, 1) : CHUNK_BYTES;
  while (position < end) {
    signal?.throwIfAborted();
    const buffer = Buffer.allocUnsafe(Math.min(size, end - position));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) return;
    position += bytesRead;
    yield buffer.subarray(0, bytesRead);
    size = CHUNK_BYTES;
  }
}

const noop = (): void => {};

export function gunzip(source: AsyncIterable<Buffer>): AsyncIterable<Buffer> {
  const out = createGunzip({ chunkSize: CHUNK_BYTES });
  pipeline(Readable.from(source), out, noop); // errors surface through iteration
  return out;
}

export async function readHead(source: AsyncIterable<Buffer>, bytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of source) {
    chunks.push(chunk);
    length += chunk.length;
    if (length >= bytes) break;
  }
  return Buffer.concat(chunks).subarray(0, bytes);
}

export interface Member {
  /** Normalized with `/`; null = absolute or `..` name, must not be used. */
  name: string | null;
  rawName: string;
  size: number;
  mtimeMs: number;
  encrypted: boolean;
  /** Only valid until the next member is requested. */
  stream(): Promise<AsyncIterable<Buffer>>;
}

export function safeName(raw: string): string | null {
  const name = raw.replaceAll('\\', '/');
  if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.includes('\0')) return null;
  const parts = name.split('/').filter((p) => p !== '' && p !== '.');
  return parts.length === 0 || parts.includes('..') ? null : parts.join('/');
}

/** Regular files of a tar or tar.gz in archive order. */
async function* tarMembers(handle: FileHandle, compressed: boolean, signal?: AbortSignal): AsyncGenerator<Member> {
  const extract = tar.extract();
  const source = Readable.from(fileChunks(handle, 0, Infinity, signal));
  if (compressed) pipeline(source, createGunzip({ chunkSize: CHUNK_BYTES }), extract, noop);
  else pipeline(source, extract, noop);
  try {
    for await (const entry of extract) {
      signal?.throwIfAborted();
      const { header } = entry;
      if (header.type === 'file' || header.type === 'contiguous-file') {
        yield {
          name: safeName(header.name),
          rawName: header.name,
          size: header.size ?? 0,
          mtimeMs: header.mtime?.getTime() ?? 0,
          encrypted: false,
          stream: async () => entry as AsyncIterable<Buffer>,
        };
      }
      // Skips whatever the consumer left unread.
      if (!entry.destroyed && !(entry as unknown as Readable).readableEnded) {
        entry.resume();
        await new Promise<void>((resolve, reject) => {
          entry.once('end', resolve).once('error', reject).once('close', resolve);
        });
      }
    }
  } finally {
    extract.destroy();
    source.destroy();
  }
}

class HandleReader extends yauzl.RandomAccessReader {
  private readonly handle: FileHandle;

  constructor(handle: FileHandle) {
    super();
    this.handle = handle;
  }

  override _readStreamForRange(start: number, end: number): Readable {
    return Readable.from(fileChunks(this.handle, start, end), { objectMode: false });
  }
}

async function* zipMembers(handle: FileHandle, signal?: AbortSignal): AsyncGenerator<Member> {
  const { size } = await handle.stat();
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    // Names are validated here: yauzl would reject the whole archive for one bad name.
    const options = { lazyEntries: true, autoClose: false, decodeStrings: false };
    yauzl.fromRandomAccessReader(new HandleReader(handle), size, options, (error, file) =>
      error ? reject(error) : resolve(file));
  });
  let failure: Error | null = null;
  let waiting: ((entry: yauzl.Entry | null) => void) | null = null;
  const settle = (entry: yauzl.Entry | null): void => {
    waiting?.(entry);
    waiting = null;
  };
  zip.on('entry', settle);
  zip.on('end', () => settle(null));
  zip.on('error', (error: Error) => {
    failure = error;
    settle(null);
  });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const entry = await new Promise<yauzl.Entry | null>((resolve) => {
        waiting = resolve;
        zip.readEntry();
      });
      if (failure) throw failure;
      if (!entry) return;
      const rawName = (entry.fileName as unknown as Buffer).toString('utf8');
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (rawName.endsWith('/') || rawName.endsWith('\\') || (mode !== 0 && mode !== 0o100000)) continue;
      yield {
        name: safeName(rawName),
        rawName,
        size: entry.uncompressedSize,
        mtimeMs: entry.getLastModDate().getTime(),
        encrypted: (entry.generalPurposeBitFlag & 1) !== 0,
        stream: () => new Promise((resolve, reject) => {
          zip.openReadStream(entry, (error, stream) => (error ? reject(error) : resolve(stream)));
        }),
      };
    }
  } finally {
    zip.close();
  }
}

export function members(
  handle: FileHandle, container: 'zip' | 'tar' | 'tar.gz', signal?: AbortSignal,
): AsyncGenerator<Member> {
  return container === 'zip' ? zipMembers(handle, signal) : tarMembers(handle, container === 'tar.gz', signal);
}
