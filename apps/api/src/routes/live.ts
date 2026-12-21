// Live mode: POST stores the filter, GET streams it as Server-Sent Events.

import { randomBytes } from 'node:crypto';
import { liveRequestSchema, type LiveEvents, type SearchFilter } from '@tailgrain/shared';
import type { FastifyInstance } from 'fastify';
import { AppError, notFound } from '../lib/errors.ts';
import { sessionKey, type Deps } from './context.ts';

const IDLE_MS = 60_000;
const HEARTBEAT_MS = 15_000;
const MAX_STREAMS = 10;
export const BUFFER_BYTES = 1_048_576;

export interface Sink {
  readonly writableLength: number;
  write(chunk: string): unknown;
}

/** A slow client must not fill the memory: entries are dropped and counted. */
export class SseWriter {
  private skipped = 0;
  private readonly sink: Sink;
  private readonly limit: number;

  constructor(sink: Sink, limit = BUFFER_BYTES) {
    this.sink = sink;
    this.limit = limit;
  }

  send<K extends keyof LiveEvents>(event: K, data: LiveEvents[K]): void {
    const count = event === 'entries' ? (data as LiveEvents['entries']).entries.length
      : event === 'skipped' ? (data as LiveEvents['skipped']).count : 0;
    if (this.sink.writableLength > this.limit) {
      this.skipped += count;
      return;
    }
    this.flushSkipped();
    this.sink.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  heartbeat(): void {
    if (this.sink.writableLength > this.limit) return;
    this.flushSkipped();
    this.sink.write(': ping\n\n');
  }

  private flushSkipped(): void {
    if (!this.skipped) return;
    this.sink.write(`event: skipped\ndata: ${JSON.stringify({ count: this.skipped })}\n\n`);
    this.skipped = 0;
  }
}

interface Stream {
  owner: string;
  filter: SearchFilter;
  idle: NodeJS.Timeout | null;
  close: (() => void) | null;
}

export function registerLiveRoutes(app: FastifyInstance, deps: Deps): void {
  const { auth, search } = deps;
  const streams = new Map<string, Stream>();

  const drop = (id: string) => {
    const stream = streams.get(id);
    if (!stream) return;
    streams.delete(id);
    stream.close?.();
    if (stream.idle) clearTimeout(stream.idle);
  };
  const expireLater = (id: string, stream: Stream) => {
    stream.idle = setTimeout(() => drop(id), IDLE_MS);
    stream.idle.unref();
  };
  const unsubscribe = auth.sessions.onEnd((session) => {
    for (const [id, stream] of streams) if (stream.owner === session) drop(id);
  });

  app.addHook('preClose', async () => {
    unsubscribe();
    for (const id of [...streams.keys()]) drop(id);
  });

  app.post('/live', async (request) => {
    const filter = liveRequestSchema.parse(request.body);
    const owner = sessionKey(deps, request);
    let count = 0;
    for (const stream of streams.values()) if (stream.owner === owner) count++;
    if (count >= MAX_STREAMS) throw new AppError(429, 'TOO_MANY_STREAMS', 'Too many live streams');
    const id = randomBytes(24).toString('base64url');
    const stream: Stream = { owner, filter, idle: null, close: null };
    streams.set(id, stream);
    expireLater(id, stream);
    return { stream: id };
  });

  app.get<{ Params: { stream: string } }>('/live/:stream', { exposeHeadRoute: false }, async (request, reply) => {
    const id = request.params.stream;
    const stream = streams.get(id);
    if (!stream || stream.owner !== sessionKey(deps, request)) throw notFound('Unknown stream');
    stream.close?.();

    const raw = reply.raw;
    const writer = new SseWriter(raw);
    // Subscribe before the headers go out, so that errors are HTTP errors.
    let ready = false;
    const early: (() => void)[] = [];
    const stop = search.subscribe(stream.filter, (event, data) => {
      if (ready) writer.send(event, data);
      else if (early.length < 100) early.push(() => writer.send(event, data));
    });

    reply.hijack();
    raw.writeHead(200, {
      ...(reply.getHeaders() as Record<string, string>),
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    });
    raw.write(': connected\n\n');
    ready = true;
    for (const send of early) send();

    if (stream.idle) clearTimeout(stream.idle);
    stream.idle = null;
    const heartbeat = setInterval(() => {
      if (auth.enabled && (auth.sessions.expiresAt(stream.owner) === null || !auth.current(auth.sessions.credentialsOf(stream.owner)))) drop(id);
      else writer.heartbeat();
    }, HEARTBEAT_MS);
    const expires = auth.enabled ? auth.sessions.expiresAt(stream.owner) : null;
    const expiry = expires === null ? null : setTimeout(() => drop(id), expires - Date.now());

    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      if (expiry) clearTimeout(expiry);
      stop();
      stream.close = null;
      if (streams.get(id) === stream) expireLater(id, stream);
      raw.end();
    };
    stream.close = close;
    raw.once('close', close);
    return reply;
  });
}
