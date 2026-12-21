// One worker for all live streams.
import { parentPort, workerData } from 'node:worker_threads';
import { createEnv } from './file.ts';
import { LiveEngine } from './live.ts';
import { BEAT, RUNNING, type LiveCommand, type LiveReply, type WorkerData } from './types.ts';

const data = workerData as WorkerData;
const control = new Int32Array(data.control);
const send = (message: LiveReply): void => parentPort!.postMessage(message);
const tick = (): void => void Atomics.add(control, BEAT, 1);
setInterval(tick, 100);

let engine: LiveEngine | null = null;

async function loop(current: LiveEngine): Promise<void> {
  for (;;) {
    await current.round();
    await new Promise((resolve) => setTimeout(resolve, data.tuning.livePollMs));
  }
}

parentPort!.on('message', (command: LiveCommand) => {
  if (command.type === 'start') {
    const env = createEnv({
      settings: command.settings, logsRoot: data.logsRoot, tuning: data.tuning, tick, signal: new AbortController().signal,
    });
    engine = new LiveEngine(env, {
      entries: (batches, positions) => send({ type: 'entries', batches, positions }),
      announce: (running) => void Atomics.store(control, RUNNING, running),
    }, command.suspended, command.positions);
    // An error ends the worker; the service starts a new one.
    void loop(engine);
  } else if (command.type === 'subscribe') engine?.subscribe(command.id, command.filter);
  else engine?.unsubscribe(command.id);
});
send({ type: 'ready' });
