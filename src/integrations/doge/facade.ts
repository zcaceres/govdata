import { z } from 'zod';
import { collectPages, type ExecuteQueryPorts, executeQuery, paginatePages } from '../../query/executor.ts';
import type {
  EndpointInspection,
  PaginateOptions,
  ParamSpec,
  QueryError,
  QueryResult,
  RawParamValue,
  SourceCatalog,
  SourceInspection,
} from '../../query/nouns.ts';
import { buildCatalog, inspectEndpoint } from '../../query/verbs.ts';
import { err, ok, type Result } from '../../shared/types.ts';
import { createFetchHttp } from '../http/fetch.ts';
import {
  type DOGE_PAYMENTS_FILTER,
  type DOGE_PAYMENTS_SORT_BY,
  type DOGE_SAVINGS_SORT_BY,
  type DOGE_SORT_ORDER,
  type DogeContract,
  type DogeGrant,
  type DogeLease,
  type DogePayment,
  type DogeStatistics,
  dogeContractOutputSchema,
  dogeGrantOutputSchema,
  dogeLeaseWireSchema,
  dogePaymentWireSchema,
  dogeSource,
  dogeStatisticsDataSchema,
} from './source.ts';

export type DogeEndpointName = 'grants' | 'contracts' | 'leases' | 'payments' | 'statistics';

export type DogeSavingsParams = {
  readonly sort_by?: (typeof DOGE_SAVINGS_SORT_BY)[number];
  readonly sort_order?: (typeof DOGE_SORT_ORDER)[number];
  readonly page?: number;
  readonly per_page?: number;
};

export type DogePaymentsParams = {
  readonly sort_by?: (typeof DOGE_PAYMENTS_SORT_BY)[number];
  readonly sort_order?: (typeof DOGE_SORT_ORDER)[number];
  readonly page?: number;
  readonly per_page?: number;
  readonly filter?: (typeof DOGE_PAYMENTS_FILTER)[number];
  readonly filter_value?: string;
};

export type DogePaginatedMethod<TParams, TItem> = {
  (params?: TParams): Promise<Result<QueryResult<readonly TItem[]>, QueryError>>;
  readonly pages: (
    params?: TParams,
    options?: PaginateOptions,
  ) => AsyncGenerator<Result<QueryResult<readonly TItem[]>, QueryError>>;
  readonly all: (
    params?: TParams,
    options?: PaginateOptions,
  ) => Promise<Result<QueryResult<readonly TItem[]>, QueryError>>;
};

export type DogeClient = {
  readonly grants: DogePaginatedMethod<DogeSavingsParams, DogeGrant>;
  readonly contracts: DogePaginatedMethod<DogeSavingsParams, DogeContract>;
  readonly leases: DogePaginatedMethod<DogeSavingsParams, DogeLease>;
  readonly payments: DogePaginatedMethod<DogePaymentsParams, DogePayment>;
  readonly statistics: () => Promise<Result<QueryResult<DogeStatistics>, QueryError>>;
  readonly inspectEndpoint: (endpoint?: DogeEndpointName) => Result<SourceInspection | EndpointInspection, QueryError>;
};

const dogeCatalog: SourceCatalog = (() => {
  const built = buildCatalog([dogeSource]);
  if (!built.ok) {
    throw new Error(`invalid static doge catalog: ${built.error.message}`);
  }
  return built.value;
})();

const safeDescribeValue = (value: unknown): string => {
  try {
    return String(value);
  } catch {
    return '[object]';
  }
};

const invalidParamTypeError = (name: string, spec: ParamSpec, value: unknown): QueryError => {
  switch (spec.kind) {
    case 'string':
      return { kind: 'validation', message: `parameter "${name}" must be a string` };
    case 'number':
      return {
        kind: 'validation',
        message: `parameter "${name}" must be a finite number (got "${safeDescribeValue(value)}")`,
      };
    case 'boolean':
      return {
        kind: 'validation',
        message: `parameter "${name}" must be "true" or "false" (got "${safeDescribeValue(value)}")`,
      };
    case 'enum':
      return {
        kind: 'validation',
        message: `parameter "${name}" must be one of: ${spec.values.join(', ')} (got "${safeDescribeValue(value)}")`,
      };
    case 'string[]':
      return { kind: 'validation', message: `parameter "${name}" must be a list of strings` };
    default:
      return spec satisfies never;
  }
};

