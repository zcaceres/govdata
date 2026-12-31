import { z } from 'zod';
import { type DataSource, defineEndpoint } from '../../query/nouns.ts';
import { DataSourceName, EndpointName } from '../../shared/types.ts';

export type SampleRecordFixture = {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly status: 'open' | 'closed';
  readonly active: boolean;
  readonly tags: readonly string[];
};

export const sampleRecordFixtures: readonly SampleRecordFixture[] = [
  {
    id: 'rec-1',
    code: '00421',
    title: 'Clean Water Grant',
    status: 'open',
    active: true,
    tags: ['water', 'grant'],
  },
  {
    id: 'rec-2',
    code: '00421',
    title: 'Water Infrastructure Audit',
    status: 'closed',
    active: false,
    tags: ['water', 'audit'],
  },
];

export type SecureReportFixture = {
  readonly id: string;
  readonly title: string;
};

export const secureReportFixtures: readonly SecureReportFixture[] = [
  {
    id: 'rpt-1',
    title: 'Quarterly Compliance Summary',
  },
];

export type PagedItemFixture = {
  readonly id: string;
  readonly name: string;
};

export const pagedItemFixtures: readonly PagedItemFixture[] = [
  { id: 'item-1', name: 'Alpha' },
  { id: 'item-2', name: 'Beta' },
  { id: 'item-3', name: 'Gamma' },
  { id: 'item-4', name: 'Delta' },
  { id: 'item-5', name: 'Epsilon' },
];

const recordWireSchema = z.object({
  code: z.string(),
  title: z.string(),
  status: z.enum(['open', 'closed']),
  active: z.boolean(),
});

const recordsResponseSchema = z.object({
  items: z.array(recordWireSchema),
  total: z.number().int().nonnegative(),
});

const detailResponseSchema = z.object({
  item: recordWireSchema,
});

const reportsResponseSchema = z.object({
  items: z.array(z.object({ id: z.string(), title: z.string() })),
  total: z.number().int().nonnegative(),
});

const pagedItemSchema = z.object({
  id: z.string(),
  name: z.string(),
});

const byPageResponseSchema = z.object({
  items: z.array(pagedItemSchema),
  page: z.number().int().min(1),
  total_pages: z.number().int().nonnegative(),
  total_count: z.number().int().nonnegative(),
});

const byOffsetResponseSchema = z.object({
  items: z.array(pagedItemSchema),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(1),
  has_more: z.boolean(),
});

const byHasNextResponseSchema = z.object({
  items: z.array(pagedItemSchema),
  page: z.number().int().min(1),
  has_next: z.boolean(),
});

const sparseRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  notes: z.string().nullable().optional(),
  category: z.string().optional(),
});

const sparseRowsResponseSchema = z.object({
  items: z.array(sparseRowSchema),
  total: z.number().int().nonnegative(),
});

const nestedProfileSchema = z.object({
  agency: z.string(),
  metrics: z.object({
    recalls: z.number().int().nonnegative(),
    hazards: z.array(z.string()),
  }),
});

const filingRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  verify_url: z.string().optional(),
});

const filingsResponseSchema = z.object({
  items: z.array(filingRowSchema),
  total: z.number().int().nonnegative(),
  include_urls: z.boolean(),
});

export const sparseRowFixtures: readonly z.infer<typeof sparseRowSchema>[] = [
  { id: 'r1', title: 'Clean Water', notes: null },
  { id: 'r2', title: 'Air "Check", West', notes: 'Line 1\nLine 2', category: 'water|air' },
];

export const nestedProfileFixture: z.infer<typeof nestedProfileSchema> = {
  agency: 'CPSC',
  metrics: {
    recalls: 12,
    hazards: ['choking', 'fire'],
  },
};

export const filingFixtures: readonly z.infer<typeof filingRowSchema>[] = [
  {
    id: 'f-1',
    title: 'Water Quality Notice',
    verify_url: 'https://report-agency.mock.gov/filings/f-1',
  },
  {
    id: 'f-2',
    title: 'Air & Emissions, West',
    verify_url: 'https://report-agency.mock.gov/filings/f-2?rev=2&fmt=html',
  },
];

