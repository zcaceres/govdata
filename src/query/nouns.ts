import type { z } from 'zod';
import { type DataSourceName, type EndpointName, err, ok, type Result } from '../shared/types.ts';

export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_RETRIES = 3;
export const RETRY_BASE_DELAY_MS = 1_000;
export const MAX_RETRY_AFTER_MS = 60_000;
export const DEFAULT_MAX_PAGES = 100;

export type AuthRequirement =
  | { readonly kind: 'none' }
  | { readonly kind: 'optional'; readonly envVar: string }
  | { readonly kind: 'required'; readonly envVar: string };

export type StringParamSpec = {
  readonly kind: 'string';
  readonly required: boolean;
  readonly allowEmpty?: boolean;
  readonly description: string;
};

export type NumberParamSpec = {
  readonly kind: 'number';
  readonly required: boolean;
  readonly integer?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly description: string;
};

export type BooleanParamSpec = {
  readonly kind: 'boolean';
  readonly required: boolean;
  readonly description: string;
};

export type EnumParamSpec = {
  readonly kind: 'enum';
  readonly required: boolean;
  readonly values: readonly [string, ...string[]];
  readonly description: string;
};

export type StringListParamSpec = {
  readonly kind: 'string[]';
  readonly required: boolean;
  readonly allowEmpty?: boolean;
  readonly description: string;
};

export type ParamSpec = StringParamSpec | NumberParamSpec | BooleanParamSpec | EnumParamSpec | StringListParamSpec;

export type ParamSchema = Readonly<Record<string, ParamSpec>>;

export type ParamDescriptor = {
  readonly name: string;
  readonly kind: ParamSpec['kind'];
  readonly required: boolean;
  readonly description: string;
  readonly allowEmpty?: boolean;
  readonly integer?: boolean;
  readonly values?: readonly string[];
  readonly min?: number;
  readonly max?: number;
};

export type RawParamValue = string | number | boolean | readonly string[];

export type ValidatedParamValue = string | number | boolean | readonly string[];

export type ValidatedParams = Readonly<Record<string, ValidatedParamValue>>;

export type HttpRequest = {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs?: number;
};

export type HttpResponse = {
  readonly status: number;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
};

export type PageCursor =
  | { readonly kind: 'page'; readonly page: number }
  | { readonly kind: 'offset'; readonly offset: number }
  | { readonly kind: 'cursor'; readonly cursor: string };

export type PageInfo = {
  readonly hasMore: boolean;
  readonly next?: PageCursor;
  readonly totalCount?: number;
  readonly totalPages?: number;
  readonly truncated?: boolean;
};

export type QueryResultMeta = PageInfo & {
  readonly verifyUrl?: string;
  readonly nextStep?: string;
};

export type PaginationSpec =
  | { readonly kind: 'page'; readonly pageParam: string }
  | { readonly kind: 'offset'; readonly offsetParam: string }
  | { readonly kind: 'cursor'; readonly cursorParam: string };

export type PaginationStep =
  | { readonly action: 'next'; readonly nextParams: Readonly<Record<string, RawParamValue>> }
  | { readonly action: 'done'; readonly meta: QueryResultMeta }
  | { readonly action: 'truncated'; readonly meta: QueryResultMeta };

export type PaginateOptions = {
  readonly maxPages?: number;
};

export type ParsedEndpointResponse<TData = unknown> = {
  readonly data: TData;
  readonly meta: QueryResultMeta;
};

export type OutputFormat = 'json' | 'markdown' | 'csv' | 'summary';

export type ResultFormatters<TData = unknown> = {
  readonly markdown?: (result: QueryResult<TData>) => string;
  readonly csv?: (result: QueryResult<TData>) => string;
  readonly summary?: (result: QueryResult<TData>) => string;
  readonly isEmpty?: (result: QueryResult<TData>) => boolean;
};

export type ResponseContext = {
  readonly requestUrl: string;
};

export type Endpoint<TData = unknown> = {
  readonly name: EndpointName;
  readonly description: string;
  readonly params: ParamSchema;
  readonly responseFields: readonly string[];
  readonly pagination?: PaginationSpec;
  readonly formatters?: ResultFormatters;
  readonly validateParams?: (params: ValidatedParams) => Result<void, string>;
  readonly buildRequest: (params: ValidatedParams, credential?: string) => HttpRequest;
  readonly parseResponse: (json: unknown, context?: ResponseContext) => Result<ParsedEndpointResponse<TData>, string>;
};

