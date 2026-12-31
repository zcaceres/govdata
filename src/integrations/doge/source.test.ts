import { describe, expect, it } from 'vitest';
import { collectPages, executeQuery, paginatePages } from '../../query/executor.ts';
import { formatResult } from '../../query/queries.ts';
import { buildCatalog, completeQuery, inspectEndpoint, prepareQuery } from '../../query/verbs.ts';
import { DataSourceName, EndpointName } from '../../shared/types.ts';
import { createClockMock } from '../clock/mock.ts';
import { createDogeMock } from './mock.ts';
import {
  DOGE_BASE_URL,
  dogeSource,
  extractValidHttpUrl,
  formatDogeStatisticsCsv,
  formatDogeStatisticsMarkdown,
  formatDogeStatisticsSummary,
} from './source.ts';

const buildDogeCatalog = () => {
  const result = buildCatalog([dogeSource]);
  if (!result.ok) throw new Error(`unexpected catalog build failure: ${result.error.message}`);
  return result.value;
};

describe('doge Data Source catalog and schema discovery (DG-1, DG-2, I1)', () => {
  it('registers doge with canonical name, no aliases, no auth, and all five endpoints', () => {
    const catalog = buildDogeCatalog();
    const inspected = inspectEndpoint(catalog, 'doge');
    expect(inspected.ok).toBe(true);
    if (!inspected.ok || inspected.value.kind !== 'source') return;

    expect(inspected.value.name).toBe('doge');
    expect(inspected.value.aliases).toEqual([]);
    expect(inspected.value.auth).toEqual({ kind: 'none' });
    expect(inspected.value.endpoints.map((ep) => ep.name)).toEqual([
      'grants',
      'contracts',
      'leases',
      'payments',
      'statistics',
    ]);
  });

  it('derives OpenAPI parameter metadata and response fields from each savings Endpoint schema', () => {
    const catalog = buildDogeCatalog();
    const inspected = inspectEndpoint(catalog, 'doge', 'grants');
    expect(inspected.ok).toBe(true);
    if (!inspected.ok || inspected.value.kind !== 'endpoint') return;

    expect(inspected.value.params).toEqual([
      {
        name: 'sort_by',
        kind: 'enum',
        required: false,
        values: ['savings', 'value', 'date'],
        description: 'Field to sort results by',
      },
      {
        name: 'sort_order',
        kind: 'enum',
        required: false,
        values: ['asc', 'desc'],
        description: 'Sort direction',
      },
      {
        name: 'page',
        kind: 'number',
        required: false,
        integer: true,
        min: 1,
        description: '1-based page number (minimum 1, default 1)',
      },
      {
        name: 'per_page',
        kind: 'number',
        required: false,
        integer: true,
        min: 1,
        max: 500,
        description: 'Items per page (1 to 500, default 100)',
      },
    ]);
    expect(inspected.value.responseFields).toEqual([
      'date',
      'agency',
      'recipient',
      'value',
      'savings',
      'link',
      'description',
      'verify_url',
    ]);
  });
});

