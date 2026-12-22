import {
  loginRequestSchema, passwordRequestSchema, setupRequestSchema, timezoneSchema, type SessionInfo,
} from '@tailgrain/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../lib/errors.ts';
import type { Deps } from './context.ts';
import { collectWarnings } from './warnings.ts';

export function registerAuthRoutes(app: FastifyInstance, deps: Deps): void {
  const { auth, store } = deps;

  const info = (request: FastifyRequest): SessionInfo => {
    const username = auth.enabled && auth.current(request.session.credentials)
      ? (request.session.username ?? null)
      : null;
    const authenticated = !auth.enabled || username !== null;
    return {
      setupRequired: auth.setupRequired(),
      authenticated,
      username,
      authDisabled: !auth.enabled,
      language: store.get().general.language,
      warnings: authenticated ? collectWarnings(deps, request) : [],
      update: authenticated ? (deps.updates?.available() ?? null) : null,
    };
  };

  const signIn = async (request: FastifyRequest, username: string, credentials: string) => {
    await request.session.regenerate();
    request.session.username = username;
    request.session.credentials = credentials;
  };

  /** Runs a password check under the throttle. */
  const throttled = async (request: FastifyRequest, reply: FastifyReply, check: () => Promise<string | null>) => {
    const attempt = await auth.throttle.begin(request.client.ip, !request.client.unknownProxy);
    if ('retryAfter' in attempt) {
      reply.header('retry-after', attempt.retryAfter);
      throw new AppError(429, 'RATE_LIMITED', 'Too many failed attempts, try again later');
    }
    try {
      if (attempt.delayMs) await auth.sleep(attempt.delayMs);
      const digest = await check();
      if (digest) attempt.succeed();
      else attempt.fail();
      return digest;
    } finally {
      attempt.release();
    }
  };

  const assertEnabled = () => {
    if (!auth.enabled) throw new AppError(409, 'AUTH_DISABLED', 'Login is disabled');
  };

  app.get('/session', async (request) => info(request));

  // Reachable without login, so a slow body must not hold much memory.
  const bodyLimit = 8192;

  app.post('/setup', { bodyLimit, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request) => {
    assertEnabled();
    const body = setupRequestSchema.parse(request.body);
    if (body.step === 'check') {
      auth.checkCode(body.code);
      return { ok: true };
    }
    if (body.timezone !== undefined) timezoneSchema.parse(body.timezone);
    const digest = await auth.finishSetup(body.code, body.username, body.password);
    const current = store.response();
    const general = {
      ...current.settings.general,
      timezone: body.timezone ?? current.settings.general.timezone,
      language: body.language ?? current.settings.general.language,
    };
    if (general.timezone !== current.settings.general.timezone || general.language !== current.settings.general.language) {
      try {
        store.save({ ...current.settings, general }, current.revision);
      } catch (error) {
        // The account exists; a read-only settings file must not fail the setup.
        request.log.warn(`setup could not save settings: ${(error as Error).message}`);
      }
    }
    await signIn(request, body.username, digest);
    return info(request);
  });

  app.post('/login', { bodyLimit }, async (request, reply) => {
    assertEnabled();
    const body = loginRequestSchema.parse(request.body);
    const digest = await throttled(request, reply, () => auth.login(body.username, body.password));
    if (!digest) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Wrong user name or password');
    }
    await signIn(request, body.username, digest);
    return info(request);
  });

  app.post('/logout', { bodyLimit }, async (request) => {
    if (auth.enabled) await request.session.destroy();
    return { ok: true };
  });

  app.post('/password', { bodyLimit }, async (request, reply) => {
    assertEnabled();
    if (auth.managed) throw new AppError(409, 'PASSWORD_MANAGED', 'The password comes from a file');
    const body = passwordRequestSchema.parse(request.body);
    const username = request.session.username!;
    const verified = await throttled(request, reply, () => auth.login(username, body.current));
    if (!verified) {
      throw new AppError(403, 'WRONG_PASSWORD', 'The current password is not correct');
    }
    request.session.credentials = await auth.changePassword(body.next, verified);
    auth.sessions.destroyAll(request.session.sessionStoreId);
    return { ok: true };
  });
}
