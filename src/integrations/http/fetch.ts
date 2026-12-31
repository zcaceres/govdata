import { DEFAULT_TIMEOUT_MS, type HttpRequest, type HttpResponse } from '../../query/nouns.ts';
import type { FetchHttp, TransportFailure } from '../../query/ports.ts';
import { err, ok, type Result } from '../../shared/types.ts';

const MAX_TIMEOUT_MS = 2_147_483_647;

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type CreateFetchHttpOptions = {
  readonly fetch?: FetchLike;
  /** Fallback timeout in ms used only when a direct `HttpRequest` omits `timeoutMs` (defaults to `DEFAULT_TIMEOUT_MS`). */
  readonly defaultTimeoutMs?: number;
};

const isTimeoutError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  return error.name === 'TimeoutError' || error.name === 'AbortError';
};

const formatNetworkMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message !== '' ? error.message : error.name;
  }
  try {
    return String(error);
  } catch {
    return 'unknown network error';
  }
};

const collectLowercaseHeaders = (headers: Headers): Readonly<Record<string, string>> => {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    result[key.toLowerCase()] = value;
  });
  return result;
};

/**
 * Shared real `FetchHttp` port adapter targeting Node 22+ and Bun via native `fetch` and `AbortSignal.timeout`
 * (D8, D9, D13).
 */
export const createFetchHttp = (options?: CreateFetchHttpOptions): FetchHttp => {
  const fetchFn: FetchLike = options?.fetch ?? globalThis.fetch;
  const fallbackTimeoutMs = options?.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;

  return async (request: HttpRequest): Promise<Result<HttpResponse, TransportFailure>> => {
    const timeoutMs = request.timeoutMs ?? fallbackTimeoutMs;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
      return err({ reason: 'network', message: `invalid timeoutMs: ${String(timeoutMs)}` });
    }

    try {
      const init: RequestInit = {
        method: request.method,
        signal: AbortSignal.timeout(timeoutMs),
        ...(request.headers !== undefined ? { headers: { ...request.headers } } : {}),
        ...(request.body !== undefined ? { body: request.body } : {}),
      };

      const response = await fetchFn(request.url, init);
      const body = await response.text();
      return ok({
        status: response.status,
        body,
        headers: collectLowercaseHeaders(response.headers),
      });
    } catch (error: unknown) {
      if (isTimeoutError(error)) {
        return err({ reason: 'timeout', message: 'request timed out' });
      }
      return err({ reason: 'network', message: formatNetworkMessage(error) });
    }
  };
};