describe('doge savings request building and parameter validation (DG-4, D15, D25, I2)', () => {
  it('builds deterministic GET URLs in schema order and omits unsupplied optional params', () => {
    const catalog = buildDogeCatalog();

    const defaultQuery = prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: {} });
    expect(defaultQuery.ok).toBe(true);
    if (defaultQuery.ok) {
      expect(defaultQuery.value.httpRequest.method).toBe('GET');
      expect(defaultQuery.value.httpRequest.url).toBe(`${DOGE_BASE_URL}/savings/grants`);
    }

    const orderedQuery = prepareQuery(catalog, {
      source: 'doge',
      endpoint: 'contracts',
      params: { per_page: '500', page: '2', sort_order: 'asc', sort_by: 'value' },
    });
    expect(orderedQuery.ok).toBe(true);
    if (orderedQuery.ok) {
      expect(orderedQuery.value.httpRequest.url).toBe(
        `${DOGE_BASE_URL}/savings/contracts?sort_by=value&sort_order=asc&page=2&per_page=500`,
      );
    }
  });

  it('accepts per_page boundaries 1 and 500 and page boundary 1', () => {
    const catalog = buildDogeCatalog();
    for (const perPage of ['1', '500']) {
      const prepared = prepareQuery(catalog, {
        source: 'doge',
        endpoint: 'leases',
        params: { page: '1', per_page: perPage },
      });
      expect(prepared.ok).toBe(true);
    }
  });

  it('refuses per_page above 500, below 1, or non-integer locally before upstream fetch', () => {
    const catalog = buildDogeCatalog();

    const aboveMax = prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: { per_page: '501' } });
    expect(aboveMax).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "per_page" must be at most 500 (got "501")' },
    });

    const belowMin = prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: { per_page: '0' } });
    expect(belowMin).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "per_page" must be at least 1 (got "0")' },
    });

    const nonInteger = prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: { per_page: '1.5' } });
    expect(nonInteger).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "per_page" must be an integer (got "1.5")' },
    });
  });

  it('refuses page below 1, unsupported sort enums, empty strings, and unknown parameters', () => {
    const catalog = buildDogeCatalog();

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'leases', params: { page: '0' } })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "page" must be at least 1 (got "0")' },
    });

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'contracts', params: { sort_by: 'invalid' } })).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        message: 'parameter "sort_by" must be one of: savings, value, date (got "invalid")',
      },
    });

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'contracts', params: { sort_order: 'up' } })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "sort_order" must be one of: asc, desc (got "up")' },
    });

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: { sort_by: '' } })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "sort_by" cannot be empty' },
    });

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: { unknown_field: '1' } })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'unknown parameter "unknown_field"' },
    });

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: { page: '9007199254740992' } })).toEqual(
      {
        ok: false,
        error: { kind: 'validation', message: 'parameter "page" must be an integer (got "9007199254740992")' },
      },
    );

    expect(
      prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: { page: '99999999999999999999' } }),
    ).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "page" must be an integer (got "99999999999999999999")' },
    });

    for (const decimalPage of ['9007199254740991.0000000000000001', '1.00000000000000001', '1.0', '1.']) {
      expect(prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: { page: decimalPage } })).toEqual({
        ok: false,
        error: { kind: 'validation', message: `parameter "page" must be an integer (got "${decimalPage}")` },
      });
    }

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: { page: '9007199254740991' } }).ok).toBe(
      true,
    );
  });
});

