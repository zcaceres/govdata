import { describe, expect, it } from 'vitest';
import { collectPages, executeQuery } from '../../query/executor.ts';
import { formatResult } from '../../query/queries.ts';
import { buildCatalog } from '../../query/verbs.ts';
import { DataSourceName, EndpointName } from '../../shared/types.ts';
import { createClockMock } from '../clock/mock.ts';
import { createHttpSourceMock } from './mock.ts';

describe('http-source mock', () => {
  it('serves filtered fixture records and preserves leading-zero codes', async () => {
    const httpSource = createHttpSourceMock();
    const catalog = buildCatalog(httpSource.sources());
    expect(catalog.ok).toBe(true);
    if (!catalog.ok) return;

    const result = await executeQuery(
      catalog.value,
      {
        source: 'sa',
        endpoint: 'records',
        params: { code: '00421', limit: '1', active: 'true', tags: 'water,grant' },
      },
      { fetchHttp: httpSource.fetchHttp, readEnv: httpSource.readEnv },
    );

    expect(result).toEqual({
      ok: true,
      value: {
        source: DataSourceName('sample-agency'),
        endpoint: EndpointName('records'),
        data: [{ code: '00421', title: 'Clean Water Grant', status: 'open', active: true }],
        meta: { hasMore: false, totalCount: 1 },
      },
    });
  });

  it('injects one-shot malformed JSON, schema drift, and HTTP status failures', async () => {
    const httpSource = createHttpSourceMock();
    const catalog = buildCatalog(httpSource.sources());
    if (!catalog.ok) return;

    httpSource.nextMalformedJson();
    const malformed = await executeQuery(
      catalog.value,
      { source: 'sample-agency', endpoint: 'records', params: { code: '00421' } },
      { fetchHttp: httpSource.fetchHttp },
    );
    expect(malformed).toEqual({
      ok: false,
      error: { kind: 'upstream', message: 'malformed JSON response from sample-agency.records', status: 200 },
    });

    httpSource.nextSchemaDrift();
    const drift = await executeQuery(
      catalog.value,
      { source: 'sample-agency', endpoint: 'records', params: { code: '00421' } },
      { fetchHttp: httpSource.fetchHttp },
    );
    expect(drift.ok).toBe(false);
    if (!drift.ok) {
      expect(drift.error.kind).toBe('upstream');
      if (drift.error.kind === 'upstream') {
        expect(drift.error.status).toBe(200);
        expect(drift.error.message).toContain('response schema mismatch from sample-agency.records: ');
      }
    }

    httpSource.nextStatus(404, 'Record not found');
    const notFound = await executeQuery(
      catalog.value,
      { source: 'sample-agency', endpoint: 'records', params: { code: '00421' } },
      { fetchHttp: httpSource.fetchHttp },
    );
    expect(notFound).toEqual({
      ok: false,
      error: { kind: 'upstream', message: 'HTTP 404 from sample-agency.records: Record not found', status: 404 },
    });
  });

  it('enforces mock env credentials, redacts echoed secrets, and advances clock on retries', async () => {
    const httpSource = createHttpSourceMock();
    const clock = createClockMock();
    const catalog = buildCatalog(httpSource.sources());
    if (!catalog.ok) return;

    const missing = await executeQuery(
      catalog.value,
      { source: 'secure-agency', endpoint: 'reports', params: {} },
      { fetchHttp: httpSource.fetchHttp, readEnv: httpSource.readEnv },
    );
    expect(missing).toEqual({
      ok: false,
      error: {
        kind: 'authentication',
        message: 'missing required environment variable "SECURE_API_KEY" for data source "secure-agency"',
      },
    });

    httpSource.setEnv('SECURE_API_KEY', 'key-123');
    httpSource.nextStatus(401, 'Invalid key {secret}');
    const rejected = await executeQuery(
      catalog.value,
      { source: 'secure-agency', endpoint: 'reports', params: {} },
      { fetchHttp: httpSource.fetchHttp, readEnv: httpSource.readEnv },
    );
    expect(rejected).toEqual({
      ok: false,
      error: {
        kind: 'authentication',
        status: 401,
        message: 'HTTP 401 from secure-agency.reports: Invalid key ***',
      },
    });

    httpSource.next5xx(503, 2);
    const retried = await executeQuery(
      catalog.value,
      { source: 'secure-agency', endpoint: 'reports', params: {} },
      {
        fetchHttp: httpSource.fetchHttp,
        readEnv: httpSource.readEnv,
        now: clock.now,
        sleep: async (ms) => {
          clock.advance({ ms });
        },
      },
    );
    expect(retried.ok).toBe(true);
    expect(clock.now().toISOString()).toBe('2026-01-05T09:00:03.000Z');
  });

  it('injects a catalog alias collision on demand', () => {
    const httpSource = createHttpSourceMock();
    httpSource.injectCollision('sa');
    expect(buildCatalog(httpSource.sources())).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'catalog collision on identifier "sa"' },
    });
  });

  it('serves paginated fixtures across page, offset, and hasNext styles with empty trailing page and mid-stream fault traps', async () => {
    const httpSource = createHttpSourceMock();
    const catalog = buildCatalog(httpSource.sources());
    if (!catalog.ok) return;

    httpSource.nextEmptyTrailingPage();
    const collected = await collectPages(
      catalog.value,
      { source: 'pg', endpoint: 'by_has_next', params: { per_page: '3' } },
      { fetchHttp: httpSource.fetchHttp },
    );
    expect(collected.ok).toBe(true);
    if (collected.ok) {
      expect(collected.value.data).toHaveLength(5);
      expect(collected.value.meta).toEqual({ hasMore: false });
    }

    httpSource.nextEmptyTrailingPage();
    const collectedByPage = await collectPages(
      catalog.value,
      { source: 'paged-agency', endpoint: 'by_page', params: { per_page: '3' } },
      { fetchHttp: httpSource.fetchHttp },
    );
    expect(collectedByPage.ok).toBe(true);
    const afterByPage = await executeQuery(
      catalog.value,
      { source: 'paged-agency', endpoint: 'by_page', params: { page: '2', per_page: '3' } },
      { fetchHttp: httpSource.fetchHttp },
    );
    expect(afterByPage.ok).toBe(true);
    if (afterByPage.ok) {
      expect(afterByPage.value.meta).toEqual({ hasMore: false, totalCount: 5, totalPages: 2 });
    }

    httpSource.failOnCall(2, 404, 'Cursor gone');
    const failed = await collectPages(
      catalog.value,
      { source: 'paged-agency', endpoint: 'by_page', params: { per_page: '2' } },
      { fetchHttp: httpSource.fetchHttp },
    );
    expect(failed).toEqual({
      ok: false,
      error: { kind: 'upstream', status: 404, message: 'HTTP 404 from paged-agency.by_page: Cursor gone' },
    });
  });

  it('serves sparse tabular and nested profile fixtures with dedicated structured renderers', async () => {
    const httpSource = createHttpSourceMock();
    const catalog = buildCatalog(httpSource.sources());
    if (!catalog.ok) return;

    const nested = await executeQuery(
      catalog.value,
      { source: 'ra', endpoint: 'nested_profile', params: {} },
      { fetchHttp: httpSource.fetchHttp },
    );
    expect(nested.ok).toBe(true);
    if (!nested.ok) return;

    const endpoint = catalog.value.byIdentifier
      .get('report-agency')
      ?.endpoints.find((ep) => ep.name === 'nested_profile');
    expect(formatResult(nested.value, 'markdown', endpoint?.formatters)).toBe(
      'Agency: CPSC\nRecalls: 12\nHazards: choking, fire',
    );
    expect(formatResult(nested.value, 'summary', endpoint?.formatters)).toBe(
      'report-agency.nested_profile: CPSC (12 recalls, 2 hazards)',
    );
  });

  it('serves report-agency.filings with per-row verify_url and meta.verifyUrl and omits both when include_urls=false (QC-15, D22)', async () => {
    const httpSource = createHttpSourceMock();
    const catalog = buildCatalog(httpSource.sources());
    if (!catalog.ok) return;

    const withUrls = await executeQuery(
      catalog.value,
      { source: 'ra', endpoint: 'filings', params: {} },
      { fetchHttp: httpSource.fetchHttp },
    );
    expect(withUrls).toEqual({
      ok: true,
      value: {
        source: DataSourceName('report-agency'),
        endpoint: EndpointName('filings'),
        data: [
          { id: 'f-1', title: 'Water Quality Notice', verify_url: 'https://report-agency.mock.gov/filings/f-1' },
          {
            id: 'f-2',
            title: 'Air & Emissions, West',
            verify_url: 'https://report-agency.mock.gov/filings/f-2?rev=2&fmt=html',
          },
        ],
        meta: {
          hasMore: false,
          totalCount: 2,
          verifyUrl: 'https://report-agency.mock.gov/filings',
        },
      },
    });

    const withoutUrls = await executeQuery(
      catalog.value,
      { source: 'ra', endpoint: 'filings', params: { include_urls: 'false' } },
      { fetchHttp: httpSource.fetchHttp },
    );
    expect(withoutUrls).toEqual({
      ok: true,
      value: {
        source: DataSourceName('report-agency'),
        endpoint: EndpointName('filings'),
        data: [
          { id: 'f-1', title: 'Water Quality Notice' },
          { id: 'f-2', title: 'Air & Emissions, West' },
        ],
        meta: {
          hasMore: false,
          totalCount: 2,
        },
      },
    });
  });
});
