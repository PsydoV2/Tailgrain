import type { SearchResponse, SearchProgress, SearchStreamLine } from '@tailgrain/shared';
import { readNdjson } from './ndjson';

export class ApiFailure extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter: number;
  constructor(status: number, code: string, message: string, retryAfter = 0) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** Resolved against <base>, so the app works below a sub path. */
export const apiUrl = (path: string): string => new URL(path.replace(/^\//, ''), document.baseURI).href;

export const UNAUTHORIZED = 'tailgrain:unauthorized';

async function request(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(apiUrl(path), {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
    signal,
  });
  if (res.ok) return res;
  let code = 'HTTP_ERROR';
  let message = `HTTP ${res.status}`;
  try {
    const json = (await res.json()) as { error?: { code?: string; message?: string } };
    code = json.error?.code ?? code;
    message = json.error?.message ?? message;
  } catch {
    // not a JSON error body
  }
  // A failed login is also 401 but must not reset the screen.
  if (res.status === 401 && path !== '/api/login') window.dispatchEvent(new Event(UNAUTHORIZED));
  throw new ApiFailure(res.status, code, message, Number(res.headers.get('retry-after')) || 0);
}

export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await request(path, body, signal);
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function streamSearch(
  path: '/api/search' | '/api/related',
  body: unknown,
  onProgress: (p: SearchProgress) => void,
  signal: AbortSignal,
): Promise<SearchResponse> {
  const res = await request(path, body, signal);
  if (!res.body) throw new ApiFailure(res.status, 'NO_BODY', 'Empty response');
  for await (const line of readNdjson<SearchStreamLine>(res.body)) {
    if (line.type === 'progress') onProgress(line.progress);
    else if (line.type === 'result') return line.result;
    else throw new ApiFailure(res.status, line.error.code, line.error.message);
  }
  throw new ApiFailure(res.status, 'INCOMPLETE', 'The response ended early');
}
