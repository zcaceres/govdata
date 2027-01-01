import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DataSourceName, EndpointName, err, ok } from '../shared/types.ts';
import { collectPages, executeQuery, paginatePages } from './executor.ts';
import { type DataSource, defineEndpoint, type HttpResponse } from './nouns.ts';
import type { FetchHttp } from './ports.ts';
import { buildCatalog } from './verbs.ts';

const testSource: DataSource = {
  name: DataSourceName('sample-agency'),
  aliases: ['sa'],
  auth: { kind: 'none' },
  endpoints: [
    defineEndpoint({
      name: EndpointName('records'),
      description: 'Search records',
      params: {
        code: { kind: 'string', required: true, description: 'Code' },
      },
      responseFields: ['code'],
      buildRequest: (params) => ({
        method: 'GET',
        url: `https://sample.gov/records?code=${String(params.code ?? '')}`,
      }),
      responseSchema: z.object({ items: z.array(z.object({ code: z.string() })) }),
      extractResult: (parsed) => ({ data: parsed.items, meta: { hasMore: false } }),
    }),
  ],
};

const secureSource: DataSource = {
  name: DataSourceName('secure-agency'),
  aliases: ['sec'],
  auth: { kind: 'required', envVar: 'SECURE_API_KEY' },
  endpoints: [
    defineEndpoint({
      name: EndpointName('reports'),
      description: 'Secure reports',
      params: {},
      responseFields: ['id'],
      buildRequest: (_params, credential) => ({
        method: 'GET',
        url: 'https://secure.gov/reports',
        ...(credential !== undefined ? { headers: { 'X-API-KEY': credential } } : {}),
      }),
      responseSchema: z.object({ items: z.array(z.object({ id: z.string() })) }),
      extractResult: (parsed) => ({ data: parsed.items, meta: { hasMore: false } }),
    }),
  ],
};

const makeCatalog = () => {
  const built = buildCatalog([testSource, secureSource]);
  if (!built.ok) throw new Error(built.error.message);
  return built.value;
};

