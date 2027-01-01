import { z } from 'zod';
import {
  type DataSource,
  defineEndpoint,
  type HttpRequest,
  type ParamSchema,
  type QueryResult,
  type QueryResultMeta,
  type ResponseContext,
  type ValidatedParams,
} from '../../query/nouns.ts';
import { DataSourceName, EndpointName, err, ok } from '../../shared/types.ts';

export const DOGE_BASE_URL = 'https://api.doge.gov';

export const DOGE_SAVINGS_SORT_BY = ['savings', 'value', 'date'] as const;
export const DOGE_PAYMENTS_SORT_BY = ['amount', 'date'] as const;
export const DOGE_PAYMENTS_FILTER = ['agency_name', 'date', 'org_name'] as const;
export const DOGE_SORT_ORDER = ['asc', 'desc'] as const;
export const DOGE_MAX_PER_PAGE = 500;

export const dogeMetaSchema = z.object({
  total_results: z.number().int().nonnegative(),
  pages: z.number().int().nonnegative(),
});

export const dogeGrantWireSchema = z.object({
  date: z.string().nullable(),
  agency: z.string().nullable(),
  recipient: z.string().nullable(),
  value: z.number().nullable(),
  savings: z.number().nullable(),
  link: z.string().nullable(),
  description: z.string().nullable(),
});

export const dogeContractWireSchema = z.object({
  piid: z.string().nullable(),
  agency: z.string().nullable(),
  vendor: z.string().nullable(),
  value: z.number().nullable(),
  description: z.string().nullable(),
  fpds_status: z.string().nullable(),
  fpds_link: z.string().nullable(),
  deleted_date: z.string().nullable(),
  savings: z.number().nullable(),
});

export const dogeLeaseWireSchema = z.object({
  date: z.string().nullable(),
  location: z.string().nullable(),
  sq_ft: z.number().nullable(),
  description: z.string().nullable(),
  value: z.number().nullable(),
  savings: z.number().nullable(),
  agency: z.string().nullable(),
});

export const dogeGrantsResponseSchema = z.object({
  success: z.literal(true),
  result: z.object({
    grants: z.array(dogeGrantWireSchema),
  }),
  meta: dogeMetaSchema,
});

export const dogeContractsResponseSchema = z.object({
  success: z.literal(true),
  result: z.object({
    contracts: z.array(dogeContractWireSchema),
  }),
  meta: dogeMetaSchema,
});

export const dogeLeasesResponseSchema = z.object({
  success: z.literal(true),
  result: z.object({
    leases: z.array(dogeLeaseWireSchema),
  }),
  meta: dogeMetaSchema,
});

export const dogePaymentWireSchema = z.object({
  payment_date: z.string().nullable(),
  payment_amt: z.number().nullable(),
  agency_name: z.string().nullable(),
  award_description: z.string().nullable(),
  fain: z.string().nullable(),
  recipient_justification: z.string().nullable(),
  agency_lead_justification: z.string().nullable(),
  org_name: z.string().nullable(),
  generated_unique_award_id: z.string().nullable(),
});

export const dogePaymentsResponseSchema = z.object({
  success: z.literal(true),
  result: z.object({
    payments: z.array(dogePaymentWireSchema),
  }),
  meta: dogeMetaSchema,
});

export const dogeAgencyStatSchema = z.object({
  agency_name: z.string().nullable(),
  count: z.number().nullable(),
});

export const dogeRequestDateStatSchema = z.object({
  date: z.string().nullable(),
  count: z.number().nullable(),
});

export const dogeOrgNameStatSchema = z.object({
  org_name: z.string().nullable(),
  count: z.number().nullable(),
});

export const dogeStatisticsDataSchema = z.object({
  agency: z.array(dogeAgencyStatSchema),
  request_date: z.array(dogeRequestDateStatSchema),
  org_names: z.array(dogeOrgNameStatSchema),
});

export const dogeStatisticsResponseSchema = z.object({
  success: z.literal(true),
  result: dogeStatisticsDataSchema,
});

export const dogeGrantOutputSchema: z.ZodType<DogeGrant> = dogeGrantWireSchema
  .extend({ verify_url: z.string().optional() })
  .transform(({ verify_url, ...rest }): DogeGrant => (verify_url !== undefined ? { ...rest, verify_url } : rest));

export const dogeContractOutputSchema: z.ZodType<DogeContract> = dogeContractWireSchema
  .extend({ verify_url: z.string().optional() })
  .transform(({ verify_url, ...rest }): DogeContract => (verify_url !== undefined ? { ...rest, verify_url } : rest));

