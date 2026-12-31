import { err, ok, type Result } from '../shared/types.ts';
import {
  DEFAULT_TIMEOUT_MS,
  MAX_RETRIES,
  type PaginateOptions,
  type Query,
  type QueryError,
  type QueryRequest,
  type QueryResult,
  type QueryResultMeta,
  type RawParamValue,
  type SourceCatalog,
} from './nouns.ts';
import type { FetchHttp, Now, ReadEnv, Sleep, TransportFailure } from './ports.ts';
import {
  advancePagination,
  completeQuery,
  planRetry,
  prepareQuery,
  redactSecrets,
  stripContinuation,
  validateMaxPages,
} from './verbs.ts';

export const mapTransportFailure = (query: Query, failure: TransportFailure): QueryError => {
  const label = `${query.source}.${query.endpoint.name}`;
  switch (failure.reason) {
    case 'timeout': {
      const timeoutMs = query.httpRequest.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      return {
        kind: 'transport',
        reason: 'timeout',
        message: `request timed out after ${timeoutMs}ms for ${label}`,
      };
    }
    case 'network': {
      const detail = redactSecrets(failure.message, query.secrets);
      return {
        kind: 'transport',
        reason: 'network',
        message: `network error for ${label}: ${detail}`,
      };
    }
    default:
      return failure.reason satisfies never;
  }
};

export type ExecuteQueryPorts = {
  readonly fetchHttp: FetchHttp;
  readonly readEnv?: ReadEnv;
  readonly now?: Now;
  readonly sleep?: Sleep;
};

const defaultSleep: Sleep = async (ms) => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

/**
 * Imperative shell executing a read-only Query through the pure core and external ports:
 * validate & check credentials -> fetch with bounded retries -> validate upstream payload -> return Query Result.
 */
export const executeQuery = async (
  catalog: SourceCatalog,
  request: QueryRequest,
  ports: ExecuteQueryPorts,
): Promise<Result<QueryResult<unknown>, QueryError>> => {
  const prepared = prepareQuery(catalog, request, ports.readEnv);
  if (!prepared.ok) return prepared;

  const now: Now = ports.now ?? (() => new Date());
  const sleep: Sleep = ports.sleep ?? defaultSleep;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const response = await ports.fetchHttp(prepared.value.httpRequest);
    if (!response.ok) {
      return err(mapTransportFailure(prepared.value, response.error));
    }

    const decision = planRetry(prepared.value, response.value, attempt, now());
    switch (decision.action) {
      case 'retry':
        await sleep(decision.delayMs);
        continue;
      case 'fail':
        return err(decision.error);
      case 'complete':
        return completeQuery(prepared.value, response.value);
      default:
        return decision satisfies never;
    }
  }

  return err({
    kind: 'upstream',
    message: `exhausted retries for ${prepared.value.source}.${prepared.value.endpoint.name}`,
  });
};

const checkPaginatableEndpoint = (catalog: SourceCatalog, request: QueryRequest): Result<void, QueryError> => {
  const source = catalog.byIdentifier.get(request.source);
  if (source === undefined) return ok(undefined);
  const endpoint = source.endpoints.find((ep) => ep.name === request.endpoint);
  if (endpoint === undefined) return ok(undefined);
  if (endpoint.pagination === undefined) {
    return err({
      kind: 'validation',
      message: `endpoint "${source.name}.${endpoint.name}" does not support pagination`,
    });
  }
  return ok(undefined);
};

/**
 * Lazily yields each non-empty page of a paginated Query up to `maxPages`.
 * Refuses non-paginated Endpoints upfront (D21), stops before yielding empty trailing pages,
 * and yields the normalized error on mid-stream failure.
 */