describe('extractValidHttpUrl and DOGE response parsing (DG-3, DG-6, DG-7, D22, D26, D27)', () => {
  it('accepts valid public HTTP(S) URLs and rejects empty, non-HTTP(S), credentialed, or control-char values', () => {
    expect(extractValidHttpUrl('https://usaspending.gov/award/123')).toBe('https://usaspending.gov/award/123');
    expect(extractValidHttpUrl('  http://example.gov/path?a=1  ')).toBe('http://example.gov/path?a=1');
    expect(extractValidHttpUrl(null)).toBeUndefined();
    expect(extractValidHttpUrl(undefined)).toBeUndefined();
    expect(extractValidHttpUrl('')).toBeUndefined();
    expect(extractValidHttpUrl('   ')).toBeUndefined();
    expect(extractValidHttpUrl('javascript:alert(1)')).toBeUndefined();
    expect(extractValidHttpUrl('ftp://files.gov/award')).toBeUndefined();
    expect(extractValidHttpUrl('https://user:pass@usaspending.gov/award/123')).toBeUndefined();
    expect(extractValidHttpUrl('https://usaspending.gov/award\n123')).toBeUndefined();
    expect(extractValidHttpUrl('not-a-url')).toBeUndefined();
  });

  it('preserves upstream link fields, attaches per-row verify_url only when valid, and attaches meta.verifyUrl', () => {
    const catalog = buildDogeCatalog();
    const prepared = prepareQuery(catalog, {
      source: 'doge',
      endpoint: 'grants',
      params: { page: '1', per_page: '2' },
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;

    const completed = completeQuery(prepared.value, {
      status: 200,
      body: JSON.stringify({
        success: true,
        result: {
          grants: [
            {
              date: '3/1/2025',
              agency: 'USAID',
              recipient: 'GAVI',
              value: 100,
              savings: 50,
              link: 'https://usaspending.gov/award/123',
              description: 'Grant 1',
            },
            {
              date: '3/2/2025',
              agency: 'HHS',
              recipient: 'STATE',
              value: 200,
              savings: 100,
              link: 'javascript:alert(1)',
              description: null,
            },
          ],
        },
        meta: { total_results: 3, pages: 2 },
      }),
    });

    expect(completed.ok).toBe(true);
    if (!completed.ok) return;

    expect(completed.value.meta).toEqual({
      hasMore: true,
      next: { kind: 'page', page: 2 },
      totalCount: 3,
      totalPages: 2,
      verifyUrl: `${DOGE_BASE_URL}/savings/grants?page=1&per_page=2`,
    });
    expect(completed.value.data).toEqual([
      {
        date: '3/1/2025',
        agency: 'USAID',
        recipient: 'GAVI',
        value: 100,
        savings: 50,
        link: 'https://usaspending.gov/award/123',
        description: 'Grant 1',
        verify_url: 'https://usaspending.gov/award/123',
      },
      {
        date: '3/2/2025',
        agency: 'HHS',
        recipient: 'STATE',
        value: 200,
        savings: 100,
        link: 'javascript:alert(1)',
        description: null,
      },
    ]);
    if (Array.isArray(completed.value.data)) {
      const second = completed.value.data[1];
      expect(typeof second === 'object' && second !== null && Object.hasOwn(second, 'verify_url')).toBe(false);
    }
  });

  it('accepts null values defensively in individual beta record fields across grants, contracts, and leases', () => {
    const catalog = buildDogeCatalog();

    const grantsPrepared = prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: {} });
    expect(grantsPrepared.ok).toBe(true);
    if (grantsPrepared.ok) {
      const completed = completeQuery(grantsPrepared.value, {
        status: 200,
        body: JSON.stringify({
          success: true,
          result: {
            grants: [
              { date: null, agency: null, recipient: null, value: null, savings: null, link: null, description: null },
            ],
          },
          meta: { total_results: 1, pages: 1 },
        }),
      });
      expect(completed.ok).toBe(true);
    }

    const contractsPrepared = prepareQuery(catalog, { source: 'doge', endpoint: 'contracts', params: {} });
    expect(contractsPrepared.ok).toBe(true);
    if (contractsPrepared.ok) {
      const completed = completeQuery(contractsPrepared.value, {
        status: 200,
        body: JSON.stringify({
          success: true,
          result: {
            contracts: [
              {
                piid: null,
                agency: null,
                vendor: null,
                value: null,
                description: null,
                fpds_status: null,
                fpds_link: null,
                deleted_date: null,
                savings: null,
              },
            ],
          },
          meta: { total_results: 1, pages: 1 },
        }),
      });
      expect(completed.ok).toBe(true);
    }
  });

  it('fails with UpstreamError on envelope drift such as success:false on HTTP 200 or missing meta', () => {
    const catalog = buildDogeCatalog();
    const prepared = prepareQuery(catalog, { source: 'doge', endpoint: 'grants', params: {} });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;

    const falseSuccess = completeQuery(prepared.value, {
      status: 200,
      body: JSON.stringify({ success: false, message: 'Unexpected server state' }),
    });
    expect(falseSuccess.ok).toBe(false);
    if (!falseSuccess.ok) {
      expect(falseSuccess.error.kind).toBe('upstream');
    }

    const missingMeta = completeQuery(prepared.value, {
      status: 200,
      body: JSON.stringify({ success: true, result: { grants: [] } }),
    });
    expect(missingMeta.ok).toBe(false);
    if (!missingMeta.ok) {
      expect(missingMeta.error.kind).toBe('upstream');
    }
  });
});