export const sampleAgencySource: DataSource = {
  name: DataSourceName('sample-agency'),
  aliases: ['sa'],
  auth: { kind: 'none' },
  endpoints: [
    defineEndpoint({
      name: EndpointName('records'),
      description: 'Search sample agency records',
      params: {
        code: { kind: 'string', required: true, description: 'Leading-zero classification code' },
        limit: {
          kind: 'number',
          required: false,
          integer: true,
          min: 1,
          max: 100,
          description: 'Maximum records to return',
        },
        active: { kind: 'boolean', required: false, description: 'Filter to active records' },
        tags: { kind: 'string[]', required: false, description: 'Filter by one or more tags' },
        status: { kind: 'enum', required: false, values: ['open', 'closed'], description: 'Record status' },
      },
      responseFields: ['code', 'title', 'status', 'active'],
      buildRequest: (params) => {
        const url = new URL('https://sample-agency.mock.gov/records');
        if (typeof params.code === 'string') url.searchParams.set('code', params.code);
        if (typeof params.limit === 'number') url.searchParams.set('limit', String(params.limit));
        if (typeof params.active === 'boolean') url.searchParams.set('active', String(params.active));
        if (typeof params.status === 'string') url.searchParams.set('status', params.status);
        if (Array.isArray(params.tags)) {
          for (const tag of params.tags) {
            url.searchParams.append('tag', tag);
          }
        }
        return { method: 'GET', url: url.toString() };
      },
      responseSchema: recordsResponseSchema,
      extractResult: (parsed) => ({
        data: parsed.items,
        meta: { hasMore: false, totalCount: parsed.total },
      }),
    }),
    defineEndpoint({
      name: EndpointName('detail'),
      description: 'Fetch a single sample agency record by id',
      params: {
        id: { kind: 'string', required: true, description: 'Record identifier' },
      },
      responseFields: ['code', 'title', 'status', 'active'],
      buildRequest: (params) => {
        const id = typeof params.id === 'string' ? params.id : '';
        return { method: 'GET', url: `https://sample-agency.mock.gov/records/${encodeURIComponent(id)}` };
      },
      responseSchema: detailResponseSchema,
      extractResult: (parsed) => ({
        data: parsed.item,
        meta: { hasMore: false },
      }),
    }),
  ],
};

export const secureAgencySource: DataSource = {
  name: DataSourceName('secure-agency'),
  aliases: ['sec'],
  auth: { kind: 'required', envVar: 'SECURE_API_KEY' },
  endpoints: [
    defineEndpoint({
      name: EndpointName('reports'),
      description: 'List authenticated agency compliance reports',
      params: {},
      responseFields: ['id', 'title'],
      buildRequest: (_params, credential) => ({
        method: 'GET',
        url: 'https://secure-agency.mock.gov/reports',
        ...(credential !== undefined ? { headers: { 'X-API-KEY': credential } } : {}),
      }),
      responseSchema: reportsResponseSchema,
      extractResult: (parsed) => ({
        data: parsed.items,
        meta: { hasMore: false, totalCount: parsed.total },
      }),
    }),
  ],
};

