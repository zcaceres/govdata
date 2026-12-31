import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { collectPages, executeQuery, paginatePages } from '../../query/executor.ts';
import type { FetchHttp } from '../../query/ports.ts';
import { buildCatalog, inspectEndpoint } from '../../query/verbs.ts';
import { err } from '../../shared/types.ts';
import { createClockMock } from '../clock/mock.ts';
import { createDoge, type DogePaymentsParams, type DogeSavingsParams } from './facade.ts';
import { createDogeMock } from './mock.ts';
import { dogeSource } from './source.ts';

const buildDogeCatalog = () => {
  const built = buildCatalog([dogeSource]);
  if (!built.ok) throw new Error(built.error.message);
  return built.value;
};

describe('createDoge typed library facade parity with unified query core (DG-12, D12, D25)', () => {
  it('returns identical discovery metadata via inspectEndpoint() as query-core inspectEndpoint()', () => {
    const catalog = buildDogeCatalog();
    const client = createDoge({ fetchHttp: createDogeMock().fetchHttp });

    expect(client.inspectEndpoint()).toEqual(inspectEndpoint(catalog, 'doge'));
    for (const endpoint of ['grants', 'contracts', 'leases', 'payments', 'statistics'] as const) {
      expect(client.inspectEndpoint(endpoint)).toEqual(inspectEndpoint(catalog, 'doge', endpoint));
    }
  });

  it('returns identical canonical Query Results across all five endpoints as executeQuery()', async () => {
    const catalog = buildDogeCatalog();
    const clock = createClockMock();
    const unifiedMock = createDogeMock();
    const facadeMock = createDogeMock();

    const unifiedPorts = { fetchHttp: unifiedMock.fetchHttp, now: clock.now };
    const client = createDoge({ fetchHttp: facadeMock.fetchHttp, now: clock.now });

    expect(await client.grants({ sort_by: 'savings', sort_order: 'desc', per_page: 2 })).toEqual(
      await executeQuery(
        catalog,
        { source: 'doge', endpoint: 'grants', params: { sort_by: 'savings', sort_order: 'desc', per_page: 2 } },
        unifiedPorts,
      ),
    );

    expect(await client.contracts({ per_page: 2 })).toEqual(
      await executeQuery(catalog, { source: 'doge', endpoint: 'contracts', params: { per_page: 2 } }, unifiedPorts),
    );

    expect(await client.leases()).toEqual(
      await executeQuery(catalog, { source: 'doge', endpoint: 'leases', params: {} }, unifiedPorts),
    );

    expect(
      await client.payments({ filter: 'agency_name', filter_value: 'NASA', sort_by: 'amount', sort_order: 'asc' }),
    ).toEqual(
      await executeQuery(
        catalog,
        {
          source: 'doge',
          endpoint: 'payments',
          params: { filter: 'agency_name', filter_value: 'NASA', sort_by: 'amount', sort_order: 'asc' },
        },
        unifiedPorts,
      ),
    );

    expect(await client.statistics()).toEqual(
      await executeQuery(catalog, { source: 'doge', endpoint: 'statistics', params: {} }, unifiedPorts),
    );
  });

  it('supports .all() and .pages() pagination with identical truncation and page outputs to collectPages / paginatePages', async () => {
    const catalog = buildDogeCatalog();
    const clock = createClockMock();
    const unifiedMock = createDogeMock();
    const facadeMock = createDogeMock();

    const unifiedPorts = { fetchHttp: unifiedMock.fetchHttp, now: clock.now };
    const client = createDoge({ fetchHttp: facadeMock.fetchHttp, now: clock.now });

    expect(await client.grants.all({ per_page: 2 })).toEqual(
      await collectPages(catalog, { source: 'doge', endpoint: 'grants', params: { per_page: 2 } }, unifiedPorts),
    );

    expect(await client.grants.all({ per_page: 1 }, { maxPages: 2 })).toEqual(
      await collectPages(catalog, { source: 'doge', endpoint: 'grants', params: { per_page: 1 } }, unifiedPorts, {
        maxPages: 2,
      }),
    );

    const facadePages = [];
    for await (const page of client.payments.pages({ filter: 'agency_name', filter_value: 'NASA', per_page: 1 })) {
      facadePages.push(page);
    }
    const unifiedPages = [];
    for await (const page of paginatePages(
      catalog,
      {
        source: 'doge',
        endpoint: 'payments',
        params: { filter: 'agency_name', filter_value: 'NASA', per_page: 1 },
      },
      unifiedPorts,
    )) {
      unifiedPages.push(page);
    }
    expect(facadePages).toEqual(unifiedPages);
  });

  it('enforces identical validation rules including per_page bounds, paired/blank payment filters, and unknown runtime params', async () => {
    const client = createDoge({ fetchHttp: createDogeMock().fetchHttp });

    expect(await client.grants({ per_page: 501 })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "per_page" must be at most 500 (got "501")' },
    });

    expect(await client.payments({ filter: 'agency_name' })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "filter_value" is required when "filter" is provided' },
    });

    expect(await client.payments({ filter: 'agency_name', filter_value: '   ' })).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "filter_value" cannot be blank' },
    });

    const withUnknownParam = { per_page: 1, bogus: 'nope' } as unknown as DogeSavingsParams;
    expect(await client.grants(withUnknownParam)).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'unknown parameter "bogus"' },
    });

    const nullParams = null as unknown as DogeSavingsParams;
    expect(await client.grants(nullParams)).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'query parameters must be an object' },
    });

    const objectFilterValue = { filter: 'agency_name', filter_value: { nested: 1 } } as unknown as DogePaymentsParams;
    expect(await client.payments(objectFilterValue)).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "filter_value" must be a string' },
    });

    const nullFilterValue = { filter: 'agency_name', filter_value: null } as unknown as DogePaymentsParams;
    expect(await client.payments(nullFilterValue)).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "filter_value" must be a string' },
    });

    const nullProtoFilterValue = {
      filter: 'agency_name',
      filter_value: Object.create(null),
    } as unknown as DogePaymentsParams;
    expect(await client.payments(nullProtoFilterValue)).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "filter_value" must be a string' },
    });

    const arrayPerPage = { per_page: [1] } as unknown as DogeSavingsParams;
    expect(await client.grants(arrayPerPage)).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "per_page" must be a finite number (got "1")' },
    });

    const objectSortBy = { sort_by: { toString: () => 'savings' } } as unknown as DogeSavingsParams;
    expect(await client.grants(objectSortBy)).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        message: 'parameter "sort_by" must be one of: savings, value, date (got "savings")',
      },
    });
  });

  it('propagates mid-pagination transport errors after page 1 on .pages() and without partial data on .all()', async () => {
    const mock = createDogeMock();
    const clock = createClockMock();
    let calls = 0;
    const flakyFetch: FetchHttp = async (request) => {
      calls++;
      if (calls === 2) {
        return err({ reason: 'timeout', message: 'request timed out' });
      }
      return mock.fetchHttp(request);
    };

    const client = createDoge({ fetchHttp: flakyFetch, now: clock.now });
    const yielded = [];
    for await (const page of client.grants.pages({ per_page: 1 })) {
      yielded.push(page);
    }
    expect(yielded).toHaveLength(2);
    expect(yielded[0]?.ok).toBe(true);
    expect(yielded[1]).toEqual({
      ok: false,
      error: {
        kind: 'transport',
        reason: 'timeout',
        message: 'request timed out after 30000ms for doge.grants',
      },
    });

    calls = 0;
    expect(await client.grants.all({ per_page: 1 })).toEqual({
      ok: false,
      error: {
        kind: 'transport',
        reason: 'timeout',
        message: 'request timed out after 30000ms for doge.grants',
      },
    });
  });

  it('matches unified executeQuery validation parity across arbitrary savings parameter inputs (D12, DG-12)', async () => {
    const catalog = buildDogeCatalog();
    const validParamArb = fc.record(
      {
        sort_by: fc.constantFrom('savings' as const, 'value' as const, 'date' as const),
        sort_order: fc.constantFrom('asc' as const, 'desc' as const),
        page: fc.integer({ min: 1, max: 2 }),
        per_page: fc.integer({ min: 1, max: 500 }),
      },
      { requiredKeys: [] },
    );

    await fc.assert(
      fc.asyncProperty(validParamArb, async (params) => {
        const facadeClient = createDoge({ fetchHttp: createDogeMock().fetchHttp });
        const unifiedMock = createDogeMock();
        const facadeResult = await facadeClient.grants(params);
        const unifiedResult = await executeQuery(
          catalog,
          { source: 'doge', endpoint: 'grants', params },
          { fetchHttp: unifiedMock.fetchHttp },
        );
        expect(facadeResult).toEqual(unifiedResult);
      }),
      { numRuns: 100 },
    );

    const badValueArb = fc.oneof(
      fc.constant(null),
      fc.record({ nested: fc.integer() }),
      fc.array(fc.integer({ min: 1, max: 5 }), { minLength: 1, maxLength: 2 }),
    );
    await fc.assert(
      fc.asyncProperty(badValueArb, async (badValue) => {
        const facadeClient = createDoge({ fetchHttp: createDogeMock().fetchHttp });
        const res = await facadeClient.grants({ per_page: badValue } as unknown as DogeSavingsParams);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error.kind).toBe('validation');
      }),
      { numRuns: 100 },
    );
  });
});