describe('doge end-to-end execution, pagination, and fault recovery (DG-3, DG-5, DG-7)', () => {
  it('paginates across multiple grant pages using upstream totals and stops cleanly on out-of-range pages', async () => {
    const catalog = buildDogeCatalog();
    const mock = createDogeMock();
    const clock = createClockMock();

    const collected = await collectPages(
      catalog,
      { source: 'doge', endpoint: 'grants', params: { per_page: '2' } },
      {
        fetchHttp: mock.fetchHttp,
        now: clock.now,
        sleep: async (ms) => {
          clock.advance({ ms });
        },
      },
    );
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;

    expect(collected.value.data).toHaveLength(3);
    expect(collected.value.meta).toEqual({
      hasMore: false,
      totalCount: 3,
      totalPages: 2,
      verifyUrl: `${DOGE_BASE_URL}/savings/grants?page=2&per_page=2`,
    });

    const outOfRange = await executeQuery(
      catalog,
      { source: 'doge', endpoint: 'grants', params: { page: '99', per_page: '2' } },
      {
        fetchHttp: mock.fetchHttp,
        now: clock.now,
        sleep: async (ms) => {
          clock.advance({ ms });
        },
      },
    );
    expect(outOfRange.ok).toBe(true);
    if (!outOfRange.ok) return;
    expect(outOfRange.value.data).toEqual([]);
    expect(outOfRange.value.meta.hasMore).toBe(false);
    expect(outOfRange.value.meta.next).toBeUndefined();
  });

  it('retries transient HTTP 429 and 5xx from DOGE and fails immediately on HTTP 400 error envelopes', async () => {
    const catalog = buildDogeCatalog();
    const mock = createDogeMock();
    const clock = createClockMock();
    const ports = {
      fetchHttp: mock.fetchHttp,
      now: clock.now,
      sleep: async (ms: number) => {
        clock.advance({ ms });
      },
    };

    mock.nextStatus(400, 'Schema validation error. Please check the documentation and try again.');
    const badRequest = await executeQuery(catalog, { source: 'doge', endpoint: 'grants', params: {} }, ports);
    expect(badRequest).toEqual({
      ok: false,
      error: {
        kind: 'upstream',
        status: 400,
        message: 'HTTP 400 from doge.grants: Schema validation error. Please check the documentation and try again.',
      },
    });
    expect(clock.now().toISOString()).toBe('2026-01-05T09:00:00.000Z');

    mock.next429(5);
    const recovered429 = await executeQuery(
      catalog,
      { source: 'doge', endpoint: 'leases', params: { per_page: '1' } },
      ports,
    );
    expect(recovered429.ok).toBe(true);
    expect(clock.now().toISOString()).toBe('2026-01-05T09:00:05.000Z');

    mock.next5xx(503, 1);
    const recovered5xx = await executeQuery(
      catalog,
      { source: 'doge', endpoint: 'leases', params: { per_page: '1' } },
      ports,
    );
    expect(recovered5xx.ok).toBe(true);
    expect(clock.now().toISOString()).toBe('2026-01-05T09:00:06.000Z');
  });
});

