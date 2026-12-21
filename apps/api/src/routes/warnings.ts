import path from 'node:path';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import type { Warning } from '@tailgrain/shared';
import type { FastifyRequest } from 'fastify';
import type { Deps } from './context.ts';

/** In a container (overlay root) data outside of a mount is lost on recreate. */
export function isPersistent(mountinfo: string, dataDir: string): boolean {
  let overlayRoot = false;
  let mounted = false;
  for (const line of mountinfo.split('\n')) {
    const [fields = '', fs = ''] = line.split(' - ');
    const mountPoint = fields.split(' ')[4]?.replace(/\\040/g, ' ');
    if (mountPoint === '/') overlayRoot = fs.startsWith('overlay ');
    else if (mountPoint && (dataDir === mountPoint || dataDir.startsWith(`${mountPoint}/`))) mounted = true;
  }
  return !overlayRoot || mounted;
}

function writable(dir: string): boolean {
  // A missing directory is created on first write, so ask its parent.
  let current = dir;
  while (!existsSync(current) && path.dirname(current) !== current) current = path.dirname(current);
  try {
    accessSync(path.join(current, '.'), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function collectWarnings(deps: Deps, request: FastifyRequest): Warning[] {
  const { auth, config, store } = deps;
  const out: Warning[] = [];
  if (!auth.enabled) out.push({ code: 'AUTH_DISABLED' });
  // Browsers treat loopback as secure, nothing leaves the machine.
  if (request.protocol !== 'https' && !LOOPBACK.has(request.hostname)) out.push({ code: 'INSECURE_HTTP' });
  const proxy = auth.unknownProxy;
  if (proxy && !store.get().general.trusted_proxies.includes(proxy)) out.push({ code: 'UNKNOWN_PROXY', detail: proxy });
  if (process.platform === 'linux') {
    try {
      if (!isPersistent(readFileSync('/proc/self/mountinfo', 'utf8'), config.dataDir)) {
        out.push({ code: 'DATA_NOT_PERSISTENT', detail: config.dataDir });
      }
    } catch {
      // No procfs: nothing to say.
    }
  }
  if (!writable(config.dataDir)) {
    const owner = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
    out.push({ code: 'DATA_NOT_WRITABLE', detail: `chown -R ${owner} ${config.dataDir}` });
  }
  return [...out, ...store.warnings()];
}
