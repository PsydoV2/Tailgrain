import type { ProblemCode } from '@tailgrain/shared';
import type { LogFile, MatchesFingerprint, OpenLogFile } from '../contracts.ts';
import { fingerprintOf } from './detect.ts';
import { OutsideRootError, fileChunks, gunzip, members, openVerified, readHead } from './io.ts';
import { FileProblem } from './problem.ts';

function toProblem(file: LogFile, error: unknown): FileProblem {
  if (error instanceof FileProblem) return error;
  const errno = (error as NodeJS.ErrnoException).code ?? '';
  let code: ProblemCode = 'READ_ERROR';
  if (error instanceof OutsideRootError) code = 'SYMLINK_SKIPPED';
  else if (errno === 'EACCES' || errno === 'EPERM') code = 'NOT_READABLE';
  else if ((file.container !== 'none' || file.compression !== 'none') && !/^E[A-Z]+$/.test(errno)) {
    code = 'ARCHIVE_DAMAGED';
  }
  return new FileProblem({ code, source: file.source, file: file.displayPath }, { cause: error });
}

export const openLogFile: OpenLogFile = async function* (file, opts) {
  const { start = 0, end = Infinity, maxBytes, signal } = opts;
  if (end <= start) return;
  const tooLarge = (): FileProblem =>
    new FileProblem({ code: 'ARCHIVE_TOO_LARGE', source: file.source, file: file.displayPath });
  try {
    signal?.throwIfAborted();
    const handle = await openVerified(file.absPath, file.rootReal);
    try {
      if (file.container === 'none' && file.compression === 'none') {
        yield* fileChunks(handle, start, end, signal);
        return;
      }
      let source: AsyncIterable<Buffer> | null = null;
      let before = 0; // decompressed bytes of preceding members
      if (file.container === 'none') {
        source = gunzip(fileChunks(handle, 0, Infinity, signal));
      } else {
        if (file.member === null) throw new Error('archive member missing');
        const iterator = members(handle, file.container, signal);
        // Not for-await over the whole loop: the member stream has to stay open.
        try {
          for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
            const member = next.value;
            if (member.name === file.member) {
              yield* slice(await member.stream(), before);
              return;
            }
            if (file.container !== 'zip') before += member.size;
            if (before > maxBytes) throw tooLarge();
          }
        } finally {
          await iterator.return(undefined);
        }
        throw new Error('archive member not found');
      }
      yield* slice(source, before);
    } finally {
      await handle.close();
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw toProblem(file, error);
  }

  async function* slice(source: AsyncIterable<Buffer>, before: number): AsyncGenerator<Buffer> {
    let position = 0;
    for await (const chunk of source) {
      signal?.throwIfAborted();
      const from = Math.max(start - position, 0);
      const to = Math.min(end - position, chunk.length);
      position += chunk.length;
      // Checked against the bytes actually needed, so that reading a head of a large file works.
      if (before + Math.min(position, end) > maxBytes) throw tooLarge();
      if (to > from) yield chunk.subarray(from, to);
      if (position >= end) return;
    }
  }
};

export const matchesFingerprint: MatchesFingerprint = async (file, fingerprint) => {
  const length = Number(fingerprint.slice(0, fingerprint.indexOf(':')));
  if (!fingerprint.includes(':') || !Number.isInteger(length)) return false;
  try {
    const head = length === 0
      ? Buffer.alloc(0)
      : await readHead(openLogFile(file, { end: length, maxBytes: Infinity }), length);
    return head.length === length && fingerprintOf(head) === fingerprint;
  } catch (error) {
    if (error instanceof FileProblem) return false;
    throw error;
  }
};
