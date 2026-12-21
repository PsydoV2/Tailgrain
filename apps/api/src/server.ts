// The HTTP server: API and the built React app on one port under the base path.

import path from 'node:path';
import { existsSync, readFileSync, statSync } from 'node:fs';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { LogController, type FastifyInstance, type FastifyRequest } from 'fastify';
import { clientInfo } from './auth/client-ip.ts';
import { registerSessions } from './auth/session.ts';
import { AppError, NOT_FOUND_BODY, registerErrorHandler, unauthorized } from './lib/errors.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import type { Deps } from './routes/context.ts';
import { registerLiveRoutes } from './routes/live.ts';
import { registerSearchRoutes } from './routes/search.ts';
import { registerSettingsRoutes } from './routes/settings.ts';

export type ServerOptions = Deps & { logger?: boolean };

const PUBLIC_API = new Set(['api/setup', 'api/login', 'api/session']);

export interface RouteEntry { method: string; url: string }

declare module 'fastify' {
  interface FastifyInstance {
    /** Every registered route; the tests check each one for its guard. */
    routeList: RouteEntry[];
  }
}

function assertOrigin(request: FastifyRequest, publicUrl: string): void {
  const origin = request.headers.origin;
  // Browsers always send it with a POST; without it this is a script.
  if (origin === undefined) return;
  let ok = false;
  try {
    ok = publicUrl
      ? new URL(origin).origin === new URL(publicUrl).origin
      : new URL(origin).host === request.headers.host?.toLowerCase();
  } catch {
    // "null" and other non-URLs stay rejected.
  }
  if (!ok) throw new AppError(403, 'FORBIDDEN_ORIGIN', 'Request origin is not allowed');
}

export async function buildServer(opts: ServerOptions): Promise<FastifyInstance> {
  const deps: Deps = opts;
  const { config, store, auth, search } = deps;
  const base = config.basePath;

  const app = Fastify({
    logger: opts.logger ?? false,
    // The default request log contains the URL with its query string.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1_048_576,
    // Only for receiving a request: running responses (SSE, NDJSON) are not cut off.
    requestTimeout: 30_000,
  });
  app.server.maxConnections = 1000;
  registerErrorHandler(app);
  app.decorateRequest('client', null as never);
  const routeList: RouteEntry[] = [];
  app.decorate('routeList', routeList);
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) routeList.push({ method, url: route.url });
  });

  app.addHook('onRequest', async (request) => {
    const trusted = store.get().general.trusted_proxies;
    request.client = clientInfo(request.socket.remoteAddress, request.headers['x-forwarded-for'], trusted);
    if (request.client.unknownProxy) auth.unknownProxy = request.client.unknownProxy;
    const forwarded = String(request.headers['x-forwarded-proto'] ?? '').split(',').at(-1)?.trim();
    const https = 'encrypted' in request.socket
      || (request.client.viaTrusted && forwarded === 'https')
      || store.get().general.public_url.startsWith('https:');
    // Fastify's own getter does not know the trusted proxies; the session
    // plugin reads this to decide about `Secure`.
    Object.defineProperty(request, 'protocol', { value: https ? 'https' : 'http' });
  });

  app.addHook('onResponse', async (request, reply) => {
    // The route pattern, never the URL: no query strings or ids in the log.
    request.log.info(
      `${request.method} ${request.routeOptions.url ?? '(unmatched)'} ${reply.statusCode} ${Math.round(reply.elapsedTime)}ms`,
    );
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'"],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        formAction: ["'self'"],
        // Not 'none': the injected <base> carries the base path.
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
    frameguard: { action: 'deny' },
    // Plain HTTP in a home network must keep working.
    hsts: false,
  });

  await app.register(rateLimit, {
    max: 1200,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.client.ip,
    allowList: (request) => !request.routeOptions.url?.startsWith(`${base}api/`),
  });

  await registerSessions(app, auth.sessions, base);

  app.addHook('onRequest', async (request, reply) => {
    const route = request.routeOptions.url;
    const isApi = route?.startsWith(`${base}api/`) ?? false;
    if (isApi) reply.header('cache-control', 'no-store');
    if (request.method !== 'GET' && request.method !== 'HEAD') assertOrigin(request, store.get().general.public_url);
    // Otherwise the body of an unknown URL is buffered up to the limit, without login.
    if (request.is404) return reply.status(404).send(NOT_FOUND_BODY);
    if (!isApi || !auth.enabled || PUBLIC_API.has(route!.slice(base.length))) return;
    if (!request.session.username || !auth.current(request.session.credentials)) throw unauthorized();
  });

  store.onChange(() => search.reload());

  app.get(`${base}healthz`, async () => 'ok');

  await app.register(async (api) => {
    registerAuthRoutes(api, deps);
    registerSearchRoutes(api, deps);
    registerSettingsRoutes(api, deps);
    registerLiveRoutes(api, deps);
  }, { prefix: `${base}api` });

  await registerWeb(app, config.webDir, base);
  return app;
}

async function registerWeb(app: FastifyInstance, webDir: string, base: string): Promise<void> {
  app.setNotFoundHandler((_request, reply) => reply.status(404).send(NOT_FOUND_BODY));
  const index = path.join(webDir, 'index.html');
  // In development Vite serves the frontend.
  if (!existsSync(index)) return;

  await app.register(fastifyStatic, { root: webDir, serve: false, cacheControl: false });

  const tag = `<base href="${base}">`;
  if (base !== '/') app.get(base.slice(0, -1), async (_request, reply) => reply.redirect(base));

  app.get<{ Params: { '*': string } }>(`${base}*`, async (request, reply) => {
    const rel = request.params['*'];
    if (rel === 'api' || rel.startsWith('api/')) return reply.status(404).send(NOT_FOUND_BODY);
    const target = path.resolve(webDir, rel);
    const isFile = target.startsWith(path.resolve(webDir) + path.sep)
      && target !== index
      && existsSync(target) && statSync(target).isFile();
    if (isFile) {
      reply.header('cache-control', rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      return reply.sendFile(path.relative(webDir, target).replaceAll(path.sep, '/'));
    }
    if (rel.startsWith('assets/')) return reply.status(404).send(NOT_FOUND_BODY);
    const html = readFileSync(index, 'utf8');
    const out = /<base\s[^>]*>/i.test(html)
      ? html.replace(/<base\s[^>]*>/i, tag)
      : html.replace(/<head[^>]*>/i, (head) => `${head}${tag}`);
    return reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(out);
  });
}
