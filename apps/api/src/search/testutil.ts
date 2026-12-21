import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { searchRequestSchema, settingsSchema, type Entry, type SearchRequestInput, type SettingsInput } from '@tailgrain/shared';
import { SearchService } from './service.ts';
import type { Tuning } from './types.ts';

export const T0 = Date.UTC(2026, 0, 10, 12);
export const never = (): { signal: AbortSignal } => ({ signal: new AbortController().signal });
export const line = (time: number, msg: string, more: object = {}): string =>
  `${JSON.stringify({ time: new Date(time).toISOString(), level: 'info', msg, ...more })}\n`;

export function setup(settings: SettingsInput = {}, tuning: Partial<Tuning> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tailgrain-search-'));
  const parse = (input: SettingsInput) =>
    settingsSchema.parse({ sources: [{ name: 'app', root }], ...input });
  let current = parse(settings);
  const service = new SearchService({ getSettings: () => current, logsRoot: root }, tuning);
  const search = (input: SearchRequestInput = {}) => service.search(searchRequestSchema.parse(input), never());
  return {
    root, service, search,
    path: (name: string) => join(root, name),
    put(name: string, content: string | Buffer) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), content);
    },
    change(input: SettingsInput) {
      current = parse(input);
      service.reload();
    },
    /** All pages; also counts them. */
    async all(input: SearchRequestInput = {}): Promise<{ entries: Entry[]; pages: number; timeouts: number }> {
      const entries: Entry[] = [];
      let cursor: string | null = null;
      let timeouts = 0;
      for (let pages = 1; ; pages++) {
        const page = await search({ ...input, cursor });
        entries.push(...page.entries);
        if (page.timedOut) timeouts++;
        cursor = page.cursor;
        if (!cursor) return { entries, pages, timeouts };
        if (pages > 5000) throw new Error('endless paging');
      }
    },
    async close() {
      await service.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}
export type Setup = ReturnType<typeof setup>;

/** Longest time the event loop was blocked while `work` ran. */
export async function blockedDuring<T>(work: () => Promise<T>): Promise<{ result: T; blocked: number }> {
  let last = performance.now();
  let blocked = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    blocked = Math.max(blocked, now - last - 10);
    last = now;
  }, 10);
  try {
    return { result: await work(), blocked };
  } finally {
    clearInterval(timer);
  }
}

export async function until(check: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
