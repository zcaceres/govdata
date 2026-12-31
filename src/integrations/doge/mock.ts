import type { HttpResponse } from '../../query/nouns.ts';
import type { FetchHttp } from '../../query/ports.ts';
import { err, ok } from '../../shared/types.ts';
import {
  dogeContractFixtures,
  dogeGrantFixtures,
  dogeLeaseFixtures,
  dogeNullContractFixture,
  dogeNullGrantFixture,
  dogeNullLeaseFixture,
  dogeNullPaymentFixture,
  dogeNullStatisticsFixture,
  dogePaymentFixtures,
  dogeStatisticsFixture,
} from './fixtures.ts';
import {
  DOGE_MAX_PER_PAGE,
  DOGE_PAYMENTS_FILTER,
  DOGE_PAYMENTS_SORT_BY,
  DOGE_SAVINGS_SORT_BY,
  DOGE_SORT_ORDER,
  type DogePaymentWire,
  dogeContractsResponseSchema,
  dogeGrantsResponseSchema,
  dogeLeasesResponseSchema,
  dogePaymentsResponseSchema,
  dogeStatisticsResponseSchema,
} from './source.ts';

type DogeFault =
  | { readonly kind: 'status'; readonly status: number; readonly message: string }
  | { readonly kind: 'rate-limit'; readonly retryAfterSeconds?: number }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'network'; readonly message: string }
  | { readonly kind: 'malformed-json' }
  | { readonly kind: 'schema-drift' }
  | { readonly kind: 'null-fields' };

export type DogeMock = {
  readonly fetchHttp: FetchHttp;
  readonly nextStatus: (status: number, message: string) => void;
  readonly next429: (retryAfterSeconds?: number) => void;
  readonly next5xx: (status: number, count: number) => void;
  readonly nextTimeout: () => void;
  readonly nextNetworkError: (message: string) => void;
  readonly nextMalformedJson: () => void;
  readonly nextSchemaDrift: () => void;
  readonly nextNullFields: () => void;
  readonly nextEmptyTrailingPage: () => void;
};

const HTTP_5XX_MESSAGES: Readonly<Record<number, string>> = {
  500: "An error occurred while processing your request. We're on it.",
  502: 'Bad gateway',
  503: 'Service unavailable',
  504: 'Gateway timeout',
};

const ALLOWED_SAVINGS_PARAMS: ReadonlySet<string> = new Set(['sort_by', 'sort_order', 'page', 'per_page']);
const ALLOWED_PAYMENTS_PARAMS: ReadonlySet<string> = new Set([
  'sort_by',
  'sort_order',
  'page',
  'per_page',
  'filter',
  'filter_value',
]);

type SavingsQueryParams = {
  readonly sortBy?: 'savings' | 'value' | 'date';
  readonly sortOrder: 'asc' | 'desc';
  readonly page: number;
  readonly perPage: number;
};

type PaymentsQueryParams = {
  readonly sortBy?: 'amount' | 'date';
  readonly sortOrder: 'asc' | 'desc';
  readonly page: number;
  readonly perPage: number;
  readonly filter?: 'agency_name' | 'date' | 'org_name';
  readonly filterValue?: string;
};

const dogeBadRequest = (): HttpResponse => ({
  status: 400,
  body: JSON.stringify({
    success: false,
    message: 'Schema validation error. Please check the documentation and try again.',
  }),
});

