import { describe, expect, it } from 'vitest';
import { executeQuery } from '../../query/executor.ts';
import { buildCatalog } from '../../query/verbs.ts';
import { createClockMock } from '../clock/mock.ts';
import { createDogeMock } from './mock.ts';
import { DOGE_BASE_URL, dogeSource } from './source.ts';

const buildDogeCatalog = () => {
  const result = buildCatalog([dogeSource]);
  if (!result.ok) throw new Error(`unexpected catalog build failure: ${result.error.message}`);
  return result.value;
};

describe('DOGE in-memory mock contract validation (D4, I6)', () => {
  it('serves real-response contract fixtures that validate cleanly through every savings endpoint', async () => {
    const catalog = buildDogeCatalog();
    const mock = createDogeMock();
    const clock = createClockMock();
    const ports = { fetchHttp: mock.fetchHttp, now: clock.now };

    for (const endpoint of ['grants', 'contracts', 'leases'] as const) {
      const result = await executeQuery(catalog, { source: 'doge', endpoint, params: {} }, ports);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(Array.isArray(result.value.data)).toBe(true);
        if (Array.isArray(result.value.data)) {
          expect(result.value.data.length).toBeGreaterThan(0);
        }
        expect(result.value.meta.verifyUrl).toBe(`${DOGE_BASE_URL}/savings/${endpoint}`);
      }
    }
  });

  it('validates direct incoming requests against DOGE OpenAPI query parameter bounds', async () => {
    const mock = createDogeMock();

    const invalidRequests = [
      `${DOGE_BASE_URL}/savings/grants?per_page=501`,
      `${DOGE_BASE_URL}/savings/grants?per_page=0`,
      `${DOGE_BASE_URL}/savings/contracts?page=0`,
      `${DOGE_BASE_URL}/savings/leases?sort_by=invalid`,
      `${DOGE_BASE_URL}/savings/leases?sort_order=sideways`,
      `${DOGE_BASE_URL}/savings/grants?extra=1`,
    ];

    for (const url of invalidRequests) {
      const response = await mock.fetchHttp({ method: 'GET', url });
      expect(response.ok).toBe(true);
      if (!response.ok) continue;
      expect(response.value.status).toBe(400);
      expect(JSON.parse(response.value.body)).toEqual({
        success: false,
        message: 'Schema validation error. Please check the documentation and try again.',
      });
    }
  });

  it('sorts savings records deterministically by savings, value, and date in asc or desc order', async () => {
    const catalog = buildDogeCatalog();
    const mock = createDogeMock();
    const clock = createClockMock();
    const ports = { fetchHttp: mock.fetchHttp, now: clock.now };

    const ascByValue = await executeQuery(
      catalog,
      { source: 'doge', endpoint: 'grants', params: { sort_by: 'value', sort_order: 'asc' } },
      ports,
    );
    expect(ascByValue.ok).toBe(true);
    if (!ascByValue.ok) return;
    expect(Array.isArray(ascByValue.value.data)).toBe(true);
    if (!Array.isArray(ascByValue.value.data)) return;
    const values = ascByValue.value.data.map((row) =>
      typeof row === 'object' && row !== null && 'value' in row ? row.value : undefined,
    );
    expect(values).toEqual([1021000000, 1535405092, 2630000000]);

    const descByDate = await executeQuery(
      catalog,
      { source: 'doge', endpoint: 'grants', params: { sort_by: 'date', sort_order: 'desc' } },
      ports,
    );
    expect(descByDate.ok).toBe(true);
    if (!descByDate.ok || !Array.isArray(descByDate.value.data)) return;
    const dates = descByDate.value.data.map((row) =>
      typeof row === 'object' && row !== null && 'date' in row ? row.date : undefined,
    );
    expect(dates).toEqual(['3/31/2025', '3/23/2025', '3/1/2025']);
  });

  it('stops cleanly before yielding an empty trailing page when armed', async () => {
    const catalog = buildDogeCatalog();
    const mock = createDogeMock();
    const clock = createClockMock();
    const { collectPages } = await import('../../query/executor.ts');

    mock.nextEmptyTrailingPage();
    const collected = await collectPages(
      catalog,
      { source: 'doge', endpoint: 'grants', params: { per_page: '2' } },
      { fetchHttp: mock.fetchHttp, now: clock.now },
    );
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;
    expect(collected.value.data).toHaveLength(3);
    expect(collected.value.meta.hasMore).toBe(false);
    expect(collected.value.meta.next).toBeUndefined();
  });

  it('serves and validates /payments and /payments/statistics contract fixtures, filtering, sorting, and bad params', async () => {
    const catalog = buildDogeCatalog();
    const mock = createDogeMock();
    const clock = createClockMock();
    const ports = { fetchHttp: mock.fetchHttp, now: clock.now };

    const allPayments = await executeQuery(catalog, { source: 'doge', endpoint: 'payments', params: {} }, ports);
    expect(allPayments.ok).toBe(true);
    if (allPayments.ok && Array.isArray(allPayments.value.data)) {
      expect(allPayments.value.data).toHaveLength(3);
    }

    const byDate = await executeQuery(
      catalog,
      {
        source: 'doge',
        endpoint: 'payments',
        params: { filter: 'date', filter_value: '04/23/2025' },
      },
      ports,
    );
    expect(byDate.ok).toBe(true);
    if (byDate.ok && Array.isArray(byDate.value.data)) {
      expect(byDate.value.data).toHaveLength(1);
    }

    const byOrg = await executeQuery(
      catalog,
      {
        source: 'doge',
        endpoint: 'payments',
        params: { filter: 'org_name', filter_value: 'NY ST DEPT OF HEALTH' },
      },
      ports,
    );
    expect(byOrg.ok).toBe(true);
    if (byOrg.ok && Array.isArray(byOrg.value.data)) {
      expect(byOrg.value.data).toHaveLength(1);
    }

    const stats = await executeQuery(catalog, { source: 'doge', endpoint: 'statistics', params: {} }, ports);
    expect(stats.ok).toBe(true);

    for (const invalidUrl of [
      `${DOGE_BASE_URL}/payments?filter=invalid&filter_value=NASA`,
      `${DOGE_BASE_URL}/payments?sort_by=savings`,
      `${DOGE_BASE_URL}/payments?per_page=501`,
      `${DOGE_BASE_URL}/payments/statistics?page=1`,
    ]) {
      const response = await mock.fetchHttp({ method: 'GET', url: invalidUrl });
      expect(response.ok).toBe(true);
      if (!response.ok) continue;
      expect(response.value.status).toBe(400);
    }
  });

  it('queues timeout and network transport failures on demand (DG-13)', async () => {
    const catalog = buildDogeCatalog();
    const mock = createDogeMock();
    const clock = createClockMock();
    const ports = { fetchHttp: mock.fetchHttp, now: clock.now };

    mock.nextTimeout();
    expect(await executeQuery(catalog, { source: 'doge', endpoint: 'grants', params: {} }, ports)).toEqual({
      ok: false,
      error: {
        kind: 'transport',
        reason: 'timeout',
        message: 'request timed out after 30000ms for doge.grants',
      },
    });

    mock.nextNetworkError('connection reset by peer');
    expect(await executeQuery(catalog, { source: 'doge', endpoint: 'statistics', params: {} }, ports)).toEqual({
      ok: false,
      error: {
        kind: 'transport',
        reason: 'network',
        message: 'network error for doge.statistics: connection reset by peer',
      },
    });
  });
});
