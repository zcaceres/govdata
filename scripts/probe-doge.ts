import { createDoge } from '../src/integrations/doge/facade.ts';
import { formatDogeStatisticsSummary } from '../src/integrations/doge/source.ts';
import { createFetchHttp } from '../src/integrations/http/fetch.ts';
import { formatQueryError } from '../src/query/nouns.ts';
import { formatResult } from '../src/query/queries.ts';

/**
 * Opt-in live verification probe against https://api.doge.gov (D4, I6, DG-13).
 * Queries all five registered DOGE Endpoints, verifies bounded multi-page pagination and local validation refusal,
 * and exits non-zero on any schema drift or transport failure.
 */
const runProbe = async (): Promise<void> => {
  const client = createDoge({ fetchHttp: createFetchHttp() });
  const failures: string[] = [];

  const check = async (name: string, fn: () => Promise<string>): Promise<void> => {
    try {
      const detail = await fn();
      console.log(`PASS ${name}: ${detail}`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`FAIL ${name}: ${message}`);
      failures.push(`${name}: ${message}`);
    }
  };

  await check('doge.grants', async () => {
    const res = await client.grants({ sort_by: 'savings', sort_order: 'desc', per_page: 2 });
    if (!res.ok) throw new Error(formatQueryError(res.error));
    const withVerifyUrl = res.value.data.filter((row) => row.verify_url !== undefined).length;
    return `${res.value.data.length} rows (total=${res.value.meta.totalCount ?? '?'}, verify_url=${withVerifyUrl}, meta.verifyUrl=${res.value.meta.verifyUrl ?? 'none'})`;
  });

  await check('doge.contracts', async () => {
    const res = await client.contracts({ per_page: 2 });
    if (!res.ok) throw new Error(formatQueryError(res.error));
    const withVerifyUrl = res.value.data.filter((row) => row.verify_url !== undefined).length;
    return `${res.value.data.length} rows (total=${res.value.meta.totalCount ?? '?'}, verify_url=${withVerifyUrl}, meta.verifyUrl=${res.value.meta.verifyUrl ?? 'none'})`;
  });

  await check('doge.leases', async () => {
    const res = await client.leases({ per_page: 2 });
    if (!res.ok) throw new Error(formatQueryError(res.error));
    return `${res.value.data.length} rows (total=${res.value.meta.totalCount ?? '?'}, meta.verifyUrl=${res.value.meta.verifyUrl ?? 'none'})`;
  });

  await check('doge.payments', async () => {
    const res = await client.payments({ filter: 'agency_name', filter_value: 'NASA', per_page: 2 });
    if (!res.ok) throw new Error(formatQueryError(res.error));
    return `${res.value.data.length} rows (total=${res.value.meta.totalCount ?? '?'}, meta.verifyUrl=${res.value.meta.verifyUrl ?? 'none'})`;
  });

  await check('doge.statistics', async () => {
    const res = await client.statistics();
    if (!res.ok) throw new Error(formatQueryError(res.error));
    const summary = formatResult(res.value, 'summary', { summary: formatDogeStatisticsSummary });
    return `${summary} (meta.verifyUrl=${res.value.meta.verifyUrl ?? 'none'})`;
  });

  await check('doge.grants.all (maxPages=2)', async () => {
    const res = await client.grants.all({ per_page: 2 }, { maxPages: 2 });
    if (!res.ok) throw new Error(formatQueryError(res.error));
    if (res.value.data.length !== 4) {
      throw new Error(`expected 4 rows across 2 pages of 2, got ${res.value.data.length}`);
    }
    if (res.value.meta.truncated !== true || res.value.meta.hasMore !== true) {
      throw new Error(`expected truncated=true and hasMore=true, got ${JSON.stringify(res.value.meta)}`);
    }
    return `${res.value.data.length} rows across 2 pages (truncated=${String(res.value.meta.truncated)}, next=${JSON.stringify(res.value.meta.next)})`;
  });

  await check('local validation parity (per_page=501)', async () => {
    const res = await client.grants({ per_page: 501 });
    if (res.ok) throw new Error('expected local validation refusal for per_page=501');
    if (res.error.kind !== 'validation') {
      throw new Error(`expected validation error, got ${formatQueryError(res.error)}`);
    }
    return formatQueryError(res.error);
  });

  if (failures.length > 0) {
    console.error(`\nDOGE live probe failed (${failures.length} check(s)):`);
    for (const failure of failures) {
      console.error(`- ${failure}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log('\nDOGE live probe passed (all 5 endpoints + pagination + local validation).');
};

await runProbe();