const toRawParams = (
  endpoint: Exclude<DogeEndpointName, 'statistics'>,
  params: unknown,
): Result<Readonly<Record<string, RawParamValue>>, QueryError> => {
  if (params === undefined) return ok({});
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    return err({ kind: 'validation', message: 'query parameters must be an object' });
  }

  const endpointDef = dogeSource.endpoints.find((ep) => ep.name === endpoint);
  const paramSchema = endpointDef?.params ?? {};
  const raw: Record<string, RawParamValue> = {};

  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(paramSchema, key)) {
      return err({ kind: 'validation', message: `unknown parameter "${key}"` });
    }
    const spec = paramSchema[key];
    if (spec === undefined) continue;
    const value: unknown = Reflect.get(params, key);
    if (value === undefined) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      Object.defineProperty(raw, key, { value, enumerable: true, writable: true, configurable: true });
    } else if (Array.isArray(value) && value.every((item): item is string => typeof item === 'string')) {
      Object.defineProperty(raw, key, { value, enumerable: true, writable: true, configurable: true });
    } else {
      return err(invalidParamTypeError(key, spec, value));
    }
  }
  return ok(raw);
};

const narrowResult = <TData>(
  result: Result<QueryResult<unknown>, QueryError>,
  schema: z.ZodType<TData>,
): Result<QueryResult<TData>, QueryError> => {
  if (!result.ok) return result;
  const parsed = schema.safeParse(result.value.data);
  if (!parsed.success) {
    return err({
      kind: 'upstream',
      message: `unexpected payload shape for ${result.value.source}.${result.value.endpoint}`,
    });
  }
  return ok({
    source: result.value.source,
    endpoint: result.value.endpoint,
    data: parsed.data,
    meta: result.value.meta,
  });
};

const createPaginatedMethod = <TParams extends object, TItem>(
  endpoint: Exclude<DogeEndpointName, 'statistics'>,
  itemSchema: z.ZodType<TItem>,
  ports: ExecuteQueryPorts,
): DogePaginatedMethod<TParams, TItem> => {
  const listSchema = z.array(itemSchema);

  const call = async (params?: TParams): Promise<Result<QueryResult<readonly TItem[]>, QueryError>> => {
    const rawParams = toRawParams(endpoint, params);
    if (!rawParams.ok) return rawParams;
    const raw = await executeQuery(dogeCatalog, { source: 'doge', endpoint, params: rawParams.value }, ports);
    return narrowResult(raw, listSchema);
  };

  async function* pages(
    params?: TParams,
    options?: PaginateOptions,
  ): AsyncGenerator<Result<QueryResult<readonly TItem[]>, QueryError>> {
    const rawParams = toRawParams(endpoint, params);
    if (!rawParams.ok) {
      yield rawParams;
      return;
    }
    for await (const page of paginatePages(
      dogeCatalog,
      { source: 'doge', endpoint, params: rawParams.value },
      ports,
      options,
    )) {
      yield narrowResult(page, listSchema);
    }
  }

  const all = async (
    params?: TParams,
    options?: PaginateOptions,
  ): Promise<Result<QueryResult<readonly TItem[]>, QueryError>> => {
    const rawParams = toRawParams(endpoint, params);
    if (!rawParams.ok) return rawParams;
    const collected = await collectPages(
      dogeCatalog,
      { source: 'doge', endpoint, params: rawParams.value },
      ports,
      options,
    );
    return narrowResult(collected, listSchema);
  };

  return Object.assign(call, { pages, all });
};

/**
 * Constructs an ergonomic typed DOGE library facade built directly on `dogeSource` and `src/query` (D12).
 * Defaults to the shared native `fetch` adapter when `fetchHttp` is omitted.
 */
export const createDoge = (ports?: Partial<ExecuteQueryPorts>): DogeClient => {
  const resolvedPorts: ExecuteQueryPorts = {
    fetchHttp: ports?.fetchHttp ?? createFetchHttp(),
    ...(ports?.readEnv !== undefined ? { readEnv: ports.readEnv } : {}),
    ...(ports?.now !== undefined ? { now: ports.now } : {}),
    ...(ports?.sleep !== undefined ? { sleep: ports.sleep } : {}),
  };

  return {
    grants: createPaginatedMethod<DogeSavingsParams, DogeGrant>('grants', dogeGrantOutputSchema, resolvedPorts),
    contracts: createPaginatedMethod<DogeSavingsParams, DogeContract>(
      'contracts',
      dogeContractOutputSchema,
      resolvedPorts,
    ),
    leases: createPaginatedMethod<DogeSavingsParams, DogeLease>('leases', dogeLeaseWireSchema, resolvedPorts),
    payments: createPaginatedMethod<DogePaymentsParams, DogePayment>('payments', dogePaymentWireSchema, resolvedPorts),
    statistics: async (): Promise<Result<QueryResult<DogeStatistics>, QueryError>> => {
      const raw = await executeQuery(
        dogeCatalog,
        { source: 'doge', endpoint: 'statistics', params: {} },
        resolvedPorts,
      );
      return narrowResult(raw, dogeStatisticsDataSchema);
    },
    inspectEndpoint: (endpoint?: DogeEndpointName): Result<SourceInspection | EndpointInspection, QueryError> =>
      inspectEndpoint(dogeCatalog, 'doge', endpoint),
  };
};

export const doge: DogeClient = createDoge();
