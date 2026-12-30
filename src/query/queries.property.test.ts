import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DataSourceName, EndpointName } from '../shared/types.ts';
import type { QueryResult } from './nouns.ts';
import { formatResult } from './queries.ts';

/** Strict RFC 4180 CSV parser used as a round-trip oracle for property tests. */
const parseRfc4180 = (csv: string): string[][] => {
  if (csv === '') return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  while (i < csv.length) {
    const ch = csv[i] ?? '';
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        field += ch;
        i++;
      }
    } else if (ch === '"') {
      inQuotes = true;
      i++;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      i++;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else {
      field += ch;
      i++;
    }
  }
  row.push(field);
  rows.push(row);
  return rows;
};

/** Counts unescaped `|` separators on a Markdown table line using strict backslash-parity rules. */
const countUnescapedPipes = (line: string): number => {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '|') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) {
      backslashes++;
    }
    if (backslashes % 2 === 0) count++;
  }
  return count;
};

const safeKey = fc
  .oneof(fc.stringMatching(/^[a-z][a-z0-9_]{0,8}$/), fc.constantFrom('col|1', 'col\\|2', 'col,3', 'col"4', 'col\n5'))
  .filter((k) => k !== '__proto__' && k !== 'constructor');

const cellValue = fc.oneof(
  fc.constant(null),
  fc.constant(undefined),
  fc.integer({ min: -1000, max: 1000 }),
  fc.boolean(),
  fc.string({ maxLength: 20 }),
  fc.constantFrom('a|b', 'foo\\|bar', 'x\\\\|y', 'end\\', 'line1\nline2', 'say "hi", now', 'a\r\nb', ''),
  fc.record({ nested: fc.integer({ min: 0, max: 9 }) }),
);

const sparseRowsArb = fc.uniqueArray(safeKey, { minLength: 1, maxLength: 5 }).chain((allKeys) =>
  fc.array(
    fc.subarray(allKeys, { minLength: 1 }).chain((rowKeys) =>
      fc.tuple(...rowKeys.map((k) => cellValue.map((v) => [k, v] as const))).map((entries) => {
        const obj: Record<string, unknown> = {};
        for (const [k, v] of entries) obj[k] = v;
        return obj;
      }),
    ),
    { minLength: 1, maxLength: 8 },
  ),
);

describe('formatResult invariants (property tests)', () => {
  it('D7, D19: Markdown tables compute the full column union, keep exact row count, and escape pipes/backslashes/newlines without [object Object]', async () => {
    await fc.assert(
      fc.property(sparseRowsArb, (rows) => {
        const result: QueryResult<readonly Record<string, unknown>[]> = {
          source: DataSourceName('prop-source'),
          endpoint: EndpointName('rows'),
          data: rows,
          meta: { hasMore: false },
        };

        const expectedCols: string[] = [];
        for (const row of rows) {
          for (const key of Object.keys(row)) {
            if (!expectedCols.includes(key)) expectedCols.push(key);
          }
        }

        const md = formatResult(result, 'markdown');
        const lines = md.split('\n');
        expect(lines).toHaveLength(rows.length + 2);
        expect(md).not.toContain('[object Object]');

        const expectedPipes = expectedCols.length + 1;
        for (const line of lines) {
          expect(countUnescapedPipes(line)).toBe(expectedPipes);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('D7, D19: CSV output round-trips losslessly through an RFC 4180 parser with full column union and empty null cells', async () => {
    await fc.assert(
      fc.property(sparseRowsArb, (rows) => {
        const result: QueryResult<readonly Record<string, unknown>[]> = {
          source: DataSourceName('prop-source'),
          endpoint: EndpointName('rows'),
          data: rows,
          meta: { hasMore: false },
        };

        const expectedCols: string[] = [];
        for (const row of rows) {
          for (const key of Object.keys(row)) {
            if (!expectedCols.includes(key)) expectedCols.push(key);
          }
        }

        const csv = formatResult(result, 'csv');
        expect(csv).not.toContain('[object Object]');

        const parsed = parseRfc4180(csv);
        expect(parsed).toHaveLength(rows.length + 1);
        expect(parsed[0]).toEqual(expectedCols);

        rows.forEach((row, rowIndex) => {
          const expectedRow = expectedCols.map((col) => {
            const val = Object.hasOwn(row, col) ? row[col] : undefined;
            if (val === null || val === undefined) return '';
            if (typeof val === 'string') return val;
            if (typeof val === 'number' || typeof val === 'boolean') return String(val);
            return JSON.stringify(val);
          });
          expect(parsed[rowIndex + 1]).toEqual(expectedRow);
        });
      }),
      { numRuns: 150 },
    );
  });

  it('D7, D19: single plain objects and non-record arrays format without [object Object] and round-trip cleanly in CSV', async () => {
    const singleObjArb = fc.uniqueArray(safeKey, { minLength: 1, maxLength: 5 }).chain((keys) =>
      fc.tuple(...keys.map((k) => cellValue.map((v) => [k, v] as const))).map((entries) => {
        const obj: Record<string, unknown> = {};
        for (const [k, v] of entries) obj[k] = v;
        return obj;
      }),
    );

    await fc.assert(
      fc.property(singleObjArb, (obj) => {
        const result: QueryResult<Record<string, unknown>> = {
          source: DataSourceName('prop-source'),
          endpoint: EndpointName('detail'),
          data: obj,
          meta: { hasMore: false },
        };
        const keys = Object.keys(obj);
        const md = formatResult(result, 'markdown');
        expect(md).not.toContain('[object Object]');
        const mdLines = md.split('\n');
        expect(mdLines).toHaveLength(keys.length + 2);
        for (const line of mdLines) expect(countUnescapedPipes(line)).toBe(3);

        const csv = formatResult(result, 'csv');
        expect(csv).not.toContain('[object Object]');
        const parsed = parseRfc4180(csv);
        expect(parsed).toHaveLength(2);
        expect(parsed[0]).toEqual(keys);
      }),
      { numRuns: 100 },
    );

    const primitiveArrayArb = fc.array(cellValue, { minLength: 1, maxLength: 6 });
    await fc.assert(
      fc.property(primitiveArrayArb, (items) => {
        const result: QueryResult<readonly unknown[]> = {
          source: DataSourceName('prop-source'),
          endpoint: EndpointName('values'),
          data: items,
          meta: { hasMore: false },
        };
        const md = formatResult(result, 'markdown');
        expect(md).not.toContain('[object Object]');
        for (const line of md.split('\n')) {
          expect(countUnescapedPipes(line)).toBeGreaterThanOrEqual(2);
        }
        const csv = formatResult(result, 'csv');
        expect(csv).not.toContain('[object Object]');
        const parsed = parseRfc4180(csv);
        expect(parsed).toHaveLength(items.length + 1);
      }),
      { numRuns: 100 },
    );
  });
});