describe('doge payments endpoint validation, filtering, and pagination (DG-8, DG-9, D25, D26, D27)', () => {
  it('exposes schema-derived metadata for payments and serializes params in deterministic order', () => {
    const catalog = buildDogeCatalog();
    const inspected = inspectEndpoint(catalog, 'doge', 'payments');
    expect(inspected.ok).toBe(true);
    if (!inspected.ok || inspected.value.kind !== 'endpoint') return;

    expect(inspected.value.params.map((p) => p.name)).toEqual([
      'sort_by',
      'sort_order',
      'page',
      'per_page',
      'filter',
      'filter_value',
    ]);
    const filterParam = inspected.value.params.find((p) => p.name === 'filter');
    expect(filterParam?.values).toEqual(['agency_name', 'date', 'org_name']);

    const prepared = prepareQuery(catalog, {
      source: 'doge',
      endpoint: 'payments',
      params: {
        filter_value: 'NASA',
        filter: 'agency_name',
        per_page: '10',
        page: '2',
        sort_order: 'asc',
        sort_by: 'amount',
      },
    });
    expect(prepared.ok).toBe(true);
    if (prepared.ok) {
      expect(prepared.value.httpRequest.url).toBe(
        `${DOGE_BASE_URL}/payments?sort_by=amount&sort_order=asc&page=2&per_page=10&filter=agency_name&filter_value=NASA`,
      );
    }
  });

  it('refuses unsupported filter fields, invalid sort_by, and unmatched filter / filter_value pairs locally', () => {
    const catalog = buildDogeCatalog();

    expect(
      prepareQuery(catalog, {
        source: 'doge',
        endpoint: 'payments',
        params: { filter: 'recipient', filter_value: 'NASA' },
      }),
    ).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        message: 'parameter "filter" must be one of: agency_name, date, org_name (got "recipient")',
      },
    });

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'payments', params: { filter: 'agency_name' } })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "filter_value" is required when "filter" is provided' },
    });

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'payments', params: { filter_value: 'NASA' } })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "filter" is required when "filter_value" is provided' },
    });

    for (const blankValue of [' ', '   ', '\t\n']) {
      expect(
        prepareQuery(catalog, {
          source: 'doge',
          endpoint: 'payments',
          params: { filter: 'agency_name', filter_value: blankValue },
        }),
      ).toEqual({
        ok: false,
        error: { kind: 'validation', message: 'parameter "filter_value" cannot be blank' },
      });
    }

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'payments', params: { sort_by: 'savings' } })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "sort_by" must be one of: amount, date (got "savings")' },
    });
  });

  it('returns filtered payments preserving negative refunds, multiline justifications, meta.verifyUrl, and no per-row verify_url', async () => {
    const catalog = buildDogeCatalog();
    const mock = createDogeMock();
    const clock = createClockMock();

    const collected = await collectPages(
      catalog,
      {
        source: 'doge',
        endpoint: 'payments',
        params: { filter: 'agency_name', filter_value: 'NASA', sort_by: 'amount', sort_order: 'asc', per_page: '1' },
      },
      { fetchHttp: mock.fetchHttp, now: clock.now },
    );
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;

    expect(collected.value.data).toHaveLength(2);
    expect(collected.value.meta).toEqual({
      hasMore: false,
      totalCount: 2,
      totalPages: 2,
      verifyUrl: `${DOGE_BASE_URL}/payments?sort_by=amount&sort_order=asc&page=2&per_page=1&filter=agency_name&filter_value=NASA`,
    });
    for (const row of collected.value.data) {
      expect(typeof row === 'object' && row !== null && Object.hasOwn(row, 'verify_url')).toBe(false);
    }
  });
});

