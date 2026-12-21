import {
  entryRequestSchema, relatedRequestSchema, searchRequestSchema, type SearchResponse, type SearchStreamLine,
} from '@tailgrain/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { CallOptions } from '../contracts.ts';
import { AppError } from '../lib/errors.ts';
import type { Deps } from './context.ts';

const PROGRESS_MS = 200;

function abortOnClose(reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  reply.raw.once('close', () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  return controller.signal;
}

/** NDJSON; errors before the first line stay ordinary HTTP errors. */
async function stream(
  request: FastifyRequest,
  reply: FastifyReply,
  run: (opts: CallOptions) => Promise<SearchResponse>,
): Promise<FastifyReply> {
  const signal = abortOnClose(reply);
  let started = false;
  let last = 0;
  const write = (line: SearchStreamLine) => {
    if (signal.aborted) return;
    if (!started) {
      started = true;
      reply.hijack();
      reply.raw.writeHead(200, {
        ...(reply.getHeaders() as Record<string, string>),
        'content-type': 'application/x-ndjson; charset=utf-8',
        'x-accel-buffering': 'no',
      });
    }
    reply.raw.write(`${JSON.stringify(line)}\n`);
  };
  try {
    const result = await run({
      signal,
      onProgress: (progress) => {
        if (Date.now() - last < PROGRESS_MS) return;
        last = Date.now();
        write({ type: 'progress', progress });
      },
    });
    write({ type: 'result', result });
  } catch (error) {
    if (!started) throw error;
    const known = error instanceof AppError;
    if (!known && !signal.aborted) request.log.error(error);
    write({
      type: 'error',
      error: known
        ? { code: error.code, message: error.message }
        : { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
  }
  if (started) reply.raw.end();
  return reply;
}

export function registerSearchRoutes(app: FastifyInstance, { search }: Deps): void {
  app.post('/search', (request, reply) => {
    const body = searchRequestSchema.parse(request.body);
    return stream(request, reply, (opts) => search.search(body, opts));
  });
  app.post('/related', (request, reply) => {
    const body = relatedRequestSchema.parse(request.body);
    return stream(request, reply, (opts) => search.related(body, opts));
  });
  app.post('/entry', async (request, reply) =>
    search.entry(entryRequestSchema.parse(request.body), { signal: abortOnClose(reply) }));
  app.get('/meta', async () => search.meta());
  app.get('/sources', async () => search.sources());
}
