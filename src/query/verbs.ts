import { z } from 'zod';
import { err, ok, type Result } from '../shared/types.ts';
import {
  type DataSource,
  DEFAULT_MAX_PAGES,
  DEFAULT_TIMEOUT_MS,
  type Endpoint,
  type EndpointInspection,
  type HttpResponse,
  MAX_RETRIES,
  MAX_RETRY_AFTER_MS,
  type PageInfo,
  type PaginationStep,
  type ParamDescriptor,
  type ParamSpec,
  type Query,
  type QueryError,
  type QueryRequest,
  type QueryResult,
  type RawParamValue,
  RETRY_BASE_DELAY_MS,
  type RetryDecision,
  type SourceCatalog,
  type SourceInspection,
  type ValidatedParamValue,
} from './nouns.ts';
import type { ReadEnv } from './ports.ts';

const validationError = (message: string): Result<never, QueryError> => err({ kind: 'validation', message });

const describeParam = (name: string, spec: ParamSpec): ParamDescriptor => {
  const base = {
    name,
    kind: spec.kind,
    required: spec.required,
    description: spec.description,
  };
  switch (spec.kind) {
    case 'enum':
      return { ...base, values: spec.values };
    case 'number':
      return {
        ...base,
        ...(spec.integer !== undefined ? { integer: spec.integer } : {}),
        ...(spec.min !== undefined ? { min: spec.min } : {}),
        ...(spec.max !== undefined ? { max: spec.max } : {}),
      };
    case 'string':
    case 'string[]':
      return {
        ...base,
        ...(spec.allowEmpty !== undefined ? { allowEmpty: spec.allowEmpty } : {}),
      };
    case 'boolean':
      return base;
    default:
      return spec satisfies never;
  }
};

const STRICT_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

const parseParamValue = (
  name: string,
  spec: ParamSpec,
  raw: RawParamValue,
): Result<ValidatedParamValue, QueryError> => {
  switch (spec.kind) {
    case 'string': {
      if (typeof raw !== 'string') {
        return validationError(`parameter "${name}" must be a string`);
      }
      if (raw === '' && !spec.allowEmpty) {
        return validationError(`parameter "${name}" cannot be empty`);
      }
      return ok(raw);
    }

    case 'number': {
      let num: number;
      if (typeof raw === 'string') {
        if (raw === '') return validationError(`parameter "${name}" cannot be empty`);
        const trimmed = raw.trim();
        if (!STRICT_NUMBER_RE.test(trimmed)) {
          return validationError(`parameter "${name}" must be a finite number (got "${raw}")`);
        }
        num = Number(trimmed);
      } else if (typeof raw === 'number') {
        num = raw;
      } else {
        return validationError(`parameter "${name}" must be a finite number (got "${String(raw)}")`);
      }
      if (!Number.isFinite(num)) {
        return validationError(`parameter "${name}" must be a finite number (got "${String(raw)}")`);
      }
      if (spec.integer && !Number.isInteger(num)) {
        return validationError(`parameter "${name}" must be an integer (got "${String(raw)}")`);
      }
      if (spec.min !== undefined && num < spec.min) {
        return validationError(`parameter "${name}" must be at least ${spec.min} (got "${String(raw)}")`);
      }
      if (spec.max !== undefined && num > spec.max) {
        return validationError(`parameter "${name}" must be at most ${spec.max} (got "${String(raw)}")`);
      }
      return ok(num);
    }

    case 'boolean': {
      if (typeof raw === 'boolean') return ok(raw);
      if (typeof raw === 'string') {
        if (raw === '') return validationError(`parameter "${name}" cannot be empty`);
        if (raw === 'true') return ok(true);
        if (raw === 'false') return ok(false);
        return validationError(`parameter "${name}" must be "true" or "false" (got "${raw}")`);
      }
      return validationError(`parameter "${name}" must be "true" or "false" (got "${String(raw)}")`);
    }

    case 'enum': {
      if (typeof raw !== 'string') {
        return validationError(`parameter "${name}" must be one of: ${spec.values.join(', ')} (got "${String(raw)}")`);
      }
      if (raw === '') return validationError(`parameter "${name}" cannot be empty`);
      if (!spec.values.includes(raw)) {
        return validationError(`parameter "${name}" must be one of: ${spec.values.join(', ')} (got "${raw}")`);
      }
      return ok(raw);
    }

    case 'string[]': {
      if (typeof raw === 'string') {
        if (raw === '') {
          return spec.allowEmpty ? ok([]) : validationError(`parameter "${name}" cannot be empty`);
        }
        const items = raw.split(',');
        if (!spec.allowEmpty && items.some((item) => item === '')) {
          return validationError(`parameter "${name}" cannot be empty`);
        }
        return ok(items);
      }
      if (Array.isArray(raw)) {
        if (raw.length === 0 && !spec.allowEmpty) {
          return validationError(`parameter "${name}" cannot be empty`);
        }
        if (!spec.allowEmpty && raw.some((item) => item === '')) {
          return validationError(`parameter "${name}" cannot be empty`);
        }
        return ok([...raw]);
      }
      return validationError(`parameter "${name}" must be a list of strings`);
    }

    default:
      return spec satisfies never;
  }
};

