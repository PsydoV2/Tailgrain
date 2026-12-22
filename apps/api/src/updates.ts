// Asks GitHub once a day for the latest release. This is the only outgoing
// connection of Tailgrain; it carries no data and can be switched off.

import type { UpdateInfo } from '@tailgrain/shared';

const REPO = 'PsydoV2/Tailgrain';
const LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
const DAY = 86_400_000;
const HOUR = 3_600_000;

type Version = [number, number, number];

/** Only plain releases; a pre-release or a development build is no version here. */
export function parseVersion(text: string): Version | null {
  const match = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function isNewer(candidate: Version, current: Version): boolean {
  for (let i = 0; i < 3; i++) if (candidate[i] !== current[i]) return candidate[i]! > current[i]!;
  return false;
}

export class UpdateCheck {
  private readonly current: Version | null;
  private readonly version: string;
  private readonly enabled: () => boolean;
  private readonly fetch: typeof globalThis.fetch;
  private latest: Version | null = null;
  private nextAt = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(opts: { version: string; enabled: () => boolean; fetch?: typeof globalThis.fetch }) {
    this.version = opts.version;
    this.current = parseVersion(opts.version);
    this.enabled = opts.enabled;
    this.fetch = opts.fetch ?? globalThis.fetch;
  }

  start(): void {
    if (!this.current) return;
    void this.check();
    // Short steps, so that switching the check on takes effect without a restart.
    this.timer = setInterval(() => void this.check(), 60_000);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async check(now = Date.now()): Promise<void> {
    if (!this.current || !this.enabled() || now < this.nextAt) return;
    this.nextAt = now + HOUR;
    try {
      const response = await this.fetch(LATEST, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'tailgrain' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return;
      const body = await response.json() as { tag_name?: unknown };
      this.latest = parseVersion(String(body.tag_name)) ?? this.latest;
      this.nextAt = now + DAY;
    } catch {
      // Offline servers are normal and no reason for a message; try again later.
    }
  }

  available(): UpdateInfo | null {
    if (!this.current || !this.latest || !this.enabled() || !isNewer(this.latest, this.current)) return null;
    const version = this.latest.join('.');
    return { version, current: this.version, url: `https://github.com/${REPO}/releases/tag/v${version}` };
  }
}