describe('doge statistics endpoint, pagination refusal, and structured formatters (DG-10, DG-11, D21, D28)', () => {
  it('refuses unknown params and upfront pagination on statistics and attaches meta.verifyUrl', async () => {
    const catalog = buildDogeCatalog();
    const mock = createDogeMock();
    const clock = createClockMock();

    expect(prepareQuery(catalog, { source: 'doge', endpoint: 'statistics', params: { page: '1' } })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'unknown parameter "page"' },
    });

    const collected = await collectPages(
      catalog,
      { source: 'doge', endpoint: 'statistics', params: {} },
      { fetchHttp: mock.fetchHttp, now: clock.now },
    );
    expect(collected).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'endpoint "doge.statistics" does not support pagination' },
    });

    const firstPage = await paginatePages(
      catalog,
      { source: 'doge', endpoint: 'statistics', params: {} },
      { fetchHttp: mock.fetchHttp, now: clock.now },
    ).next();
    expect(firstPage.value).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'endpoint "doge.statistics" does not support pagination' },
    });

    const result = await executeQuery(
      catalog,
      { source: 'doge', endpoint: 'statistics', params: {} },
      { fetchHttp: mock.fetchHttp, now: clock.now },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.meta).toEqual({
      hasMore: false,
      verifyUrl: `${DOGE_BASE_URL}/payments/statistics`,
    });
  });

  it('formats statistics as three headed Markdown tables, categorized RFC 4180 CSV, and section-count summary', async () => {
    const catalog = buildDogeCatalog();
    const mock = createDogeMock();
    const clock = createClockMock();

    const result = await executeQuery(
      catalog,
      { source: 'doge', endpoint: 'statistics', params: {} },
      { fetchHttp: mock.fetchHttp, now: clock.now },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const endpoint = dogeSource.endpoints.find((ep) => ep.name === 'statistics');
    expect(endpoint?.formatters).toBeDefined();

    const markdown = formatResult(result.value, 'markdown', endpoint?.formatters);
    expect(markdown).toBe(
      [
        '**Agencies**',
        '| agency_name | count |',
        '| --- | --- |',
        '| HHS-NATIONAL INSTITUTES OF HEALTH | 65817 |',
        '| NASA | 3265 |',
        '**Request Dates**',
        '| date | count |',
        '| --- | --- |',
        '| 04/30/2025 | 10919 |',
        '| 05/06/2025 | 10287 |',
        '**Organizations**',
        '| org_name | count |',
        '| --- | --- |',
        '| UNIVERSITY OF PITTSBURGH, THE | 4965 |',
        '| JOHNS HOPKINS UNIVERSITY | 2399 |',
      ].join('\n'),
    );

    const csv = formatResult(result.value, 'csv', endpoint?.formatters);
    expect(csv).toBe(
      [
        'category,name,count',
        'agency,HHS-NATIONAL INSTITUTES OF HEALTH,65817',
        'agency,NASA,3265',
        'request_date,04/30/2025,10919',
        'request_date,05/06/2025,10287',
        'org_names,"UNIVERSITY OF PITTSBURGH, THE",4965',
        'org_names,JOHNS HOPKINS UNIVERSITY,2399',
      ].join('\n'),
    );

    expect(formatResult(result.value, 'summary', endpoint?.formatters)).toBe(
      'doge.statistics: 2 agencies, 2 dates, 2 organizations',
    );
  });

  it('handles empty sections, special characters, and null fields in statistics formatters', () => {
    const emptyResult = {
      source: DataSourceName('doge'),
      endpoint: EndpointName('statistics'),
      data: { agency: [], request_date: [], org_names: [] },
      meta: { hasMore: false },
    };
    expect(formatDogeStatisticsMarkdown(emptyResult)).toBe('No results found.');
    expect(formatDogeStatisticsCsv(emptyResult)).toBe('');
    expect(formatDogeStatisticsSummary(emptyResult)).toBe('doge.statistics: 0 agencies, 0 dates, 0 organizations');

    const trickyResult = {
      source: DataSourceName('doge'),
      endpoint: EndpointName('statistics'),
      data: {
        agency: [{ agency_name: 'A|B\\|C\nLine2', count: null }],
        request_date: [],
        org_names: [{ org_name: 'Org "One", Inc.', count: 4 }],
      },
      meta: { hasMore: false },
    };
    expect(formatDogeStatisticsMarkdown(trickyResult)).toBe(
      [
        '**Agencies**',
        '| agency_name | count |',
        '| --- | --- |',
        '| A\\|B\\\\\\|C<br>Line2 |  |',
        '**Request Dates**',
        'No results found.',
        '**Organizations**',
        '| org_name | count |',
        '| --- | --- |',
        '| Org "One", Inc. | 4 |',
      ].join('\n'),
    );
    expect(formatDogeStatisticsCsv(trickyResult)).toBe(
      ['category,name,count', 'agency,"A|B\\|C\nLine2",', 'org_names,"Org ""One"", Inc.",4'].join('\n'),
    );
    expect(formatDogeStatisticsSummary(trickyResult)).toBe('doge.statistics: 1 agencies, 0 dates, 1 organizations');
  });
});
