import type { FastifyRequest } from 'fastify';
import type { ClientInfo } from '../auth/client-ip.ts';
import type { Auth } from '../auth/auth.ts';
import type { Config } from '../config.ts';
import type { SearchApi } from '../contracts.ts';
import type { SettingsStore } from '../settings/store.ts';
import type { UpdateCheck } from '../updates.ts';

export interface Deps {
  config: Config;
  store: SettingsStore;
  auth: Auth;
  search: SearchApi;
  updates?: UpdateCheck;
}

declare module 'fastify' {
  interface FastifyRequest {
    client: ClientInfo;
  }
}

/** Key for things bound to a session; without auth there is none, so the IP. */
export function sessionKey(deps: Deps, request: FastifyRequest): string {
  return deps.auth.enabled ? request.session.sessionStoreId : `anonymous:${request.client.ip}`;
}
