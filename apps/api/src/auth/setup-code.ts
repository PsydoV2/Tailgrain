import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

// No 0/O and 1/I, which are easy to confuse when typing from a log.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateSetupCode(): string {
  const group = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `${group()}-${group()}-${group()}`;
}

const digest = (code: string) => createHash('sha256').update(code.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest();

export const sameCode = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b));