export type DogeMeta = z.infer<typeof dogeMetaSchema>;
export type DogeGrantWire = z.infer<typeof dogeGrantWireSchema>;
export type DogeContractWire = z.infer<typeof dogeContractWireSchema>;
export type DogeLeaseWire = z.infer<typeof dogeLeaseWireSchema>;
export type DogePaymentWire = z.infer<typeof dogePaymentWireSchema>;
export type DogePayment = DogePaymentWire;
export type DogeStatistics = z.infer<typeof dogeStatisticsDataSchema>;

export type DogeGrant = DogeGrantWire & {
  readonly verify_url?: string;
};

export type DogeContract = DogeContractWire & {
  readonly verify_url?: string;
};

export type DogeLease = DogeLeaseWire;

const hasAsciiControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

/** Validates and normalizes an optional upstream link into a public HTTP(S) provenance URL (D22, D27). */
export const extractValidHttpUrl = (candidate: string | null | undefined): string | undefined => {
  if (candidate === null || candidate === undefined) return undefined;
  const trimmed = candidate.trim();
  if (trimmed === '' || hasAsciiControlChar(trimmed)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  if (parsed.username !== '' || parsed.password !== '') return undefined;
  return trimmed;
};

const savingsParamSchema: ParamSchema = {
  sort_by: {
    kind: 'enum',
    required: false,
    values: DOGE_SAVINGS_SORT_BY,
    description: 'Field to sort results by',
  },
  sort_order: {
    kind: 'enum',
    required: false,
    values: DOGE_SORT_ORDER,
    description: 'Sort direction',
  },
  page: {
    kind: 'number',
    required: false,
    integer: true,
    min: 1,
    description: '1-based page number (minimum 1, default 1)',
  },
  per_page: {
    kind: 'number',
    required: false,
    integer: true,
    min: 1,
    max: DOGE_MAX_PER_PAGE,
    description: 'Items per page (1 to 500, default 100)',
  },
};

const buildSavingsRequest = (path: string, params: ValidatedParams): HttpRequest => {
  const url = new URL(`${DOGE_BASE_URL}${path}`);
  if (typeof params.sort_by === 'string') url.searchParams.set('sort_by', params.sort_by);
  if (typeof params.sort_order === 'string') url.searchParams.set('sort_order', params.sort_order);
  if (typeof params.page === 'number') url.searchParams.set('page', String(params.page));
  if (typeof params.per_page === 'number') url.searchParams.set('per_page', String(params.per_page));
  return { method: 'GET', url: url.toString() };
};

const readCurrentPage = (context?: ResponseContext): number => {
  if (context === undefined) return 1;
  try {
    const raw = new URL(context.requestUrl).searchParams.get('page');
    if (raw === null) return 1;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
  } catch {
    return 1;
  }
};

const buildPaginatedMeta = (itemCount: number, upstreamMeta: DogeMeta, context?: ResponseContext): QueryResultMeta => {
  const currentPage = readCurrentPage(context);
  const hasMore = itemCount > 0 && currentPage < upstreamMeta.pages;
  return {
    hasMore,
    ...(hasMore ? { next: { kind: 'page' as const, page: currentPage + 1 } } : {}),
    totalCount: upstreamMeta.total_results,
    totalPages: upstreamMeta.pages,
    ...(context !== undefined ? { verifyUrl: context.requestUrl } : {}),
  };
};

const grantsEndpoint = defineEndpoint({
  name: EndpointName('grants'),
  description: 'List cancelled federal grants with savings data',
  params: savingsParamSchema,
  responseFields: ['date', 'agency', 'recipient', 'value', 'savings', 'link', 'description', 'verify_url'],
  pagination: { kind: 'page', pageParam: 'page' },
  buildRequest: (params) => buildSavingsRequest('/savings/grants', params),
  responseSchema: dogeGrantsResponseSchema,
  extractResult: (parsed, context): { readonly data: readonly DogeGrant[]; readonly meta: QueryResultMeta } => {
    const data: readonly DogeGrant[] = parsed.result.grants.map((grant) => {
      const verifyUrl = extractValidHttpUrl(grant.link);
      return verifyUrl !== undefined ? { ...grant, verify_url: verifyUrl } : { ...grant };
    });
    return {
      data,
      meta: buildPaginatedMeta(data.length, parsed.meta, context),
    };
  },
});

const contractsEndpoint = defineEndpoint({
  name: EndpointName('contracts'),
  description: 'List cancelled federal contracts with savings data',
  params: savingsParamSchema,
  responseFields: [
    'piid',
    'agency',
    'vendor',
    'value',
    'description',
    'fpds_status',
    'fpds_link',
    'deleted_date',
    'savings',
    'verify_url',
  ],
  pagination: { kind: 'page', pageParam: 'page' },
  buildRequest: (params) => buildSavingsRequest('/savings/contracts', params),
  responseSchema: dogeContractsResponseSchema,
  extractResult: (parsed, context): { readonly data: readonly DogeContract[]; readonly meta: QueryResultMeta } => {
    const data: readonly DogeContract[] = parsed.result.contracts.map((contract) => {
      const verifyUrl = extractValidHttpUrl(contract.fpds_link);
      return verifyUrl !== undefined ? { ...contract, verify_url: verifyUrl } : { ...contract };
    });
    return {
      data,
      meta: buildPaginatedMeta(data.length, parsed.meta, context),
    };
  },
});

const leasesEndpoint = defineEndpoint({
  name: EndpointName('leases'),
  description: 'List cancelled federal leases with savings data',
  params: savingsParamSchema,
  responseFields: ['date', 'location', 'sq_ft', 'description', 'value', 'savings', 'agency'],
  pagination: { kind: 'page', pageParam: 'page' },
  buildRequest: (params) => buildSavingsRequest('/savings/leases', params),
  responseSchema: dogeLeasesResponseSchema,
  extractResult: (parsed, context): { readonly data: readonly DogeLease[]; readonly meta: QueryResultMeta } => ({
    data: parsed.result.leases.map((lease) => ({ ...lease })),
    meta: buildPaginatedMeta(parsed.result.leases.length, parsed.meta, context),
  }),
});

const paymentsParamSchema: ParamSchema = {
  sort_by: {
    kind: 'enum',
    required: false,
    values: DOGE_PAYMENTS_SORT_BY,
    description: 'Field to sort results by',
  },
  sort_order: {
    kind: 'enum',
    required: false,
    values: DOGE_SORT_ORDER,
    description: 'Sort direction',
  },
  page: {
    kind: 'number',
    required: false,
    integer: true,
    min: 1,
    description: '1-based page number (minimum 1, default 1)',
  },
  per_page: {
    kind: 'number',
    required: false,
    integer: true,
    min: 1,
    max: DOGE_MAX_PER_PAGE,
    description: 'Items per page (1 to 500, default 100)',
  },
  filter: {
    kind: 'enum',
    required: false,
    values: DOGE_PAYMENTS_FILTER,
    description: 'Field to filter payments by (requires filter_value)',
  },
  filter_value: {
    kind: 'string',
    required: false,
    description: 'Value to match for filter (requires filter)',
  },
};

const paymentsEndpoint = defineEndpoint({
  name: EndpointName('payments'),
  description: 'List federal payment line items with filtering support',
  params: paymentsParamSchema,
  responseFields: [
    'payment_date',
    'payment_amt',
    'agency_name',
    'award_description',
    'fain',
    'recipient_justification',
    'agency_lead_justification',
    'org_name',
    'generated_unique_award_id',
  ],
  pagination: { kind: 'page', pageParam: 'page' },
  validateParams: (params) => {
    const hasFilter = params.filter !== undefined;
    const hasFilterValue = params.filter_value !== undefined;
    if (hasFilter && !hasFilterValue) {
      return err('parameter "filter_value" is required when "filter" is provided');
    }
    if (!hasFilter && hasFilterValue) {
      return err('parameter "filter" is required when "filter_value" is provided');
    }
    if (typeof params.filter_value === 'string' && params.filter_value.trim() === '') {
      return err('parameter "filter_value" cannot be blank');
    }
    return ok(undefined);
  },
  buildRequest: (params) => {
    const url = new URL(`${DOGE_BASE_URL}/payments`);
    if (typeof params.sort_by === 'string') url.searchParams.set('sort_by', params.sort_by);
    if (typeof params.sort_order === 'string') url.searchParams.set('sort_order', params.sort_order);
    if (typeof params.page === 'number') url.searchParams.set('page', String(params.page));
    if (typeof params.per_page === 'number') url.searchParams.set('per_page', String(params.per_page));
    if (typeof params.filter === 'string') url.searchParams.set('filter', params.filter);
    if (typeof params.filter_value === 'string') url.searchParams.set('filter_value', params.filter_value);
    return { method: 'GET', url: url.toString() };
  },
  responseSchema: dogePaymentsResponseSchema,
  extractResult: (parsed, context): { readonly data: readonly DogePayment[]; readonly meta: QueryResultMeta } => ({
    data: parsed.result.payments.map((payment) => ({ ...payment })),
    meta: buildPaginatedMeta(parsed.result.payments.length, parsed.meta, context),
  }),
});

const stringifyStatCell = (value: string | number | null): string => {
  if (value === null) return '';
  return typeof value === 'string' ? value : String(value);
};

const escapeMarkdownCell = (text: string): string =>
  text
    .replace(/(\\*)\|/g, '$1$1\\|')
    .replaceAll('\r\n', '<br>')
    .replaceAll('\r', '<br>')
    .replaceAll('\n', '<br>');

const escapeCsvCell = (text: string): string => {
  if (/[,"\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
};

const renderStatSectionMarkdown = (
  title: string,
  nameColumn: string,
  rows: readonly { readonly name: string | null; readonly count: number | null }[],
): readonly string[] => {
  if (rows.length === 0) {
    return [`**${title}**`, 'No results found.'];
  }
  return [
    `**${title}**`,
    `| ${nameColumn} | count |`,
    '| --- | --- |',
    ...rows.map(
      (row) =>
        `| ${escapeMarkdownCell(stringifyStatCell(row.name))} | ${escapeMarkdownCell(stringifyStatCell(row.count))} |`,
    ),
  ];
};

/** Renders DOGE payment statistics as three headed Markdown tables (D7, D19, D28). */
export const formatDogeStatisticsMarkdown = (result: QueryResult<unknown>): string => {
  const parsed = dogeStatisticsDataSchema.safeParse(result.data);
  if (!parsed.success) return 'No results found.';
  const { agency, request_date, org_names } = parsed.data;
  if (agency.length === 0 && request_date.length === 0 && org_names.length === 0) {
    return 'No results found.';
  }
  return [
    ...renderStatSectionMarkdown(
      'Agencies',
      'agency_name',
      agency.map((row) => ({ name: row.agency_name, count: row.count })),
    ),
    ...renderStatSectionMarkdown(
      'Request Dates',
      'date',
      request_date.map((row) => ({ name: row.date, count: row.count })),
    ),
    ...renderStatSectionMarkdown(
      'Organizations',
      'org_name',
      org_names.map((row) => ({ name: row.org_name, count: row.count })),
    ),
  ].join('\n');
};

/** Renders DOGE payment statistics as flat category,name,count RFC 4180 CSV rows (D7, D19, D28). */
export const formatDogeStatisticsCsv = (result: QueryResult<unknown>): string => {
  const parsed = dogeStatisticsDataSchema.safeParse(result.data);
  if (!parsed.success) return '';
  const { agency, request_date, org_names } = parsed.data;
  if (agency.length === 0 && request_date.length === 0 && org_names.length === 0) {
    return '';
  }
  const rows: string[] = ['category,name,count'];
  for (const item of agency) {
    rows.push(
      `agency,${escapeCsvCell(stringifyStatCell(item.agency_name))},${escapeCsvCell(stringifyStatCell(item.count))}`,
    );
  }
  for (const item of request_date) {
    rows.push(
      `request_date,${escapeCsvCell(stringifyStatCell(item.date))},${escapeCsvCell(stringifyStatCell(item.count))}`,
    );
  }
  for (const item of org_names) {
    rows.push(
      `org_names,${escapeCsvCell(stringifyStatCell(item.org_name))},${escapeCsvCell(stringifyStatCell(item.count))}`,
    );
  }
  return rows.join('\n');
};

/** Renders DOGE payment statistics as a concise section-count summary line (D7, D28). */
export const formatDogeStatisticsSummary = (result: QueryResult<unknown>): string => {
  const parsed = dogeStatisticsDataSchema.safeParse(result.data);
  if (!parsed.success) return `${result.source}.${result.endpoint}: 0 results`;
  const { agency, request_date, org_names } = parsed.data;
  return `${result.source}.${result.endpoint}: ${agency.length} agencies, ${request_date.length} dates, ${org_names.length} organizations`;
};

const statisticsEndpoint = defineEndpoint({
  name: EndpointName('statistics'),
  description: 'Payment counts aggregated by agency, request date, and organization',
  params: {},
  responseFields: ['agency', 'request_date', 'org_names'],
  formatters: {
    markdown: formatDogeStatisticsMarkdown,
    csv: formatDogeStatisticsCsv,
    summary: formatDogeStatisticsSummary,
    isEmpty: (result) => {
      const parsed = dogeStatisticsDataSchema.safeParse(result.data);
      if (!parsed.success) return true;
      return (
        parsed.data.agency.length === 0 && parsed.data.request_date.length === 0 && parsed.data.org_names.length === 0
      );
    },
  },
  buildRequest: () => ({ method: 'GET', url: `${DOGE_BASE_URL}/payments/statistics` }),
  responseSchema: dogeStatisticsResponseSchema,
  extractResult: (parsed, context): { readonly data: DogeStatistics; readonly meta: QueryResultMeta } => ({
    data: {
      agency: parsed.result.agency.map((row) => ({ ...row })),
      request_date: parsed.result.request_date.map((row) => ({ ...row })),
      org_names: parsed.result.org_names.map((row) => ({ ...row })),
    },
    meta: {
      hasMore: false,
      ...(context !== undefined ? { verifyUrl: context.requestUrl } : {}),
    },
  }),
});

export const dogeSource: DataSource = {
  name: DataSourceName('doge'),
  aliases: [],
  auth: { kind: 'none' },
  endpoints: [grantsEndpoint, contractsEndpoint, leasesEndpoint, paymentsEndpoint, statisticsEndpoint],
};