export const redactSecrets = (text: string, secrets: readonly string[]): string => {
  const variantSet = new Set<string>();
  for (const secret of secrets) {
    if (secret === '') continue;
    variantSet.add(secret);
    variantSet.add(encodeURIComponent(secret));
    const trimmed = secret.trim();
    if (trimmed !== '' && trimmed !== secret) {
      variantSet.add(trimmed);
      variantSet.add(encodeURIComponent(trimmed));
    }
  }
  const variants = [...variantSet].sort((a, b) => b.length - a.length);

  let redacted = text;
  for (const variant of variants) {
    redacted = redacted.split(variant).join('***');
  }
  return redacted;
};

export const buildCatalog = (sources: readonly DataSource[]): Result<SourceCatalog, QueryError> => {
  const byIdentifier = new Map<string, DataSource>();
  for (const source of sources) {
    if (byIdentifier.has(source.name)) {
      return validationError(`catalog collision on identifier "${source.name}"`);
    }
    byIdentifier.set(source.name, source);
    for (const alias of source.aliases) {
      if (byIdentifier.has(alias)) {
        return validationError(`catalog collision on identifier "${alias}"`);
      }
      byIdentifier.set(alias, source);
    }
  }
  return ok({ sources: [...sources], byIdentifier });
};

export const inspectEndpoint = (
  catalog: SourceCatalog,
  sourceRef: string,
  endpointName?: string,
): Result<SourceInspection | EndpointInspection, QueryError> => {
  const source = catalog.byIdentifier.get(sourceRef);
  if (source === undefined) {
    return validationError(`unknown data source "${sourceRef}"`);
  }
  if (endpointName === undefined) {
    return ok({
      kind: 'source',
      name: source.name,
      aliases: source.aliases,
      auth: source.auth,
      endpoints: source.endpoints.map((ep) => ({ name: ep.name, description: ep.description })),
    });
  }
  const endpoint = source.endpoints.find((ep) => ep.name === endpointName);
  if (endpoint === undefined) {
    return validationError(`unknown endpoint "${endpointName}" on data source "${source.name}"`);
  }
  const params = Object.entries(endpoint.params).map(([name, spec]) => describeParam(name, spec));
  return ok({
    kind: 'endpoint',
    source: source.name,
    name: endpoint.name,
    description: endpoint.description,
    params,
    responseFields: endpoint.responseFields,
  });
};

