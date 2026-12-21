import { createHash } from 'node:crypto';

export const HEAD_BYTES = 8192;
export const FINGERPRINT_BYTES = 1024;

export type FileKind = 'plain' | 'gz' | 'zip' | 'tar' | 'tar.gz';

export function fingerprintOf(head: Buffer): string {
  const bytes = head.subarray(0, FINGERPRINT_BYTES);
  return `${bytes.length}:${createHash('sha1').update(bytes).digest('hex').slice(0, 24)}`;
}

export const isGzip = (head: Buffer): boolean => head[0] === 0x1f && head[1] === 0x8b;
export const isTar = (head: Buffer): boolean => head.toString('latin1', 257, 262) === 'ustar';
export const isZip = (head: Buffer): boolean =>
  head[0] === 0x50 && head[1] === 0x4b && ((head[2] === 3 && head[3] === 4) || (head[2] === 5 && head[3] === 6));

export function isBinary(head: Buffer): boolean {
  if ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)) return false;
  let control = 0;
  for (const byte of head) {
    if (byte === 0) return true;
    // tab, LF, FF, CR and ESC (ANSI colors) are normal in logs
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13 && byte !== 27) control++;
  }
  return control > head.length / 10;
}
