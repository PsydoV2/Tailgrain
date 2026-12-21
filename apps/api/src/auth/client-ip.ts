// Own X-Forwarded-For evaluation (KONZEPT.md 10): only trusted proxies count.

import { BlockList, isIP } from 'node:net';

function parseEntry(entry: string): { address: string; prefix: number; type: 'ipv4' | 'ipv6' } | null {
  const [address = '', prefix, extra] = entry.split('/');
  const family = isIP(address);
  if (!family || extra !== undefined || address.includes('%')) return null;
  const max = family === 4 ? 32 : 128;
  const bits = prefix === undefined ? max : /^\d{1,3}$/.test(prefix) ? Number(prefix) : -1;
  return bits >= 0 && bits <= max ? { address, prefix: bits, type: family === 4 ? 'ipv4' : 'ipv6' } : null;
}

export const isProxyEntry = (entry: string): boolean => parseEntry(entry) !== null;

function blockList(entries: string[]): BlockList {
  const list = new BlockList();
  for (const entry of entries) {
    const parsed = parseEntry(entry);
    if (parsed) list.addSubnet(parsed.address, parsed.prefix, parsed.type);
  }
  return list;
}

const PRIVATE = blockList([
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16', '100.64.0.0/10',
  '::1', 'fc00::/7', 'fe80::/10',
]);

/** Strips port, brackets, zone and the IPv4-mapped prefix; null if no IP. */
export function normalizeIp(value: string): string | null {
  let ip = value.trim();
  ip = /^\[([^\]]+)\](:\d+)?$/.exec(ip)?.[1] ?? /^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(ip)?.[1] ?? ip;
  ip = ip.split('%')[0]!.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)?.[1];
  if (mapped) ip = mapped;
  return isIP(ip) ? ip : null;
}

const contains = (list: BlockList, ip: string) => list.check(ip, isIP(ip) === 4 ? 'ipv4' : 'ipv6');

export interface ClientInfo {
  ip: string;
  /** The request came through a trusted proxy. */
  viaTrusted: boolean;
  /** Private address which sends X-Forwarded-For but is not listed. */
  unknownProxy: string | null;
}

export function clientInfo(
  remoteAddress: string | undefined,
  forwardedFor: string | string[] | undefined,
  trustedProxies: string[],
): ClientInfo {
  const remote = normalizeIp(remoteAddress ?? '') ?? '0.0.0.0';
  const trusted = blockList(trustedProxies);
  const chain = (Array.isArray(forwardedFor) ? forwardedFor.join(',') : (forwardedFor ?? ''))
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (!contains(trusted, remote)) {
    const unknownProxy = chain.length && contains(PRIVATE, remote) ? remote : null;
    return { ip: remote, viaTrusted: false, unknownProxy };
  }
  let ip = remote;
  for (let i = chain.length - 1; i >= 0; i--) {
    const hop = normalizeIp(chain[i]!);
    if (!hop) break;
    ip = hop;
    if (!contains(trusted, hop)) break;
  }
  return { ip, viaTrusted: true, unknownProxy: null };
}