export const prepareQuery = (
  catalog: SourceCatalog,
  request: QueryRequest,
  readEnv?: ReadEnv,
): Result<Query, QueryError> => {
  const source = catalog.byIdentifier.get(request.source);
  if (source === undefined) {
    return validationError(`unknown data source "${request.source}"`);
  }
  const endpoint = source.endpoints.find((ep) => ep.name === request.endpoint);
  if (endpoint === undefined) {
    return validationError(`unknown endpoint "${request.endpoint}" on data source "${source.name}"`);
  }

  for (const key of Object.keys(request.params)) {
    if (!Object.hasOwn(endpoint.params, key)) {
      return validationError(`unknown parameter "${key}"`);
    }
  }

  const validated: Record<string, ValidatedParamValue> = {};
  for (const [name, spec] of Object.entries(endpoint.params)) {
    const raw = Object.hasOwn(request.params, name) ? request.params[name] : undefined;
    if (raw === undefined) {
      if (spec.required) {
        return validationError(`missing required parameter "${name}"`);
      }
      continue;
    }
    const parsed = parseParamValue(name, spec, raw);
    if (!parsed.ok) return parsed;
    Object.defineProperty(validated, name, {
      value: parsed.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  let credential: string | undefined;
  const secrets: string[] = [];
  switch (source.auth.kind) {
    case 'none':
      break;
    case 'required': {
      const value = readEnv?.(source.auth.envVar);
      const trimmed = value?.trim() ?? '';
      if (value === undefined || trimmed === '') {
        return err({
          kind: 'authentication',
          message: `missing required environment variable "${source.auth.envVar}" for data source "${source.name}"`,
        });
      }
      credential = trimmed;
      secrets.push(trimmed);
      if (value !== trimmed) secrets.push(value);
      break;
    }
    case 'optional': {
      const value = readEnv?.(source.auth.envVar);
      const trimmed = value?.trim() ?? '';
      if (value !== undefined && trimmed !== '') {
        credential = trimmed;
        secrets.push(trimmed);
        if (value !== trimmed) secrets.push(value);
      }
      break;
    }
    default:
      return source.auth satisfies never;
  }

  const builtRequest = endpoint.buildRequest(validated, credential);
  const httpRequest = {
    ...builtRequest,
    timeoutMs: builtRequest.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  };

  return ok({
    source: source.name,
    endpoint,
    params: validated,
    httpRequest,
    secrets,
  });
};

const upstreamErrorBodySchema = z.object({
  message: z.string().min(1).optional(),
  detail: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
});

const extractErrorDetail = (body: string): string => {
  const trimmed = body.trim();
  if (trimmed === '') return 'request failed';
  try {
    const json: unknown = JSON.parse(trimmed);
    const parsed = upstreamErrorBodySchema.safeParse(json);
    if (parsed.success) {
      const detail = parsed.data.message ?? parsed.data.detail ?? parsed.data.error;
      if (detail !== undefined) return detail;
    }
  } catch {
    // Plain-text upstream error body.
  }
  return trimmed;
};

const readHeaderCaseInsensitive = (
  headers: Readonly<Record<string, string>> | undefined,
  target: string,
): string | undefined => {
  if (headers === undefined) return undefined;
  const lower = target.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
};

const IMF_FIXDATE_RE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

const MAX_PARSEABLE_RETRY_AFTER_SECS = Math.floor(Number.MAX_SAFE_INTEGER / 1_000);

const parseRetryAfterMs = (headers: Readonly<Record<string, string>> | undefined, now: Date): number | undefined => {
  const raw = readHeaderCaseInsensitive(headers, 'retry-after')?.trim();
  if (raw === undefined || raw === '') return undefined;
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    if (!Number.isSafeInteger(seconds) || seconds > MAX_PARSEABLE_RETRY_AFTER_SECS) return undefined;
    return seconds * 1_000;
  }
  if (!IMF_FIXDATE_RE.test(raw)) return undefined;
  const timestamp = Date.parse(raw);
  if (Number.isFinite(timestamp)) {
    return Math.max(0, timestamp - now.getTime());
  }
  return undefined;
};

const DAILY_QUOTA_RE = /\bdaily\b.*\b(quota|limit|threshold)\b/i;
const TRANSIENT_5XX_STATUSES: ReadonlySet<number> = new Set([500, 502, 503, 504]);

export const planRetry = (prepared: Query, raw: HttpResponse, attempt: number, now: Date): RetryDecision => {
  const label = `${prepared.source}.${prepared.endpoint.name}`;

  if (raw.status === 401 || raw.status === 403) {
    const detail = redactSecrets(extractErrorDetail(raw.body), prepared.secrets);
    return {
      action: 'fail',
      error: {
        kind: 'authentication',
        status: raw.status,
        message: `HTTP ${raw.status} from ${label}: ${detail}`,
      },
    };
  }

  if (raw.status === 429) {
    const detail = redactSecrets(extractErrorDetail(raw.body), prepared.secrets);
    const retryAfterMs = parseRetryAfterMs(raw.headers, now);

    if (DAILY_QUOTA_RE.test(detail)) {
      return {
        action: 'fail',
        error: {
          kind: 'rate_limit',
          status: 429,
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          message: `daily quota exhausted for ${label}: ${detail}`,
        },
      };
    }

    if (retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_AFTER_MS) {
      const secs = Math.ceil(retryAfterMs / 1_000);
      return {
        action: 'fail',
        error: {
          kind: 'rate_limit',
          status: 429,
          retryAfterMs,
          message: `HTTP 429 from ${label}: retry-after ${secs}s exceeds 60s ceiling`,
        },
      };
    }

    if (attempt < MAX_RETRIES) {
      const delayMs = retryAfterMs ?? RETRY_BASE_DELAY_MS * 2 ** attempt;
      return { action: 'retry', delayMs };
    }

    return {
      action: 'fail',
      error: {
        kind: 'rate_limit',
        status: 429,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        message: `HTTP 429 from ${label} after ${MAX_RETRIES} retries: ${detail}`,
      },
    };
  }

  if (TRANSIENT_5XX_STATUSES.has(raw.status)) {
    const retryAfterMs = parseRetryAfterMs(raw.headers, now);

    if (retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_AFTER_MS) {
      const secs = Math.ceil(retryAfterMs / 1_000);
      return {
        action: 'fail',
        error: {
          kind: 'rate_limit',
          status: raw.status,
          retryAfterMs,
          message: `HTTP ${raw.status} from ${label}: retry-after ${secs}s exceeds 60s ceiling`,
        },
      };
    }

    if (attempt < MAX_RETRIES) {
      const delayMs = retryAfterMs ?? RETRY_BASE_DELAY_MS * 2 ** attempt;
      return { action: 'retry', delayMs };
    }
    const detail = redactSecrets(extractErrorDetail(raw.body), prepared.secrets);
    return {
      action: 'fail',
      error: {
        kind: 'upstream',
        status: raw.status,
        message: `HTTP ${raw.status} from ${label} after ${MAX_RETRIES} retries: ${detail}`,
      },
    };
  }

  return { action: 'complete' };
};

export const completeQuery = (prepared: Query, raw: HttpResponse): Result<QueryResult<unknown>, QueryError> => {
  const label = `${prepared.source}.${prepared.endpoint.name}`;
  if (raw.status < 200 || raw.status >= 300) {
    const detail = redactSecrets(extractErrorDetail(raw.body), prepared.secrets);
    return err({
      kind: 'upstream',
      message: `HTTP ${raw.status} from ${label}: ${detail}`,
      status: raw.status,
    });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw.body);
  } catch {
    return err({
      kind: 'upstream',
      message: `malformed JSON response from ${label}`,
      status: raw.status,
    });
  }

  const validated = prepared.endpoint.parseResponse(parsedJson);
  if (!validated.ok) {
    return err({
      kind: 'upstream',
      message: redactSecrets(`response schema mismatch from ${label}: ${validated.error}`, prepared.secrets),
      status: raw.status,
    });
  }

  return ok({
    source: prepared.source,
    endpoint: prepared.endpoint.name,
    data: validated.value.data,
    meta: validated.value.meta,
  });
};

export const validateMaxPages = (maxPages: number | undefined): Result<number, QueryError> => {
  if (maxPages === undefined) return ok(DEFAULT_MAX_PAGES);
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) {
    return validationError(`maxPages must be a positive integer (got "${String(maxPages)}")`);
  }
  return ok(maxPages);
};

