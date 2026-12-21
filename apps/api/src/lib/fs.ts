import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

/** Temp file + fsync + rename, so a crash never leaves a half written file. */
export function writeFileAtomic(file: string, content: string, mode = 0o644): void {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w', mode);
  try {
    writeFileSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      // Windows: a virus scanner or reader may hold the target for a moment.
      if (attempt < 5 && RETRY_CODES.has(code)) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        continue;
      }
      unlinkSync(tmp);
      // A single bind-mounted file cannot be replaced, only rewritten.
      if (code === 'EBUSY') {
        writeFileSync(file, content);
        return;
      }
      throw error;
    }
  }
}