export type EndpointDefinition<TResponse, TData> = {
  readonly name: EndpointName;
  readonly description: string;
  readonly params: ParamSchema;
  readonly responseFields: readonly string[];
  readonly pagination?: PaginationSpec;
  readonly formatters?: ResultFormatters;
  readonly validateParams?: (params: ValidatedParams) => Result<void, string>;
  readonly buildRequest: (params: ValidatedParams, credential?: string) => HttpRequest;
  readonly responseSchema: z.ZodType<TResponse>;
  readonly extractResult: (parsed: TResponse, context?: ResponseContext) => ParsedEndpointResponse<TData>;
};

/** Constructs a typed Endpoint whose response parser validates JSON against its Zod schema. */
export const defineEndpoint = <TResponse, TData>(
  definition: EndpointDefinition<TResponse, TData>,
): Endpoint<TData> => ({
  name: definition.name,
  description: definition.description,
  params: definition.params,
  responseFields: definition.responseFields,
  ...(definition.pagination !== undefined ? { pagination: definition.pagination } : {}),
  ...(definition.formatters !== undefined ? { formatters: definition.formatters } : {}),
  ...(definition.validateParams !== undefined ? { validateParams: definition.validateParams } : {}),
  buildRequest: definition.buildRequest,
  parseResponse: (json: unknown, context?: ResponseContext): Result<ParsedEndpointResponse<TData>, string> => {
    const parsed = definition.responseSchema.safeParse(json);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
        .join('; ');
      return err(detail);
    }
    return ok(definition.extractResult(parsed.data, context));
  },
});

export type DataSource = {
  readonly name: DataSourceName;
  readonly aliases: readonly string[];
  readonly auth: AuthRequirement;
  readonly endpoints: readonly Endpoint[];
};

export type SourceCatalog = {
  readonly sources: readonly DataSource[];
  readonly byIdentifier: ReadonlyMap<string, DataSource>;
};

export type SourceSummary = {
  readonly name: DataSourceName;
  readonly aliases: readonly string[];
  readonly auth: AuthRequirement;
  readonly endpointCount: number;
};

export type EndpointSummary = {
  readonly name: EndpointName;
  readonly description: string;
};

export type SourceInspection = {
  readonly kind: 'source';
  readonly name: DataSourceName;
  readonly aliases: readonly string[];
  readonly auth: AuthRequirement;
  readonly endpoints: readonly EndpointSummary[];
};

export type EndpointInspection = {
  readonly kind: 'endpoint';
  readonly source: DataSourceName;
  readonly name: EndpointName;
  readonly description: string;
  readonly pagination?: PaginationSpec;
  readonly params: readonly ParamDescriptor[];
  readonly responseFields: readonly string[];
};

export type QueryRequest = {
  readonly source: string;
  readonly endpoint: string;
  readonly params: Readonly<Record<string, RawParamValue>>;
};

export type Query = {
  readonly source: DataSourceName;
  readonly endpoint: Endpoint;
  readonly params: ValidatedParams;
  readonly httpRequest: HttpRequest;
  readonly secrets: readonly string[];
};

export type QueryResult<TData = unknown> = {
  readonly source: DataSourceName;
  readonly endpoint: EndpointName;
  readonly data: TData;
  readonly meta: QueryResultMeta;
};

export type QueryError =
  | { readonly kind: 'validation'; readonly message: string; readonly nextStep?: string }
  | { readonly kind: 'authentication'; readonly message: string; readonly status?: number; readonly nextStep?: string }
  | {
      readonly kind: 'rate_limit';
      readonly message: string;
      readonly status?: number;
      readonly retryAfterMs?: number;
      readonly nextStep?: string;
    }
  | { readonly kind: 'upstream'; readonly message: string; readonly status?: number; readonly nextStep?: string }
  | {
      readonly kind: 'transport';
      readonly reason: 'timeout' | 'network';
      readonly message: string;
      readonly nextStep?: string;
    };

export type RetryDecision =
  | { readonly action: 'retry'; readonly delayMs: number }
  | { readonly action: 'fail'; readonly error: QueryError }
  | { readonly action: 'complete' };

export const formatQueryError = (error: QueryError): string => {
  switch (error.kind) {
    case 'validation':
      return `validation: ${error.message}`;
    case 'authentication':
      return `authentication: ${error.message}`;
    case 'rate_limit':
      return `rate_limit: ${error.message}`;
    case 'upstream':
      return `upstream: ${error.message}`;
    case 'transport':
      return `transport: ${error.message}`;
    default:
      return error satisfies never;
  }
};
