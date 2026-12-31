import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { executeQuery } from '../../query/executor.ts';
import { type DataSource, defineEndpoint } from '../../query/nouns.ts';
import { buildCatalog } from '../../query/verbs.ts';
import { DataSourceName, EndpointName } from '../../shared/types.ts';
import { createFetchHttp, type FetchLike } from './fetch.ts';

describe('createFetchHttp shared real HTTP adapter (DG-13, D8, D13, I3)', () => {
  it('forwards GET and POST method, headers, body, and signal and returns lowercased headers', async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const fakeFetch: FetchLike = async (input, init) => {
      seen.push({ url: String(input), init });
      return new Response(JSON.stringify({ ok: true }), {
        status: 201,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '5' },
      });
    };

    const fetchHttp = createFetchHttp({ fetch: fakeFetch });

    const getResult = await fetchHttp({
      method: 'GET',
      url: 'https://api.doge.gov/savings/grants?per_page=1',
      headers: { Accept: 'application/json' },
    });
    expect(getResult).toEqual({
      ok: true,
      value: {
        status: 201,
        body: '{"ok":true}',
        headers: { 'content-type': 'application/json', 'retry-after': '5' },
      },
    });
    expect(seen[0]?.init?.method).toBe('GET');
    expect(seen[0]?.init?.headers).toEqual({ Accept: 'application/json' });
    expect(seen[0]?.init?.body).toBeUndefined();
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);

    const postResult = await fetchHttp({
      method: 'POST',
      url: 'https://api.example.gov/search',
      headers: { 'Content-Type': 'application/json' },
      body: '{"q":"water"}',
    });
    expect(postResult.ok).toBe(true);
    expect(seen[1]?.init?.method).toBe('POST');
    expect(seen[1]?.init?.body).toBe('{"q":"water"}');
  });

  it('maps TimeoutError, AbortError, and real AbortSignal.timeout expirations to timeout transport failures', async () => {
    const timeoutFetch: FetchLike = async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    };
    const abortFetch: FetchLike = async () => {
      throw new DOMException('Aborted', 'AbortError');
    };
    const slowFetch: FetchLike = async (_input, init) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError'));
        });
      });

    expect(
      await createFetchHttp({ fetch: timeoutFetch })({ method: 'GET', url: 'https://api.doge.gov/savings/grants' }),
    ).toEqual({
      ok: false,
      error: { reason: 'timeout', message: 'request timed out' },
    });

    expect(
      await createFetchHttp({ fetch: abortFetch })({ method: 'GET', url: 'https://api.doge.gov/savings/grants' }),
    ).toEqual({
      ok: false,
      error: { reason: 'timeout', message: 'request timed out' },
    });

    expect(
      await createFetchHttp({ fetch: slowFetch })({
        method: 'GET',
        url: 'https://api.doge.gov/savings/grants',
        timeoutMs: 25,
      }),
    ).toEqual({
      ok: false,
      error: { reason: 'timeout', message: 'request timed out' },
    });
  });

  it('maps network rejections and response body read errors to network transport failures', async () => {
    const networkFailFetch: FetchLike = async () => {
      throw new TypeError('fetch failed: ECONNRESET');
    };
    const bodyReadFailFetch: FetchLike = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('stream closed prematurely'));
          },
        }),
        { status: 200 },
      );

    expect(
      await createFetchHttp({ fetch: networkFailFetch })({ method: 'GET', url: 'https://api.doge.gov/savings/grants' }),
    ).toEqual({
      ok: false,
      error: { reason: 'network', message: 'fetch failed: ECONNRESET' },
    });

    expect(
      await createFetchHttp({ fetch: bodyReadFailFetch })({
        method: 'GET',
        url: 'https://api.doge.gov/savings/grants',
      }),
    ).toEqual({
      ok: false,
      error: { reason: 'network', message: 'stream closed prematurely' },
    });
  });

  it('integrates with executeQuery to redact secrets in network errors and report timeout duration (I3, D8, D13)', async () => {
    const secureSource: DataSource = {
      name: DataSourceName('secure-test'),
      aliases: [],
      auth: { kind: 'required', envVar: 'TEST_SECRET_KEY' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('items'),
          description: 'Authenticated test endpoint',
          params: {},
          responseFields: ['id'],
          buildRequest: (_params, credential) => ({
            method: 'GET',
            url: `https://secure.test.gov/items?key=${encodeURIComponent(credential ?? '')}`,
            timeoutMs: 50,
          }),
          responseSchema: z.object({ items: z.array(z.object({ id: z.string() })) }),
          extractResult: (parsed) => ({ data: parsed.items, meta: { hasMore: false } }),
        }),
      ],
    };
    const built = buildCatalog([secureSource]);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const leakingFetch: FetchLike = async (input) => {
      throw new Error(`DNS lookup failed for ${String(input)}`);
    };
    const netErr = await executeQuery(
      built.value,
      { source: 'secure-test', endpoint: 'items', params: {} },
      {
        fetchHttp: createFetchHttp({ fetch: leakingFetch }),
        readEnv: () => 'super-secret-value/42',
      },
    );
    expect(netErr.ok).toBe(false);
    if (!netErr.ok) {
      expect(netErr.error.kind).toBe('transport');
      expect(netErr.error.message).not.toContain('super-secret-value');
      expect(netErr.error.message).not.toContain('super-secret-value%2F42');
      expect(netErr.error.message).toContain('***');
    }

    const timeoutFetch: FetchLike = async () => {
      throw new DOMException('Timed out', 'TimeoutError');
    };
    const timeoutErr = await executeQuery(
      built.value,
      { source: 'secure-test', endpoint: 'items', params: {} },
      {
        fetchHttp: createFetchHttp({ fetch: timeoutFetch }),
        readEnv: () => 'super-secret-value/42',
      },
    );
    expect(timeoutErr).toEqual({
      ok: false,
      error: {
        kind: 'transport',
        reason: 'timeout',
        message: 'request timed out after 50ms for secure-test.items',
      },
    });
  });

  it('returns normalized transport errors instead of throwing on invalid timeouts, null-prototype rejections, and mid-stream body timeouts', async () => {
    const okFetch: FetchLike = async () => new Response('{}', { status: 200 });
    for (const badTimeout of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY, 1.5, 3_000_000_000]) {
      const res = await createFetchHttp({ fetch: okFetch })({
        method: 'GET',
        url: 'https://api.doge.gov/savings/grants',
        timeoutMs: badTimeout,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.reason).toBe('network');
        expect(res.error.message).toContain('invalid timeoutMs');
      }
    }

    const badDefaultRes = await createFetchHttp({ fetch: okFetch, defaultTimeoutMs: -5 })({
      method: 'GET',
      url: 'https://api.doge.gov/savings/grants',
    });
    expect(badDefaultRes.ok).toBe(false);

    const nullProtoRejectFetch: FetchLike = async () => {
      throw Object.create(null);
    };
    expect(
      await createFetchHttp({ fetch: nullProtoRejectFetch })({
        method: 'GET',
        url: 'https://api.doge.gov/savings/grants',
      }),
    ).toEqual({
      ok: false,
      error: { reason: 'network', message: 'unknown network error' },
    });

    const slowBodyFetch: FetchLike = async (_input, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener('abort', () => {
              controller.error(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError'));
            });
          },
        }),
        { status: 200 },
      );

    expect(
      await createFetchHttp({ fetch: slowBodyFetch })({
        method: 'GET',
        url: 'https://api.doge.gov/savings/grants',
        timeoutMs: 25,
      }),
    ).toEqual({
      ok: false,
      error: { reason: 'timeout', message: 'request timed out' },
    });
  });
});
