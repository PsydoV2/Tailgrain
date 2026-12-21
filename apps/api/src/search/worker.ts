// Runs one job at a time. The main thread watches the beat counter and
// terminates this thread if it stands still.
import { parentPort, workerData } from 'node:worker_threads';
import { AppError } from '../lib/errors.ts';
import { runSearch } from './engine.ts';
import { createEnv, type Env } from './file.ts';
import { clearInfoCache, runMeta, runPreview, runSources } from './info.ts';
import { runEntry } from './lookup.ts';
import { ABORT, BEAT, RUNNING, type JobMessage, type WorkerData, type WorkerReply } from './types.ts';

const data = workerData as WorkerData;
const control = new Int32Array(data.control);
const send = (message: WorkerReply): void => parentPort!.postMessage(message);
const announce = (source: number): void => void Atomics.store(control, RUNNING, source);

let current: AbortController | null = null;
setInterval(() => {
  Atomics.add(control, BEAT, 1);
  if (Atomics.load(control, ABORT)) current?.abort();
}, 100);

let lastFormats = '';

function run({ id, job }: JobMessage, env: Env): Promise<unknown> {
  switch (job.type) {
    case 'search': return runSearch(job.job, env, (progress) => send({ type: 'progress', id, progress }));
    case 'entry': return runEntry(job.ref, job.context, env);
    case 'meta': return runMeta(env, job.skip, announce);
    case 'sources': return runSources(env, job.skip, announce);
    case 'preview': return runPreview(job.req, env);
  }
}

parentPort!.on('message', (message: JobMessage) => {
  const { id, settings, hints } = message;
  const controller = new AbortController();
  current = controller;
  const tick = (): void => {
    Atomics.add(control, BEAT, 1);
    if (Atomics.load(control, ABORT)) {
      controller.abort();
      controller.signal.throwIfAborted();
    }
  };
  void (async () => {
    try {
      const formats = JSON.stringify([settings.formats, settings.sources, settings.general.timezone]);
      if (formats !== lastFormats) clearInfoCache();
      lastFormats = formats;
      const env = createEnv({ settings, logsRoot: data.logsRoot, tuning: data.tuning, signal: controller.signal, tick }, hints);
      const result = await run(message, env);
      send({ type: 'result', id, result, hints: env.learned });
    } catch (error) {
      if (controller.signal.aborted) send({ type: 'error', id, status: 499, code: 'ABORTED', message: 'Aborted' });
      else if (error instanceof AppError) send({ type: 'error', id, status: error.statusCode, code: error.code, message: error.message });
      else send({ type: 'error', id, status: 500, code: 'INTERNAL_ERROR', message: (error as Error).stack ?? String(error) });
    } finally {
      announce(0);
      current = null;
    }
  })();
});
send({ type: 'ready' });