export const pagedAgencySource: DataSource = {
  name: DataSourceName('paged-agency'),
  aliases: ['pg'],
  auth: { kind: 'none' },
  endpoints: [
    defineEndpoint({
      name: EndpointName('by_page'),
      description: 'Page-based endpoint reporting upstream totals',
      params: {
        page: { kind: 'number', required: false, integer: true, min: 1, description: '1-based page number' },
        per_page: { kind: 'number', required: false, integer: true, min: 1, max: 50, description: 'Items per page' },
      },
      responseFields: ['id', 'name'],
      pagination: { kind: 'page', pageParam: 'page' },
      buildRequest: (params) => {
        const url = new URL('https://paged-agency.mock.gov/by_page');
        url.searchParams.set('page', String(typeof params.page === 'number' ? params.page : 1));
        url.searchParams.set('per_page', String(typeof params.per_page === 'number' ? params.per_page : 2));
        return { method: 'GET', url: url.toString() };
      },
      responseSchema: byPageResponseSchema,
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
      name: EndpointName('by_offset'),
      description: 'Offset-based endpoint without upstream totals',
      params: {
        offset: { kind: 'number', required: false, integer: true, min: 0, description: 'Zero-based item offset' },
        limit: { kind: 'number', required: false, integer: true, min: 1, max: 50, description: 'Maximum items' },
      },
      responseFields: ['id', 'name'],
      pagination: { kind: 'offset', offsetParam: 'offset' },
      buildRequest: (params) => {
        const url = new URL('https://paged-agency.mock.gov/by_offset');
        url.searchParams.set('offset', String(typeof params.offset === 'number' ? params.offset : 0));
        url.searchParams.set('limit', String(typeof params.limit === 'number' ? params.limit : 2));
        return { method: 'GET', url: url.toString() };
      },
      responseSchema: byOffsetResponseSchema,
      extractResult: (parsed) => ({
        data: parsed.items,
        meta: {
          hasMore: parsed.has_more,
          ...(parsed.has_more
            ? { next: { kind: 'offset' as const, offset: parsed.offset + parsed.items.length } }
            : {}),
        },
      }),
    }),
    defineEndpoint({
      name: EndpointName('by_has_next'),
      description: 'Continuation-flag endpoint without upstream totals',
      params: {
        page: { kind: 'number', required: false, integer: true, min: 1, description: '1-based page number' },
        per_page: { kind: 'number', required: false, integer: true, min: 1, max: 50, description: 'Items per page' },
      },
      responseFields: ['id', 'name'],
      pagination: { kind: 'page', pageParam: 'page' },
      buildRequest: (params) => {
        const url = new URL('https://paged-agency.mock.gov/by_has_next');
        url.searchParams.set('page', String(typeof params.page === 'number' ? params.page : 1));
        url.searchParams.set('per_page', String(typeof params.per_page === 'number' ? params.per_page : 2));
        return { method: 'GET', url: url.toString() };
      },
      responseSchema: byHasNextResponseSchema,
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

export const reportAgencySource: DataSource = {
  name: DataSourceName('report-agency'),
  aliases: ['ra'],
  auth: { kind: 'none' },
  endpoints: [
    defineEndpoint({
      name: EndpointName('sparse_rows'),
      description: 'Tabular rows with sparse keys, null values, and special characters',
      params: {
        empty: { kind: 'boolean', required: false, description: 'Return an empty result set' },
      },
      responseFields: ['id', 'title', 'notes', 'category'],
      buildRequest: (params) => {
        const url = new URL('https://report-agency.mock.gov/sparse_rows');
        if (typeof params.empty === 'boolean') url.searchParams.set('empty', String(params.empty));
        return { method: 'GET', url: url.toString() };
      },
      responseSchema: sparseRowsResponseSchema,
      extractResult: (parsed) => ({
        data: parsed.items,
        meta: { hasMore: false, totalCount: parsed.total },
      }),
    }),
    defineEndpoint({
      name: EndpointName('nested_profile'),
      description: 'Nested non-tabular agency profile with dedicated structured renderers',
      params: {},
      responseFields: ['agency', 'metrics'],
      formatters: {
        markdown: (result) => {
          const parsed = nestedProfileSchema.safeParse(result.data);
          if (!parsed.success) return 'No results found.';
          return [
            `Agency: ${parsed.data.agency}`,
            `Recalls: ${parsed.data.metrics.recalls}`,
            `Hazards: ${parsed.data.metrics.hazards.join(', ')}`,
          ].join('\n');
        },
        summary: (result) => {
          const parsed = nestedProfileSchema.safeParse(result.data);
          if (!parsed.success) return `${result.source}.${result.endpoint}: 0 results`;
          return `${result.source}.${result.endpoint}: ${parsed.data.agency} (${parsed.data.metrics.recalls} recalls, ${parsed.data.metrics.hazards.length} hazards)`;
        },
      },
      buildRequest: () => ({ method: 'GET', url: 'https://report-agency.mock.gov/nested_profile' }),
      responseSchema: nestedProfileSchema,
      extractResult: (parsed) => ({
        data: parsed,
        meta: { hasMore: false },
      }),
    }),
    defineEndpoint({
      name: EndpointName('filings'),
      description: 'Agency filings with optional per-row and query-level provenance URLs',
      params: {
        include_urls: {
          kind: 'boolean',
          required: false,
          description: 'Include verifiable upstream URLs on records and metadata (defaults to true)',
        },
      },
      responseFields: ['id', 'title', 'verify_url'],
      buildRequest: (params) => {
        const url = new URL('https://report-agency.mock.gov/filings');
        if (typeof params.include_urls === 'boolean') {
          url.searchParams.set('include_urls', String(params.include_urls));
        }
        return { method: 'GET', url: url.toString() };
      },
      responseSchema: filingsResponseSchema,
      extractResult: (parsed, context) => ({
        data: parsed.items,
        meta: {
          hasMore: false,
          totalCount: parsed.total,
          ...(parsed.include_urls && context?.requestUrl !== undefined ? { verifyUrl: context.requestUrl } : {}),
        },
      }),
    }),
  ],
};
