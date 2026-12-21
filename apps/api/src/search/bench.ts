// node src/search/bench.ts <MB> [json|logback] [directory]
// Synthetic logs, time and peak memory per search. With a directory the logs are kept
// and reused: only then the memory figures are free of leftovers from generating.
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, openSync, closeSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker, isMainThread, workerData } from 'node:worker_threads';
import { searchRequestSchema, settingsSchema, type SearchRequestInput } from '@tailgrain/shared';
import { SearchService } from './service.ts';

const mb = Number(process.argv[2] ?? 100);
const json = process.argv[3] !== 'logback';

function generate(path: string, now: number): void {
  const total = mb * 1024 * 1024;
  const lines = Math.floor(total / (json ? 150 : 110));
  const step = (3 * 86_400_000) / lines; // three days
  const fd = openSync(path, 'w');
  let block = '';
  let written = 0;
  for (let i = 0; written < total; i++) {
    const time = new Date(now - 3 * 86_400_000 + i * step).toISOString();
    const status = i % 5000 === 0 ? 503 : 200;
    const level = i % 50 === 0 ? 'error' : 'info';
    block += json
      ? `{"time":"${time}","level":"${level}","msg":"request completed ${i}","status":${status},"duration":${i % 997},"user":{"id":${i % 1000}},"path":"/api/items/${i}"}\n`
      : `${time} ${level.toUpperCase()} [main] com.example.Service - request completed ${i} status=${status}\n`;
    if (i % 100_000 === 99_999) block += 'needle in a haystack\n';
    if (block.length > 1 << 16) {
      written += writeSync(fd, block);
      block = '';
    }
  }
  closeSync(fd);
}

if (!isMainThread) {
  // In a thread, so that its garbage does not count as memory of the search.
  generate(workerData.path, workerData.now);
  process.exit();
}

const now = Date.now();
const keep = process.argv[4];
const root = keep ? resolve(keep) : mkdtempSync(join(tmpdir(), 'tailgrain-bench-'));
const log = join(root, 'app.log');
mkdirSync(root, { recursive: true });
if (!existsSync(log)) await once(new Worker(new URL(import.meta.url), { workerData: { path: log, now }, argv: process.argv.slice(2) }), 'exit');
const settings = settingsSchema.parse({
  sources: [{ name: 'bench', root }], limits: { search_timeout: '10m' },
});
const service = new SearchService({ getSettings: () => settings, logsRoot: root });
console.log(`before the first search: ${(process.memoryUsage.rss() / 1048576).toFixed(0)} MB RSS`);
let peak = 0;
const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 20);

async function measure(name: string, input: SearchRequestInput): Promise<void> {
  peak = 0;
  const start = performance.now();
  const result = await service.search(searchRequestSchema.parse(input), { signal: new AbortController().signal });
  const seconds = (performance.now() - start) / 1000;
  console.log(`${name.padEnd(28)} ${seconds.toFixed(2)} s  ${(peak / 1048576).toFixed(0)} MB RSS  ` +
    `${result.entries.length} hits  ${(result.stats.bytes / 1048576).toFixed(0)} MB read`);
}

try {
  await measure('warm-up, newest page', {});
  await measure('plain q', { q: 'needle in a haystack' });
  await measure('plain q, no hit', { q: 'does not occur' });
  await measure('regex', { q: 'completed \\d+99999"?.*nothing', regex: true });
  await measure('regex, may span lines', { q: 'completed\\s+\\d+99999\\D+nothing', regex: true });
  await measure('field filter status>=504', { fields: [{ field: 'status', op: '>=', value: '504' }] });
  await measure('field filter user.id=1001', { fields: [{ field: 'user.id', op: '=', value: '1001' }] });
  await measure('last 24 h, newest first', { from: now - 86_400_000 });
  await measure('last 24 h, no hit', { from: now - 86_400_000, q: 'does not occur' });
} finally {
  clearInterval(timer);
  await service.close();
  if (!keep) rmSync(root, { recursive: true, force: true });
}
