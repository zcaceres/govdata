import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildCatalog, completeQuery, prepareQuery } from '../../query/verbs.ts';
import { DataSourceName, EndpointName } from '../../shared/types.ts';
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

describe('DOGE provenance URL boundary invariants (D22, D27)', () => {
  it('accepts valid public HTTP(S) URLs and preserves their trimmed form', async () => {
    const schemeArb = fc.constantFrom('http', 'https');
    const hostArb = fc.stringMatching(/^[a-z0-9]{1,12}\.[a-z]{2,6}$/);
    const pathArb = fc.stringMatching(/^[a-zA-Z0-9/_-]{0,30}$/);
    const padArb = fc.constantFrom('', ' ', '  ');

    await fc.assert(
      fc.property(schemeArb, hostArb, pathArb, padArb, padArb, (scheme, host, path, left, right) => {
        const clean = `${scheme}://${host}/${path}`;
        const extracted = extractValidHttpUrl(`${left}${clean}${right}`);
        expect(extracted).toBe(clean);
      }),
      { numRuns: 150 },
    );
  });

  it('always rejects non-HTTP(S) schemes, embedded credentials, and ASCII control characters', async () => {
    const nonHttpArb = fc
      .tuple(fc.constantFrom('javascript:', 'data:', 'ftp:', 'file:', 'mailto:'), fc.string({ maxLength: 30 }))
      .map(([prefix, rest]) => `${prefix}${rest}`);

    const credentialedArb = fc
      .tuple(
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        fc.stringMatching(/^[a-z0-9]{1,8}\.gov$/),
      )
      .map(([user, pass, host]) => `https://${user}:${pass}@${host}/award`);

    const controlCharArb = fc
      .tuple(
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
        fc.constantFrom('\u0000', '\n', '\r', '\t', '\u001f', '\u007f'),
        fc.stringMatching(/^[a-z0-9]{1,8}$/),
      )
      .map(([left, ctrl, right]) => `https://usaspending.gov/${left}${ctrl}${right}`);

    await fc.assert(
      fc.property(fc.oneof(nonHttpArb, credentialedArb, controlCharArb), (unsafeUrl) => {
        expect(extractValidHttpUrl(unsafeUrl)).toBeUndefined();
      }),
      { numRuns: 150 },
    );
  });
});