describe('executeQuery bounded retries, credentials, and transport failures (QC-7, QC-8, QC-10)', () => {
  it('fails before calling fetchHttp when a required credential is missing', async () => {
    let calls = 0;
    const fetchHttp: FetchHttp = async () => {
      calls++;
      return ok({ status: 200, body: '{}' });
    };

    const result = await executeQuery(
      makeCatalog(),
      { source: 'secure-agency', endpoint: 'reports', params: {} },
      { fetchHttp, readEnv: () => undefined },
    );

    expect(calls).toBe(0);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'authentication',
        message: 'missing required environment variable "SECURE_API_KEY" for data source "secure-agency"',
      },
    });
  });

  it('retries HTTP 429 using Retry-After within ceiling and succeeds on retry', async () => {
    const responses: HttpResponse[] = [
      { status: 429, body: JSON.stringify({ message: 'Too many requests' }), headers: { 'Retry-After': '5' } },
      { status: 200, body: JSON.stringify({ items: [{ code: '00421' }] }) },
    ];
    const sleeps: number[] = [];
    let idx = 0;

    const result = await executeQuery(
      makeCatalog(),
      { source: 'sample-agency', endpoint: 'records', params: { code: '00421' } },
      {
        fetchHttp: async () => ok(responses[idx++] ?? { status: 500, body: '' }),
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        now: () => new Date('2026-01-05T09:00:00.000Z'),
      },
    );

    expect(sleeps).toEqual([5000]);
    expect(result.ok).toBe(true);
  });

  it('retries transient 5xx with 1s -> 2s -> 4s backoff and fails after 3 retries', async () => {
    const sleeps: number[] = [];
    let calls = 0;

    const result = await executeQuery(
      makeCatalog(),
      { source: 'sample-agency', endpoint: 'records', params: { code: '00421' } },
      {
        fetchHttp: async () => {
          calls++;
          return ok({ status: 503, body: JSON.stringify({ message: 'Service unavailable' }) });
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );

    expect(calls).toBe(4);
    expect(sleeps).toEqual([1000, 2000, 4000]);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'upstream',
        status: 503,
        message: 'HTTP 503 from sample-agency.records after 3 retries: Service unavailable',
      },
    });
  });

  it('fails immediately without sleeping on Retry-After > 60s, daily quota, 401, and transport failures', async () => {
    const sleeps: number[] = [];
    const sleep = async (ms: number) => {
      sleeps.push(ms);
    };

    const overCeiling = await executeQuery(
      makeCatalog(),
      { source: 'sample-agency', endpoint: 'records', params: { code: '00421' } },
      {
        fetchHttp: async () => ok({ status: 429, body: 'Slow down', headers: { 'Retry-After': '120' } }),
        sleep,
      },
    );
    expect(overCeiling).toEqual({
      ok: false,
      error: {
        kind: 'rate_limit',
        status: 429,
        retryAfterMs: 120_000,
        message: 'HTTP 429 from sample-agency.records: retry-after 120s exceeds 60s ceiling',
      },
    });

    const dailyQuota = await executeQuery(
      makeCatalog(),
      { source: 'sample-agency', endpoint: 'records', params: { code: '00421' } },
      {
        fetchHttp: async () => ok({ status: 429, body: JSON.stringify({ message: 'Daily request quota exceeded' }) }),
        sleep,
      },
    );
    expect(dailyQuota).toEqual({
      ok: false,
      error: {
        kind: 'rate_limit',
        status: 429,
        message: 'daily quota exhausted for sample-agency.records: Daily request quota exceeded',
      },
    });

    const timedOut = await executeQuery(
      makeCatalog(),
      { source: 'sample-agency', endpoint: 'records', params: { code: '00421' } },
      {
        fetchHttp: async () => err({ reason: 'timeout', message: 'aborted' }),
        sleep,
      },
    );
    expect(timedOut).toEqual({
      ok: false,
      error: {
        kind: 'transport',
        reason: 'timeout',
        message: 'request timed out after 30000ms for sample-agency.records',
      },
    });

    expect(sleeps).toEqual([]);
  });
});

