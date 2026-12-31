import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DataSourceName, EndpointName } from '../shared/types.ts';
import { type DataSource, defineEndpoint, type QueryResult, type ResultFormatters } from './nouns.ts';
import { formatJson, formatResult, listSources } from './queries.ts';
import { buildCatalog } from './verbs.ts';

const makeSource = (name: string, aliases: readonly string[]): DataSource => ({
  name: DataSourceName(name),
  aliases,
  auth: { kind: 'none' },
  endpoints: [
    defineEndpoint({
      name: EndpointName('records'),
      description: 'Search records',
      params: {
        code: { kind: 'string', required: true, description: 'Classification code' },
      },
      responseFields: ['code', 'title'],
      buildRequest: () => ({ method: 'GET', url: 'https://example.gov/records' }),
      responseSchema: z.object({ items: z.array(z.object({ code: z.string(), title: z.string() })) }),
      extractResult: (parsed) => ({ data: parsed.items, meta: { hasMore: false } }),
    }),
  ],
});

describe('listSources (QC-1, D9, D20)', () => {
  it('projects registered Data Sources in registration order with canonical names, aliases, auth, and endpoint counts', () => {
    const built = buildCatalog([makeSource('sample-agency', ['sa']), makeSource('other-agency', [])]);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(listSources(built.value)).toEqual([
      { name: DataSourceName('sample-agency'), aliases: ['sa'], auth: { kind: 'none' }, endpointCount: 1 },
      { name: DataSourceName('other-agency'), aliases: [], auth: { kind: 'none' }, endpointCount: 1 },
    ]);
  });
});

describe('formatJson (QC-5, D7)', () => {
  it('serializes the canonical Query Result envelope as compact JSON', () => {
    const result: QueryResult<readonly { code: string }[]> = {
      source: DataSourceName('sample-agency'),
      endpoint: EndpointName('records'),
      data: [{ code: '00421' }],
      meta: { hasMore: false, totalCount: 1 },
    };

    expect(formatJson(result)).toBe(
      '{"source":"sample-agency","endpoint":"records","data":[{"code":"00421"}],"meta":{"hasMore":false,"totalCount":1}}',
    );
  });
});