describe('DOGE Page Info invariants (I4, D5, D25)', () => {
  it('preserves upstream totals verbatim without fabricating them and computes hasMore/next consistently', async () => {
    const catalog = buildDogeCatalog();

    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 1, max: 500 }),
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 0, max: 200 }),
        fc.boolean(),
        (page, perPage, totalResults, totalPages, hasRows) => {
          const prepared = prepareQuery(catalog, {
            source: 'doge',
            endpoint: 'leases',
            params: { page, per_page: perPage },
          });
          expect(prepared.ok).toBe(true);
          if (!prepared.ok) return;

          const leases = hasRows
            ? [
                {
                  date: '1/30/2025',
                  location: 'SAN DIEGO, CA',
                  sq_ft: 1000,
                  description: 'Cancelled',
                  value: 10000,
                  savings: 5000,
                  agency: 'GSA',
                },
              ]
            : [];

          const completed = completeQuery(prepared.value, {
            status: 200,
            body: JSON.stringify({
              success: true,
              result: { leases },
              meta: { total_results: totalResults, pages: totalPages },
            }),
          });
          expect(completed.ok).toBe(true);
          if (!completed.ok) return;

          expect(completed.value.meta.totalCount).toBe(totalResults);
          expect(completed.value.meta.totalPages).toBe(totalPages);
          expect(completed.value.meta.verifyUrl).toBe(
            `${DOGE_BASE_URL}/savings/leases?page=${page}&per_page=${perPage}`,
          );

          const expectedHasMore = hasRows && page < totalPages;
          expect(completed.value.meta.hasMore).toBe(expectedHasMore);
          if (expectedHasMore) {
            expect(completed.value.meta.next).toEqual({ kind: 'page', page: page + 1 });
          } else {
            expect(completed.value.meta.next).toBeUndefined();
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('DOGE integer parameter boundary invariants (D6, D15, D25)', () => {
  it('accepts safe positive integers for page and refuses unsafe integers, floats, and non-numeric strings locally', async () => {
    const catalog = buildDogeCatalog();

    await fc.assert(
      fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), (safePage) => {
        const prepared = prepareQuery(catalog, {
          source: 'doge',
          endpoint: 'grants',
          params: { page: String(safePage) },
        });
        expect(prepared.ok).toBe(true);
        if (prepared.ok) {
          expect(prepared.value.httpRequest.url).toBe(`${DOGE_BASE_URL}/savings/grants?page=${safePage}`);
        }
      }),
      { numRuns: 150 },
    );

    const unsafeIntegerArb = fc
      .bigInt({ min: BigInt(Number.MAX_SAFE_INTEGER) + 1n, max: 10n ** 30n })
      .map((n) => n.toString());
    const floatArb = fc
      .tuple(fc.integer({ min: 1, max: 1000 }), fc.integer({ min: 1, max: 999 }))
      .map(([whole, frac]) => `${whole}.${frac}`);
    const subUlpOrDecimalZeroArb = fc
      .tuple(
        fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
        fc.constantFrom('.0', '.', '.00000000000000001', '.0000000000000001'),
      )
      .map(([whole, suffix]) => `${whole}${suffix}`);
    const nonNumericArb = fc.stringMatching(/^[a-zA-Z_]{1,12}$/);

    await fc.assert(
      fc.property(fc.oneof(unsafeIntegerArb, floatArb, subUlpOrDecimalZeroArb, nonNumericArb), (invalidPage) => {
        const prepared = prepareQuery(catalog, {
          source: 'doge',
          endpoint: 'grants',
          params: { page: invalidPage },
        });
        expect(prepared.ok).toBe(false);
        if (!prepared.ok) {
          expect(prepared.error.kind).toBe('validation');
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe('DOGE payments paired filter and statistics formatting invariants (D7, D19, D25, D28)', () => {
  it('accepts paired non-blank filter + filter_value and always refuses unmatched or whitespace-only filter params', async () => {
    const catalog = buildDogeCatalog();
    const filterArb = fc.constantFrom('agency_name', 'date', 'org_name');
    const nonBlankValueArb = fc.string({ minLength: 1, maxLength: 40 }).filter((value) => value.trim() !== '');
    const whitespaceOnlyArb = fc.stringMatching(/^[ \t\r\n]{1,10}$/);

    await fc.assert(
      fc.property(filterArb, nonBlankValueArb, whitespaceOnlyArb, (filter, filterValue, blankValue) => {
        const paired = prepareQuery(catalog, {
          source: 'doge',
          endpoint: 'payments',
          params: { filter, filter_value: filterValue },
        });
        expect(paired.ok).toBe(true);
        if (paired.ok) {
          const url = new URL(paired.value.httpRequest.url);
          expect(url.searchParams.get('filter')).toBe(filter);
          expect(url.searchParams.get('filter_value')).toBe(filterValue);
        }

        const blankPaired = prepareQuery(catalog, {
          source: 'doge',
          endpoint: 'payments',
          params: { filter, filter_value: blankValue },
        });
        expect(blankPaired).toEqual({
          ok: false,
          error: { kind: 'validation', message: 'parameter "filter_value" cannot be blank' },
        });

        const onlyFilter = prepareQuery(catalog, {
          source: 'doge',
          endpoint: 'payments',
          params: { filter },
        });
        expect(onlyFilter.ok).toBe(false);
        if (!onlyFilter.ok) expect(onlyFilter.error.kind).toBe('validation');

        const onlyValue = prepareQuery(catalog, {
          source: 'doge',
          endpoint: 'payments',
          params: { filter_value: filterValue },
        });
        expect(onlyValue.ok).toBe(false);
        if (!onlyValue.ok) expect(onlyValue.error.kind).toBe('validation');
      }),
      { numRuns: 150 },
    );
  });

  it('formats arbitrary statistics payloads with exact summary counts, valid Markdown lines, and consistent CSV row counts', async () => {
    const cellTextArb = fc.oneof(
      fc.constant(null),
      fc.string({ maxLength: 25 }),
      fc.constantFrom('A|B', 'C, "D"', 'Line1\nLine2', 'Backslash\\|Pipe'),
    );
    const countArb = fc.oneof(fc.constant(null), fc.integer({ min: 0, max: 100_000 }));
    const agencyArb = fc.array(fc.record({ agency_name: cellTextArb, count: countArb }), { maxLength: 4 });
    const dateArb = fc.array(fc.record({ date: cellTextArb, count: countArb }), { maxLength: 4 });
    const orgArb = fc.array(fc.record({ org_name: cellTextArb, count: countArb }), { maxLength: 4 });

    const countCsvRecords = (csv: string): number => {
      if (csv === '') return 0;
      let records = 1;
      let inQuotes = false;
      for (let i = 0; i < csv.length; i++) {
        const ch = csv[i];
        if (ch === '"') {
          if (inQuotes && csv[i + 1] === '"') {
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === '\n' && !inQuotes) {
          records++;
        }
      }
      expect(inQuotes).toBe(false);
      return records;
    };

    await fc.assert(
      fc.property(agencyArb, dateArb, orgArb, (agency, request_date, org_names) => {
        const result = {
          source: DataSourceName('doge'),
          endpoint: EndpointName('statistics'),
          data: { agency, request_date, org_names },
          meta: { hasMore: false },
        };
        const totalRows = agency.length + request_date.length + org_names.length;

        expect(formatDogeStatisticsSummary(result)).toBe(
          `doge.statistics: ${agency.length} agencies, ${request_date.length} dates, ${org_names.length} organizations`,
        );

        const md = formatDogeStatisticsMarkdown(result);
        expect(md).not.toContain('[object Object]');
        if (totalRows === 0) {
          expect(md).toBe('No results found.');
        } else {
          const expectedLines =
            (agency.length === 0 ? 2 : 3 + agency.length) +
            (request_date.length === 0 ? 2 : 3 + request_date.length) +
            (org_names.length === 0 ? 2 : 3 + org_names.length);
          const lines = md.split('\n');
          expect(lines).toHaveLength(expectedLines);
          expect(md).toContain('**Agencies**');
          expect(md).toContain('**Request Dates**');
          expect(md).toContain('**Organizations**');
          for (const line of lines) {
            if (!line.startsWith('| ')) continue;
            // Count unescaped pipes: every 2-column Markdown table row has exactly 3 unescaped pipes.
            let unescapedPipes = 0;
            let trailingBackslashes = 0;
            for (const ch of line) {
              if (ch === '\\') {
                trailingBackslashes++;
              } else {
                if (ch === '|' && trailingBackslashes % 2 === 0) unescapedPipes++;
                trailingBackslashes = 0;
              }
            }
            expect(unescapedPipes).toBe(3);
          }
          const allNullCells =
            agency.every((r) => r.agency_name === null && r.count === null) &&
            request_date.every((r) => r.date === null && r.count === null) &&
            org_names.every((r) => r.org_name === null && r.count === null);
          if (allNullCells) {
            expect(md).not.toContain('null');
          }
        }

        const csv = formatDogeStatisticsCsv(result);
        if (totalRows === 0) {
          expect(csv).toBe('');
        } else {
          expect(csv.startsWith('category,name,count\n')).toBe(true);
          expect(countCsvRecords(csv)).toBe(1 + totalRows);
        }
      }),
      { numRuns: 150 },
    );
  });
});