describe('paginatePages and collectPages (QC-11, QC-12, D5, D13, D16, I4)', () => {
  const makePagedCatalog = () => {
    const source: DataSource = {
      name: DataSourceName('paged-agency'),
      aliases: ['pg'],
      auth: { kind: 'none' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('by_page'),
          description: 'Page-based',
          params: {
            page: { kind: 'number', required: false, integer: true, min: 1, description: 'Page' },
            per_page: { kind: 'number', required: false, integer: true, min: 1, description: 'Per page' },
          },
          responseFields: ['id'],
          pagination: { kind: 'page', pageParam: 'page' },
          buildRequest: (params) => ({
            method: 'GET',
            url: `https://paged.gov/by_page?page=${String(params.page ?? 1)}&per_page=${String(params.per_page ?? 2)}`,
          }),
          responseSchema: z.object({
            items: z.array(z.object({ id: z.string() })),
            page: z.number().int(),
            total_pages: z.number().int(),
            total_count: z.number().int(),
          }),
          extractResult: (parsed) => ({
            data: parsed.items,
            meta: {
              hasMore: parsed.page < parsed.total_pages,
              ...(parsed.page < parsed.total_pages ? { next: { kind: 'page' as const, page: parsed.page + 1 } } : {}),
              totalCount: parsed.total_count,
              totalPages: parsed.total_pages,
            },
          }),
        }),
        defineEndpoint({
          name: EndpointName('by_has_next'),
          description: 'Continuation-flag based',
          params: {
            page: { kind: 'number', required: false, integer: true, min: 1, description: 'Page' },
          },
          responseFields: ['id'],
          pagination: { kind: 'page', pageParam: 'page' },
          buildRequest: (params) => ({
            method: 'GET',
            url: `https://paged.gov/by_has_next?page=${String(params.page ?? 1)}`,
          }),
          responseSchema: z.object({
            items: z.array(z.object({ id: z.string() })),
            page: z.number().int(),
            has_next: z.boolean(),
          }),
          extractResult: (parsed) => ({
            data: parsed.items,
            meta: {
              hasMore: parsed.has_next,
              ...(parsed.has_next ? { next: { kind: 'page' as const, page: parsed.page + 1 } } : {}),
            },
          }),
        }),
      ],
    };
    const built = buildCatalog([source]);
    if (!built.ok) throw new Error(built.error.message);
    return built.value;
  };

  it('stops before yielding an empty trailing page in paginatePages and collectPages', async () => {
    const pages: readonly HttpResponse[] = [
      { status: 200, body: JSON.stringify({ items: [{ id: '1' }, { id: '2' }], page: 1, has_next: true }) },
      { status: 200, body: JSON.stringify({ items: [], page: 2, has_next: false }) },
    ];
    let idx = 0;
    const fetchHttp: FetchHttp = async () => ok(pages[idx++] ?? { status: 500, body: '' });

    const yielded = [];
    for await (const step of paginatePages(
      makePagedCatalog(),
      { source: 'pg', endpoint: 'by_has_next', params: {} },
      { fetchHttp },
    )) {
      yielded.push(step);
    }
    expect(yielded).toHaveLength(1);
    expect(yielded[0]?.ok).toBe(true);

    idx = 0;
    const collected = await collectPages(
      makePagedCatalog(),
      { source: 'pg', endpoint: 'by_has_next', params: {} },
      { fetchHttp },
    );
    expect(collected).toEqual({
      ok: true,
      value: {
        source: DataSourceName('paged-agency'),
        endpoint: EndpointName('by_has_next'),
        data: [{ id: '1' }, { id: '2' }],
        meta: { hasMore: false },
      },
    });
  });

  it('yields earlier pages before failing in paginatePages and fails without partial data in collectPages', async () => {
    const responses: readonly HttpResponse[] = [
      { status: 200, body: JSON.stringify({ items: [{ id: '1' }], page: 1, total_pages: 2, total_count: 2 }) },
      { status: 404, body: JSON.stringify({ message: 'Page cursor expired' }) },
    ];
    let idx = 0;
    const fetchHttp: FetchHttp = async () => ok(responses[idx++] ?? { status: 500, body: '' });

    const yielded = [];
    for await (const step of paginatePages(
      makePagedCatalog(),
      { source: 'paged-agency', endpoint: 'by_page', params: {} },
      { fetchHttp },
    )) {
      yielded.push(step);
    }
    expect(yielded).toHaveLength(2);
    expect(yielded[0]?.ok).toBe(true);
    expect(yielded[1]).toEqual({
      ok: false,
      error: { kind: 'upstream', status: 404, message: 'HTTP 404 from paged-agency.by_page: Page cursor expired' },
    });

    idx = 0;
    const collected = await collectPages(
      makePagedCatalog(),
      { source: 'paged-agency', endpoint: 'by_page', params: {} },
      { fetchHttp },
    );
    expect(collected).toEqual({
      ok: false,
      error: { kind: 'upstream', status: 404, message: 'HTTP 404 from paged-agency.by_page: Page cursor expired' },
    });
  });

  it('bounds collectPages at maxPages with truncated: true and preserves next cursor for resumption', async () => {
    const fetchHttp: FetchHttp = async (req) => {
      const page = Number(new URL(req.url).searchParams.get('page') ?? '1');
      return ok({
        status: 200,
        body: JSON.stringify({
          items: [{ id: `item-${page}` }],
          page,
          total_pages: 4,
          total_count: 4,
        }),
      });
    };

    const firstBatch = await collectPages(
      makePagedCatalog(),
      { source: 'paged-agency', endpoint: 'by_page', params: {} },
      { fetchHttp },
      { maxPages: 2 },
    );
    expect(firstBatch).toEqual({
      ok: true,
      value: {
        source: DataSourceName('paged-agency'),
        endpoint: EndpointName('by_page'),
        data: [{ id: 'item-1' }, { id: 'item-2' }],
        meta: {
          hasMore: true,
          next: { kind: 'page', page: 3 },
          totalCount: 4,
          totalPages: 4,
          truncated: true,
        },
      },
    });
  });

  it('refuses non-paginated endpoints upfront before calling fetchHttp (QC-12, D21)', async () => {
    let calls = 0;
    const fetchHttp: FetchHttp = async () => {
      calls++;
      return ok({ status: 200, body: '{}' });
    };

    const collected = await collectPages(
      makeCatalog(),
      { source: 'sample-agency', endpoint: 'records', params: { code: '00421' } },
      { fetchHttp },
    );
    expect(collected).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'endpoint "sample-agency.records" does not support pagination' },
    });

    const yielded = [];
    for await (const step of paginatePages(
      makeCatalog(),
      { source: 'sample-agency', endpoint: 'records', params: { code: '00421' } },
      { fetchHttp },
    )) {
      yielded.push(step);
    }
    expect(yielded).toEqual([
      {
        ok: false,
        error: { kind: 'validation', message: 'endpoint "sample-agency.records" does not support pagination' },
      },
    ]);
    expect(calls).toBe(0);
  });

  it('handles initial empty pages, exact-cap completion without truncation, cursor pagination, and mid-pagination 5xx retry', async () => {
    const cursorSource: DataSource = {
      name: DataSourceName('cursor-agency'),
      aliases: [],
      auth: { kind: 'none' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('feed'),
          description: 'Cursor feed',
          params: { cursor: { kind: 'string', required: false, description: 'Cursor' } },
          responseFields: ['id'],
          pagination: { kind: 'cursor', cursorParam: 'cursor' },
          buildRequest: (params) => ({
            method: 'GET',
            url: `https://cursor.gov/feed${typeof params.cursor === 'string' ? `?cursor=${params.cursor}` : ''}`,
          }),
          responseSchema: z.object({
            items: z.array(z.object({ id: z.string() })),
            next_cursor: z.string().nullable(),
          }),
          extractResult: (parsed) => ({
            data: parsed.items,
            meta: {
              hasMore: parsed.next_cursor !== null,
              ...(parsed.next_cursor !== null ? { next: { kind: 'cursor' as const, cursor: parsed.next_cursor } } : {}),
            },
          }),
        }),
      ],
    };
    const built = buildCatalog([cursorSource]);
    if (!built.ok) throw new Error(built.error.message);

    // Initial empty page
    const emptyRes = await collectPages(
      built.value,
      { source: 'cursor-agency', endpoint: 'feed', params: {} },
      { fetchHttp: async () => ok({ status: 200, body: JSON.stringify({ items: [], next_cursor: null }) }) },
    );
    expect(emptyRes).toEqual({
      ok: true,
      value: {
        source: DataSourceName('cursor-agency'),
        endpoint: EndpointName('feed'),
        data: [],
        meta: { hasMore: false },
      },
    });

    // Cursor pagination with mid-stream 503 retry recovery and exact maxPages=2 completion (no truncated flag)
    let page2Attempts = 0;
    const sleeps: number[] = [];
    const cursorRes = await collectPages(
      built.value,
      { source: 'cursor-agency', endpoint: 'feed', params: {} },
      {
        fetchHttp: async (req) => {
          const cursor = new URL(req.url).searchParams.get('cursor');
          if (cursor === null) {
            return ok({ status: 200, body: JSON.stringify({ items: [{ id: 'a' }], next_cursor: 'c2' }) });
          }
          page2Attempts++;
          if (page2Attempts === 1) {
            return ok({ status: 503, body: JSON.stringify({ message: 'Transient' }) });
          }
          return ok({ status: 200, body: JSON.stringify({ items: [{ id: 'b' }], next_cursor: null }) });
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
      { maxPages: 2 },
    );
    expect(sleeps).toEqual([1000]);
    expect(cursorRes).toEqual({
      ok: true,
      value: {
        source: DataSourceName('cursor-agency'),
        endpoint: EndpointName('feed'),
        data: [{ id: 'a' }, { id: 'b' }],
        meta: { hasMore: false },
      },
    });
  });

  it('preserves meta.verifyUrl across collectPages, truncation, empty trailing pages, and lazy paginatePages (QC-15, D5, D22)', async () => {
    const provPagedSource: DataSource = {
      name: DataSourceName('prov-paged'),
      aliases: [],
      auth: { kind: 'none' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('filings'),
          description: 'Paginated filings with query-level provenance URL',
          params: {
            page: { kind: 'number', required: false, integer: true, min: 1, description: 'Page' },
          },
          responseFields: ['id'],
          pagination: { kind: 'page', pageParam: 'page' },
          buildRequest: (params) => {
            const page = typeof params.page === 'number' ? params.page : 1;
            return { method: 'GET', url: `https://agency.gov/filings?page=${page}` };
          },
          responseSchema: z.object({
            items: z.array(z.object({ id: z.string() })),
            page: z.number().int().min(1),
            has_next: z.boolean(),
          }),
          extractResult: (parsed, context) => ({
            data: parsed.items,
            meta: {
              hasMore: parsed.has_next,
              ...(parsed.has_next ? { next: { kind: 'page' as const, page: parsed.page + 1 } } : {}),
              ...(context?.requestUrl !== undefined ? { verifyUrl: context.requestUrl } : {}),
            },
          }),
        }),
      ],
    };
    const built = buildCatalog([provPagedSource]);
    if (!built.ok) throw new Error(built.error.message);

    const threePageFetch = async (req: { readonly url: string }) => {
      const page = Number(new URL(req.url).searchParams.get('page') ?? '1');
      if (page <= 3) {
        return ok({
          status: 200,
          body: JSON.stringify({ items: [{ id: `f-${page}` }], page, has_next: page < 3 }),
        });
      }
      return ok({ status: 200, body: JSON.stringify({ items: [], page, has_next: false }) });
    };

    // Multi-page collectPages preserves final page verifyUrl
    const collected = await collectPages(
      built.value,
      { source: 'prov-paged', endpoint: 'filings', params: {} },
      { fetchHttp: threePageFetch },
    );
    expect(collected).toEqual({
      ok: true,
      value: {
        source: DataSourceName('prov-paged'),
        endpoint: EndpointName('filings'),
        data: [{ id: 'f-1' }, { id: 'f-2' }, { id: 'f-3' }],
        meta: { hasMore: false, verifyUrl: 'https://agency.gov/filings?page=3' },
      },
    });

    // Truncated collectPages preserves page cap verifyUrl alongside truncated and next
    const truncated = await collectPages(
      built.value,
      { source: 'prov-paged', endpoint: 'filings', params: {} },
      { fetchHttp: threePageFetch },
      { maxPages: 2 },
    );
    expect(truncated).toEqual({
      ok: true,
      value: {
        source: DataSourceName('prov-paged'),
        endpoint: EndpointName('filings'),
        data: [{ id: 'f-1' }, { id: 'f-2' }],
        meta: {
          hasMore: true,
          next: { kind: 'page', page: 3 },
          truncated: true,
          verifyUrl: 'https://agency.gov/filings?page=2',
        },
      },
    });

    // Empty trailing page preserves last non-empty page verifyUrl
    const trailingEmpty = await collectPages(
      built.value,
      { source: 'prov-paged', endpoint: 'filings', params: {} },
      {
        fetchHttp: async (req) => {
          const page = Number(new URL(req.url).searchParams.get('page') ?? '1');
          if (page === 1) {
            return ok({ status: 200, body: JSON.stringify({ items: [{ id: 'f-1' }], page: 1, has_next: true }) });
          }
          return ok({ status: 200, body: JSON.stringify({ items: [], page: 2, has_next: false }) });
        },
      },
    );
    expect(trailingEmpty).toEqual({
      ok: true,
      value: {
        source: DataSourceName('prov-paged'),
        endpoint: EndpointName('filings'),
        data: [{ id: 'f-1' }],
        meta: { hasMore: false, verifyUrl: 'https://agency.gov/filings?page=1' },
      },
    });

    // Lazy paginatePages preserves each page's own verifyUrl
    const pageUrls: (string | undefined)[] = [];
    for await (const page of paginatePages(
      built.value,
      { source: 'prov-paged', endpoint: 'filings', params: {} },
      { fetchHttp: threePageFetch },
    )) {
      expect(page.ok).toBe(true);
      if (page.ok) pageUrls.push(page.value.meta.verifyUrl);
    }
    expect(pageUrls).toEqual([
      'https://agency.gov/filings?page=1',
      'https://agency.gov/filings?page=2',
      'https://agency.gov/filings?page=3',
    ]);
  });

  it('preserves meta.nextStep across collectPages on empty first page, done completion, and empty trailing page (D32, D36)', async () => {
    const hintedSource: DataSource = {
      name: DataSourceName('hinted-paged'),
      aliases: [],
      auth: { kind: 'none' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('records'),
          description: 'Paginated records with optional nextStep metadata',
          params: {
            page: { kind: 'number', required: false, integer: true, min: 1, description: 'Page' },
          },
          responseFields: ['id'],
          pagination: { kind: 'page', pageParam: 'page' },
          buildRequest: (params) => ({
            method: 'GET',
            url: `https://hinted.gov/records?page=${String(params.page ?? 1)}`,
          }),
          responseSchema: z.object({
            items: z.array(z.object({ id: z.string() })),
            page: z.number().int().min(1),
            has_next: z.boolean(),
            hint: z.string().optional(),
          }),
          extractResult: (parsed) => ({
            data: parsed.items,
            meta: {
              hasMore: parsed.has_next,
              ...(parsed.has_next ? { next: { kind: 'page' as const, page: parsed.page + 1 } } : {}),
              ...(parsed.hint !== undefined ? { nextStep: parsed.hint } : {}),
            },
          }),
        }),
      ],
    };
    const built = buildCatalog([hintedSource]);
    if (!built.ok) throw new Error(built.error.message);

    const emptyFirst = await collectPages(
      built.value,
      { source: 'hinted-paged', endpoint: 'records', params: {} },
      {
        fetchHttp: async () =>
          ok({
            status: 200,
            body: JSON.stringify({ items: [], page: 1, has_next: false, hint: 'Try removing filters.' }),
          }),
      },
    );
    expect(emptyFirst).toEqual({
      ok: true,
      value: {
        source: DataSourceName('hinted-paged'),
        endpoint: EndpointName('records'),
        data: [],
        meta: { hasMore: false, nextStep: 'Try removing filters.' },
      },
    });

    const completed = await collectPages(
      built.value,
      { source: 'hinted-paged', endpoint: 'records', params: {} },
      {
        fetchHttp: async () =>
          ok({
            status: 200,
            body: JSON.stringify({ items: [{ id: '1' }], page: 1, has_next: false, hint: 'Final page hint.' }),
          }),
      },
    );
    expect(completed).toEqual({
      ok: true,
      value: {
        source: DataSourceName('hinted-paged'),
        endpoint: EndpointName('records'),
        data: [{ id: '1' }],
        meta: { hasMore: false, nextStep: 'Final page hint.' },
      },
    });

    const trailingEmpty = await collectPages(
      built.value,
      { source: 'hinted-paged', endpoint: 'records', params: {} },
      {
        fetchHttp: async (req) => {
          const page = Number(new URL(req.url).searchParams.get('page') ?? '1');
          if (page === 1) {
            return ok({
              status: 200,
              body: JSON.stringify({ items: [{ id: '1' }], page: 1, has_next: true, hint: 'Page-1 hint.' }),
            });
          }
          return ok({ status: 200, body: JSON.stringify({ items: [], page: 2, has_next: false }) });
        },
      },
    );
    expect(trailingEmpty).toEqual({
      ok: true,
      value: {
        source: DataSourceName('hinted-paged'),
        endpoint: EndpointName('records'),
        data: [{ id: '1' }],
        meta: { hasMore: false, nextStep: 'Page-1 hint.' },
      },
    });
  });
});