describe('formatResult (QC-13, QC-14, D7, D19)', () => {
  const sparseResult: QueryResult<readonly Record<string, unknown>[]> = {
    source: DataSourceName('report-agency'),
    endpoint: EndpointName('sparse_rows'),
    data: [
      { id: 'r1', title: 'Clean Water', notes: null },
      { id: 'r2', title: 'Air "Check", West', notes: 'Line 1\nLine 2', category: 'water|air' },
    ],
    meta: { hasMore: false, totalCount: 2 },
  };

  it('formats sparse tabular rows as Markdown with full column union, empty null cells, and escaped pipes/newlines', () => {
    expect(formatResult(sparseResult, 'markdown')).toBe(
      [
        '| id | title | notes | category |',
        '| --- | --- | --- | --- |',
        '| r1 | Clean Water |  |  |',
        '| r2 | Air "Check", West | Line 1<br>Line 2 | water\\|air |',
      ].join('\n'),
    );
  });

  it('formats sparse tabular rows as RFC 4180 CSV with full column union and empty null cells', () => {
    expect(formatResult(sparseResult, 'csv')).toBe(
      ['id,title,notes,category', 'r1,Clean Water,,', 'r2,"Air ""Check"", West","Line 1\nLine 2",water|air'].join('\n'),
    );
  });

  it('formats summary text with counts, optional totalCount, and truncated flag', () => {
    expect(formatResult(sparseResult, 'summary')).toBe('report-agency.sparse_rows: 2 results (total: 2)');
    expect(
      formatResult(
        {
          source: DataSourceName('paged-agency'),
          endpoint: EndpointName('by_offset'),
          data: [{ id: '1' }],
          meta: { hasMore: true, truncated: true },
        },
        'summary',
      ),
    ).toBe('paged-agency.by_offset: 1 result [truncated]');
  });

  it('formats empty results consistently across json, markdown, csv, and summary', () => {
    const empty: QueryResult<readonly unknown[]> = {
      source: DataSourceName('report-agency'),
      endpoint: EndpointName('sparse_rows'),
      data: [],
      meta: { hasMore: false, totalCount: 0 },
    };

    expect(formatResult(empty, 'json')).toBe(
      '{"source":"report-agency","endpoint":"sparse_rows","data":[],"meta":{"hasMore":false,"totalCount":0}}',
    );
    expect(formatResult(empty, 'markdown')).toBe('No results found.');
    expect(formatResult(empty, 'csv')).toBe('');
    expect(formatResult(empty, 'summary')).toBe('report-agency.sparse_rows: 0 results');
  });

  it('formats single plain objects cleanly without [object Object]', () => {
    const single: QueryResult<Record<string, unknown>> = {
      source: DataSourceName('sample-agency'),
      endpoint: EndpointName('detail'),
      data: { code: '00421', note: null, meta: { nested: true } },
      meta: { hasMore: false },
    };

    const md = formatResult(single, 'markdown');
    expect(md).toBe(
      ['| Field | Value |', '| --- | --- |', '| code | 00421 |', '| note |  |', '| meta | {"nested":true} |'].join(
        '\n',
      ),
    );
    expect(md).not.toContain('[object Object]');
    expect(formatResult(single, 'summary')).toBe('sample-agency.detail: 1 result');
  });

  it('uses dedicated structured formatters for nested endpoints while preserving canonical json', () => {
    const nested: QueryResult<unknown> = {
      source: DataSourceName('report-agency'),
      endpoint: EndpointName('nested_profile'),
      data: { agency: 'CPSC', metrics: { recalls: 12, hazards: ['choking', 'fire'] } },
      meta: { hasMore: false },
    };
    const formatters: ResultFormatters = {
      markdown: () => 'Agency: CPSC\nRecalls: 12\nHazards: choking, fire',
      summary: () => 'report-agency.nested_profile: CPSC (12 recalls, 2 hazards)',
    };

    expect(formatResult(nested, 'markdown', formatters)).toBe('Agency: CPSC\nRecalls: 12\nHazards: choking, fire');
    expect(formatResult(nested, 'summary', formatters)).toBe(
      'report-agency.nested_profile: CPSC (12 recalls, 2 hazards)',
    );
    expect(formatResult(nested, 'json', formatters)).toBe(formatJson(nested));
  });

  it('escapes backslash-pipe runs in Markdown tables and treats empty plain objects consistently as 0 results (QC-13, QC-14, D19)', () => {
    const withBackslashPipe: QueryResult<readonly Record<string, unknown>[]> = {
      source: DataSourceName('report-agency'),
      endpoint: EndpointName('sparse_rows'),
      data: [{ a: 'foo\\|bar', b: 'x\\\\|y', c: 'end\\' }],
      meta: { hasMore: false },
    };
    expect(formatResult(withBackslashPipe, 'markdown')).toBe(
      ['| a | b | c |', '| --- | --- | --- |', '| foo\\\\\\|bar | x\\\\\\\\\\|y | end\\ |'].join('\n'),
    );

    const emptyObj: QueryResult<Record<string, unknown>> = {
      source: DataSourceName('sample-agency'),
      endpoint: EndpointName('detail'),
      data: {},
      meta: { hasMore: false },
    };
    expect(formatResult(emptyObj, 'markdown')).toBe('No results found.');
    expect(formatResult(emptyObj, 'csv')).toBe('');
    expect(formatResult(emptyObj, 'summary')).toBe('sample-agency.detail: 0 results');
  });

  it('preserves per-row verify_url across JSON, Markdown, and CSV and preserves meta.verifyUrl in JSON (QC-15, D7, D22)', () => {
    const withUrls: QueryResult<readonly Record<string, unknown>[]> = {
      source: DataSourceName('report-agency'),
      endpoint: EndpointName('filings'),
      data: [
        { id: 'f-1', title: 'Notice', verify_url: 'https://report-agency.mock.gov/filings/f-1' },
        { id: 'f-2', title: 'Air, West', verify_url: 'https://report-agency.mock.gov/filings/f-2?a=1&b=2|3' },
      ],
      meta: { hasMore: false, totalCount: 2, verifyUrl: 'https://report-agency.mock.gov/filings' },
    };

    expect(formatResult(withUrls, 'json')).toBe(
      JSON.stringify({
        source: 'report-agency',
        endpoint: 'filings',
        data: withUrls.data,
        meta: { hasMore: false, totalCount: 2, verifyUrl: 'https://report-agency.mock.gov/filings' },
      }),
    );

    expect(formatResult(withUrls, 'markdown')).toBe(
      [
        '| id | title | verify_url |',
        '| --- | --- | --- |',
        '| f-1 | Notice | https://report-agency.mock.gov/filings/f-1 |',
        '| f-2 | Air, West | https://report-agency.mock.gov/filings/f-2?a=1&b=2\\|3 |',
      ].join('\n'),
    );

    expect(formatResult(withUrls, 'csv')).toBe(
      [
        'id,title,verify_url',
        'f-1,Notice,https://report-agency.mock.gov/filings/f-1',
        'f-2,"Air, West",https://report-agency.mock.gov/filings/f-2?a=1&b=2|3',
      ].join('\n'),
    );
  });
});
