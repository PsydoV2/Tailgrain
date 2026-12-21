import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const MAC_BYTES = 16;

/** Opaque tokens which only this process can create. */
export class Signer {
  private readonly key = randomBytes(32);

  private mac(kind: string, body: Buffer): Buffer {
    return createHmac('sha256', this.key).update(kind).update('\0').update(body).digest().subarray(0, MAC_BYTES);
  }

  sign(kind: string, value: unknown): string {
    const body = Buffer.from(JSON.stringify(value));
    return Buffer.concat([this.mac(kind, body), body]).toString('base64url');
  }

  /** null if the token is not ours. */
  verify<T>(kind: string, token: string): T | null {
    if (!/^[\w-]+$/.test(token)) return null;
    const data = Buffer.from(token, 'base64url');
    if (data.length <= MAC_BYTES) return null;
    const body = data.subarray(MAC_BYTES);
    if (!timingSafeEqual(data.subarray(0, MAC_BYTES), this.mac(kind, body))) return null;
    return JSON.parse(body.toString()) as T;
  }
}