export async function* paginatePages(
  catalog: SourceCatalog,
  request: QueryRequest,
  ports: ExecuteQueryPorts,
  options?: PaginateOptions,
): AsyncGenerator<Result<QueryResult<readonly unknown[]>, QueryError>> {
  const maxPagesResult = validateMaxPages(options?.maxPages);
  if (!maxPagesResult.ok) {
    yield maxPagesResult;
    return;
  }
  const paginatable = checkPaginatableEndpoint(catalog, request);
  if (!paginatable.ok) {
    yield paginatable;
    return;
  }
  const maxPages = maxPagesResult.value;

  let currentParams: Readonly<Record<string, RawParamValue>> = request.params;
  let pagesFetched = 0;

  while (true) {
    const page = await executeQuery(catalog, { ...request, params: currentParams }, ports);
    if (!page.ok) {
      yield page;
      return;
    }

    if (!Array.isArray(page.value.data)) {
      yield err({
        kind: 'upstream',
        message: `expected array payload for paginated endpoint ${page.value.source}.${page.value.endpoint}`,
      });
      return;
    }

    if (page.value.data.length === 0) {
      return;
    }

    pagesFetched++;
    const arrayPage: QueryResult<readonly unknown[]> = {
      source: page.value.source,
      endpoint: page.value.endpoint,
      data: page.value.data,
      meta: page.value.meta,
    };
    yield ok(arrayPage);

    const source = catalog.byIdentifier.get(page.value.source);
    const endpoint = source?.endpoints.find((ep) => ep.name === page.value.endpoint);
    if (endpoint === undefined) return;

    const step = advancePagination(endpoint, currentParams, arrayPage, pagesFetched, maxPages);
    if (!step.ok) {
      yield step;
      return;
    }

    switch (step.value.action) {
      case 'done':
      case 'truncated':
        return;
      case 'next':
        currentParams = step.value.nextParams;
        break;
      default:
        return step.value satisfies never;
    }
  }
}

/**
 * Collects all pages of a paginated Query up to `maxPages` into a single canonical Query Result.
 * Stops before empty trailing pages, marks `truncated: true` with `next` preserved at the cap,
 * and returns the normalized error without partial data if any page fails.
 */
export const collectPages = async (
  catalog: SourceCatalog,
  request: QueryRequest,
  ports: ExecuteQueryPorts,
  options?: PaginateOptions,
): Promise<Result<QueryResult<readonly unknown[]>, QueryError>> => {
  const maxPagesResult = validateMaxPages(options?.maxPages);
  if (!maxPagesResult.ok) return maxPagesResult;
  const paginatable = checkPaginatableEndpoint(catalog, request);
  if (!paginatable.ok) return paginatable;
  const maxPages = maxPagesResult.value;

  let currentParams: Readonly<Record<string, RawParamValue>> = request.params;
  let pagesFetched = 0;
  const collected: unknown[] = [];
  let lastSource = catalog.byIdentifier.get(request.source)?.name;
  let lastEndpoint = catalog.byIdentifier
    .get(request.source)
    ?.endpoints.find((ep) => ep.name === request.endpoint)?.name;
  let lastMeta: QueryResultMeta = { hasMore: false };

  while (true) {
    const page = await executeQuery(catalog, { ...request, params: currentParams }, ports);
    if (!page.ok) return page;

    if (!Array.isArray(page.value.data)) {
      return err({
        kind: 'upstream',
        message: `expected array payload for paginated endpoint ${page.value.source}.${page.value.endpoint}`,
      });
    }

    if (page.value.data.length === 0) {
      if (pagesFetched === 0) {
        return ok({
          source: page.value.source,
          endpoint: page.value.endpoint,
          data: [],
          meta: stripContinuation(page.value.meta),
        });
      }
      return ok({
        source: lastSource ?? page.value.source,
        endpoint: lastEndpoint ?? page.value.endpoint,
        data: collected,
        meta: stripContinuation(lastMeta),
      });
    }

    collected.push(...page.value.data);
    pagesFetched++;
    lastSource = page.value.source;
    lastEndpoint = page.value.endpoint;
    lastMeta = page.value.meta;

    const source = catalog.byIdentifier.get(page.value.source);
    const endpoint = source?.endpoints.find((ep) => ep.name === page.value.endpoint);
    if (endpoint === undefined) {
      return ok({
        source: page.value.source,
        endpoint: page.value.endpoint,
        data: collected,
        meta: stripContinuation(page.value.meta),
      });
    }

    const step = advancePagination(endpoint, currentParams, page.value, pagesFetched, maxPages);
    if (!step.ok) return step;

    switch (step.value.action) {
      case 'done':
      case 'truncated':
        return ok({
          source: page.value.source,
          endpoint: page.value.endpoint,
          data: collected,
          meta: step.value.meta,
        });
      case 'next':
        currentParams = step.value.nextParams;
        break;
      default:
        return step.value satisfies never;
    }
  }
};