const parsePositiveInt = (raw: string): number | undefined => {
  if (!/^\d+$/.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
};

const parseSavingsQueryParams = (searchParams: URLSearchParams): SavingsQueryParams | undefined => {
  for (const key of searchParams.keys()) {
    if (!ALLOWED_SAVINGS_PARAMS.has(key)) return undefined;
  }

  const rawSortBy = searchParams.get('sort_by');
  let sortBy: 'savings' | 'value' | 'date' | undefined;
  if (rawSortBy !== null) {
    const matched = DOGE_SAVINGS_SORT_BY.find((candidate) => candidate === rawSortBy);
    if (matched === undefined) return undefined;
    sortBy = matched;
  }

  const rawSortOrder = searchParams.get('sort_order');
  let sortOrder: 'asc' | 'desc' = 'desc';
  if (rawSortOrder !== null) {
    const matched = DOGE_SORT_ORDER.find((candidate) => candidate === rawSortOrder);
    if (matched === undefined) return undefined;
    sortOrder = matched;
  }

  const rawPage = searchParams.get('page');
  let page = 1;
  if (rawPage !== null) {
    const parsedPage = parsePositiveInt(rawPage);
    if (parsedPage === undefined) return undefined;
    page = parsedPage;
  }

  const rawPerPage = searchParams.get('per_page');
  let perPage = 100;
  if (rawPerPage !== null) {
    const parsedPerPage = parsePositiveInt(rawPerPage);
    if (parsedPerPage === undefined || parsedPerPage > DOGE_MAX_PER_PAGE) return undefined;
    perPage = parsedPerPage;
  }

  return {
    ...(sortBy !== undefined ? { sortBy } : {}),
    sortOrder,
    page,
    perPage,
  };
};

const parseUsDateMillis = (raw: string | null): number => {
  if (raw === null) return Number.NEGATIVE_INFINITY;
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(raw.trim());
  if (match === null) return Number.NEGATIVE_INFINITY;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const rawYear = Number(match[3]);
  const year = rawYear < 100 ? 2000 + rawYear : rawYear;
  return Date.UTC(year, month - 1, day);
};

const compareNullableNumbers = (a: number | null, b: number | null, direction: number): number => {
  if (a === b) return 0;
  if (a === null) return -1 * direction;
  if (b === null) return 1 * direction;
  return (a - b) * direction;
};

const compareNullableDates = (a: string | null, b: string | null, direction: number): number => {
  const am = parseUsDateMillis(a);
  const bm = parseUsDateMillis(b);
  if (am === bm) return 0;
  return (am - bm) * direction;
};

const sortSavings = <T extends { readonly savings: number | null; readonly value: number | null }>(
  items: readonly T[],
  getDate: (item: T) => string | null,
  params: SavingsQueryParams,
): readonly T[] => {
  if (params.sortBy === undefined) return [...items];
  const direction = params.sortOrder === 'asc' ? 1 : -1;
  const copy = [...items];
  copy.sort((a, b) => {
    switch (params.sortBy) {
      case 'savings':
        return compareNullableNumbers(a.savings, b.savings, direction);
      case 'value':
        return compareNullableNumbers(a.value, b.value, direction);
      case 'date':
        return compareNullableDates(getDate(a), getDate(b), direction);
      default:
        return 0;
    }
  });
  return copy;
};

const paginateFixture = <T>(
  items: readonly T[],
  page: number,
  perPage: number,
  emptyTrailingArmed: { active: boolean },
): { readonly slice: readonly T[]; readonly total_results: number; readonly pages: number } => {
  const totalResults = items.length;
  const basePages = totalResults === 0 ? 0 : Math.ceil(totalResults / perPage);
  const start = (page - 1) * perPage;
  const slice = items.slice(start, start + perPage);
  const wasArmed = emptyTrailingArmed.active;
  if (slice.length === 0 && emptyTrailingArmed.active) {
    emptyTrailingArmed.active = false;
  }
  return {
    slice,
    total_results: totalResults,
    pages: wasArmed ? basePages + 1 : basePages,
  };
};

const parsePaymentsQueryParams = (searchParams: URLSearchParams): PaymentsQueryParams | undefined => {
  for (const key of searchParams.keys()) {
    if (!ALLOWED_PAYMENTS_PARAMS.has(key)) return undefined;
  }

  const rawSortBy = searchParams.get('sort_by');
  let sortBy: 'amount' | 'date' | undefined;
  if (rawSortBy !== null) {
    const matched = DOGE_PAYMENTS_SORT_BY.find((candidate) => candidate === rawSortBy);
    if (matched === undefined) return undefined;
    sortBy = matched;
  }

  const rawSortOrder = searchParams.get('sort_order');
  let sortOrder: 'asc' | 'desc' = 'desc';
  if (rawSortOrder !== null) {
    const matched = DOGE_SORT_ORDER.find((candidate) => candidate === rawSortOrder);
    if (matched === undefined) return undefined;
    sortOrder = matched;
  }

  const rawPage = searchParams.get('page');
  let page = 1;
  if (rawPage !== null) {
    const parsedPage = parsePositiveInt(rawPage);
    if (parsedPage === undefined) return undefined;
    page = parsedPage;
  }

  const rawPerPage = searchParams.get('per_page');
  let perPage = 100;
  if (rawPerPage !== null) {
    const parsedPerPage = parsePositiveInt(rawPerPage);
    if (parsedPerPage === undefined || parsedPerPage > DOGE_MAX_PER_PAGE) return undefined;
    perPage = parsedPerPage;
  }

  const rawFilter = searchParams.get('filter');
  let filter: 'agency_name' | 'date' | 'org_name' | undefined;
  if (rawFilter !== null) {
    const matched = DOGE_PAYMENTS_FILTER.find((candidate) => candidate === rawFilter);
    if (matched === undefined) return undefined;
    filter = matched;
  }

  const rawFilterValue = searchParams.get('filter_value');

  return {
    ...(sortBy !== undefined ? { sortBy } : {}),
    sortOrder,
    page,
    perPage,
    ...(filter !== undefined ? { filter } : {}),
    ...(rawFilterValue !== null ? { filterValue: rawFilterValue } : {}),
  };
};

const filterPayments = (items: readonly DogePaymentWire[], params: PaymentsQueryParams): readonly DogePaymentWire[] => {
  if (params.filter === undefined || params.filterValue === undefined) return [...items];
  const target = params.filterValue;
  return items.filter((item) => {
    switch (params.filter) {
      case 'agency_name':
        return item.agency_name === target;
      case 'date':
        return item.payment_date === target;
      case 'org_name':
        return item.org_name === target;
      default:
        return true;
    }
  });
};

const sortPayments = (items: readonly DogePaymentWire[], params: PaymentsQueryParams): readonly DogePaymentWire[] => {
  if (params.sortBy === undefined) return [...items];
  const direction = params.sortOrder === 'asc' ? 1 : -1;
  const copy = [...items];
  copy.sort((a, b) => {
    switch (params.sortBy) {
      case 'amount':
        return compareNullableNumbers(a.payment_amt, b.payment_amt, direction);
      case 'date':
        return compareNullableDates(a.payment_date, b.payment_date, direction);
      default:
        return 0;
    }
  });
  return copy;
};

const serveEndpoint = (
  pathname: string,
  searchParams: URLSearchParams,
  emptyTrailingArmed: { active: boolean },
  useNullFields: boolean,
): HttpResponse => {
  if (pathname === '/payments/statistics') {
    if ([...searchParams.keys()].length > 0) return dogeBadRequest();
    const payload = {
      success: true as const,
      result: useNullFields ? dogeNullStatisticsFixture : dogeStatisticsFixture,
    };
    dogeStatisticsResponseSchema.parse(payload);
    return { status: 200, body: JSON.stringify(payload) };
  }

  if (pathname === '/payments') {
    const parsedParams = parsePaymentsQueryParams(searchParams);
    if (parsedParams === undefined) return dogeBadRequest();
    const sourceItems = useNullFields ? [dogeNullPaymentFixture] : dogePaymentFixtures;
    const filtered = filterPayments(sourceItems, parsedParams);
    const sorted = sortPayments(filtered, parsedParams);
    const paged = paginateFixture(sorted, parsedParams.page, parsedParams.perPage, emptyTrailingArmed);
    const payload = {
      success: true as const,
      result: { payments: paged.slice },
      meta: { total_results: paged.total_results, pages: paged.pages },
    };
    dogePaymentsResponseSchema.parse(payload);
    return { status: 200, body: JSON.stringify(payload) };
  }

  const parsedParams = parseSavingsQueryParams(searchParams);
  if (parsedParams === undefined) return dogeBadRequest();

  if (pathname === '/savings/grants') {
    const sourceItems = useNullFields ? [dogeNullGrantFixture] : dogeGrantFixtures;
    const sorted = sortSavings(sourceItems, (item) => item.date, parsedParams);
    const paged = paginateFixture(sorted, parsedParams.page, parsedParams.perPage, emptyTrailingArmed);
    const payload = {
      success: true as const,
      result: { grants: paged.slice },
      meta: { total_results: paged.total_results, pages: paged.pages },
    };
    dogeGrantsResponseSchema.parse(payload);
    return { status: 200, body: JSON.stringify(payload) };
  }

  if (pathname === '/savings/contracts') {
    const sourceItems = useNullFields ? [dogeNullContractFixture] : dogeContractFixtures;
    const sorted = sortSavings(sourceItems, (item) => item.deleted_date, parsedParams);
    const paged = paginateFixture(sorted, parsedParams.page, parsedParams.perPage, emptyTrailingArmed);
    const payload = {
      success: true as const,
      result: { contracts: paged.slice },
      meta: { total_results: paged.total_results, pages: paged.pages },
    };
    dogeContractsResponseSchema.parse(payload);
    return { status: 200, body: JSON.stringify(payload) };
  }

  if (pathname === '/savings/leases') {
    const sourceItems = useNullFields ? [dogeNullLeaseFixture] : dogeLeaseFixtures;
    const sorted = sortSavings(sourceItems, (item) => item.date, parsedParams);
    const paged = paginateFixture(sorted, parsedParams.page, parsedParams.perPage, emptyTrailingArmed);
    const payload = {
      success: true as const,
      result: { leases: paged.slice },
      meta: { total_results: paged.total_results, pages: paged.pages },
    };
    dogeLeasesResponseSchema.parse(payload);
    return { status: 200, body: JSON.stringify(payload) };
  }

  return {
    status: 404,
    body: JSON.stringify({ success: false, message: `Unknown DOGE endpoint ${pathname}` }),
  };
};

/** In-memory DOGE API mock validated against DOGE's OpenAPI 3.1 contract and real fixtures (D4, I6). */
export const createDogeMock = (): DogeMock => {
  const faultQueue: DogeFault[] = [];
  const emptyTrailingArmed = { active: false };

  return {
    nextStatus: (status, message) => {
      faultQueue.push({ kind: 'status', status, message });
    },

    next429: (retryAfterSeconds) => {
      faultQueue.push({
        kind: 'rate-limit',
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      });
    },

    next5xx: (status, count) => {
      const message = HTTP_5XX_MESSAGES[status] ?? `Upstream error ${status}`;
      for (let i = 0; i < count; i++) {
        faultQueue.push({ kind: 'status', status, message });
      }
    },

    nextTimeout: () => {
      faultQueue.push({ kind: 'timeout' });
    },

    nextNetworkError: (message) => {
      faultQueue.push({ kind: 'network', message });
    },

    nextMalformedJson: () => {
      faultQueue.push({ kind: 'malformed-json' });
    },

    nextSchemaDrift: () => {
      faultQueue.push({ kind: 'schema-drift' });
    },

    nextNullFields: () => {
      faultQueue.push({ kind: 'null-fields' });
    },

    nextEmptyTrailingPage: () => {
      emptyTrailingArmed.active = true;
    },

    fetchHttp: async (request) => {
      const fault = faultQueue.shift();
      let useNullFields = false;

      if (fault !== undefined) {
        switch (fault.kind) {
          case 'status':
            return ok({
              status: fault.status,
              body: JSON.stringify({ success: false, message: fault.message }),
            });
          case 'rate-limit':
            return ok({
              status: 429,
              body: JSON.stringify({ success: false, message: 'Rate limit exceeded. Please try again later.' }),
              ...(fault.retryAfterSeconds !== undefined
                ? { headers: { 'Retry-After': String(fault.retryAfterSeconds) } }
                : {}),
            });
          case 'timeout':
            return err({ reason: 'timeout', message: 'request timed out' });
          case 'network':
            return err({ reason: 'network', message: fault.message });
          case 'malformed-json':
            return ok({ status: 200, body: '{not-valid-doge-json' });
          case 'schema-drift':
            return ok({ status: 200, body: JSON.stringify({ drifted: true }) });
          case 'null-fields':
            useNullFields = true;
            break;
          default:
            return fault satisfies never;
        }
      }

      const url = new URL(request.url);
      return ok(serveEndpoint(url.pathname, url.searchParams, emptyTrailingArmed, useNullFields));
    },
  };
};