export const stripContinuation = (meta: PageInfo): PageInfo => ({
  hasMore: false,
  ...(meta.totalCount !== undefined ? { totalCount: meta.totalCount } : {}),
  ...(meta.totalPages !== undefined ? { totalPages: meta.totalPages } : {}),
});

const withParam = (
  currentParams: Readonly<Record<string, RawParamValue>>,
  key: string,
  value: RawParamValue,
): Readonly<Record<string, RawParamValue>> => {
  const next: Record<string, RawParamValue> = {};
  for (const existingKey of Object.keys(currentParams)) {
    const existingVal = currentParams[existingKey];
    if (existingVal !== undefined) {
      Object.defineProperty(next, existingKey, {
        value: existingVal,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  Object.defineProperty(next, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return next;
};

export const advancePagination = (
  endpoint: Endpoint,
  currentParams: Readonly<Record<string, RawParamValue>>,
  pageResult: QueryResult<unknown>,
  pagesFetched: number,
  maxPages: number,
): Result<PaginationStep, QueryError> => {
  if (endpoint.pagination === undefined) {
    return validationError(`endpoint "${pageResult.source}.${endpoint.name}" does not support pagination`);
  }

  if (!pageResult.meta.hasMore || pageResult.meta.next === undefined) {
    return ok({ action: 'done', meta: stripContinuation(pageResult.meta) });
  }

  const nextCursor = pageResult.meta.next;
  if (nextCursor.kind !== endpoint.pagination.kind) {
    return err({
      kind: 'upstream',
      message: `pagination cursor kind "${nextCursor.kind}" does not match endpoint pagination "${endpoint.pagination.kind}"`,
    });
  }

  if (nextCursor.kind === 'cursor' && nextCursor.cursor === '') {
    return err({
      kind: 'upstream',
      message: `empty pagination cursor returned by "${pageResult.source}.${endpoint.name}"`,
    });
  }

  if (pagesFetched >= maxPages) {
    return ok({
      action: 'truncated',
      meta: { ...pageResult.meta, hasMore: true, truncated: true },
    });
  }

  switch (endpoint.pagination.kind) {
    case 'page':
      if (nextCursor.kind !== 'page') {
        return err({ kind: 'upstream', message: 'pagination cursor mismatch' });
      }
      return ok({
        action: 'next',
        nextParams: withParam(currentParams, endpoint.pagination.pageParam, String(nextCursor.page)),
      });
    case 'offset':
      if (nextCursor.kind !== 'offset') {
        return err({ kind: 'upstream', message: 'pagination cursor mismatch' });
      }
      return ok({
        action: 'next',
        nextParams: withParam(currentParams, endpoint.pagination.offsetParam, String(nextCursor.offset)),
      });
    case 'cursor':
      if (nextCursor.kind !== 'cursor') {
        return err({ kind: 'upstream', message: 'pagination cursor mismatch' });
      }
      return ok({
        action: 'next',
        nextParams: withParam(currentParams, endpoint.pagination.cursorParam, nextCursor.cursor),
      });
    default:
      return endpoint.pagination satisfies never;
  }
};
