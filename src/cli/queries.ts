import type {
  AuthRequirement,
  DataSource,
  Endpoint,
  EndpointInspection,
  PaginationSpec,
  ParamDescriptor,
  QueryError,
  QueryResult,
  ResultFormatters,
  SourceInspection,
  SourceSummary,
} from '../query/nouns.ts';
import { redactSecrets } from '../query/verbs.ts';
import type { DataSourceName, EndpointName } from '../shared/types.ts';
import type { CliExitCode, EndpointHelpJson, FormatCliErrorOptions, SourceHelpJson, TopHelpJson } from './nouns.ts';

const levenshtein = (a: string, b: string): number => {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  let curr: number[] = new Array<number>(b.length + 1).fill(0);

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const aChar = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = aChar === b.charCodeAt(j - 1) ? 0 : 1;
      const deletion = (prev[j] ?? 0) + 1;
      const insertion = (curr[j - 1] ?? 0) + 1;
      const substitution = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(deletion, insertion, substitution);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[b.length] ?? 0;
};

/**
 * Computes the closest candidate name within a bounded Levenshtein threshold (D33).
 * Returns undefined when no candidate is close enough, preventing noisy guesses.
 */
export const suggestClosest = (input: string, candidates: readonly string[]): string | undefined => {
  const needle = input.trim().toLowerCase();
  if (needle === '' || candidates.length === 0) return undefined;

  let bestCandidate: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    const normalized = candidate.toLowerCase();
    const maxDistance = Math.min(2, Math.floor(Math.max(needle.length, normalized.length) / 2));
    const distance = levenshtein(needle, normalized);
    if (distance <= maxDistance && distance < bestDistance) {
      bestDistance = distance;
      bestCandidate = candidate;
    }
  }

  return bestCandidate;
};

const formatAuthLabel = (auth: AuthRequirement): string => {
  switch (auth.kind) {
    case 'none':
      return 'none';
    case 'optional':
      return `optional (${auth.envVar})`;
    case 'required':
      return `required (${auth.envVar})`;
    default:
      return auth satisfies never;
  }
};

const toKebabFlag = (paramName: string): string => `--${paramName.replaceAll('_', '-')}`;

const formatParamType = (param: ParamDescriptor): string => {
  switch (param.kind) {
    case 'enum':
      return `enum: ${(param.values ?? []).join('|')}`;
    case 'number': {
      const base = param.integer ? 'integer' : 'number';
      if (param.min !== undefined && param.max !== undefined) return `${base} ${param.min}..${param.max}`;
      if (param.min !== undefined) return `${base} >= ${param.min}`;
      if (param.max !== undefined) return `${base} <= ${param.max}`;
      return base;
    }
    case 'string':
      return param.allowEmpty ? 'string, allow-empty' : 'string';
    case 'string[]':
      return param.allowEmpty ? 'string[], allow-empty' : 'string[]';
    case 'boolean':
      return 'boolean';
    default:
      return param.kind satisfies never;
  }
};

const formatPaginationLabel = (pagination?: PaginationSpec): string => {
  if (pagination === undefined) return 'none';
  switch (pagination.kind) {
    case 'page':
      return `page (via ${toKebabFlag(pagination.pageParam)})`;
    case 'offset':
      return `offset (via ${toKebabFlag(pagination.offsetParam)})`;
    case 'cursor':
      return `cursor (via ${toKebabFlag(pagination.cursorParam)})`;
    default:
      return pagination satisfies never;
  }
};

export const renderTopHelp = (sources: readonly SourceSummary[]): string => {
  const sourceLines =
    sources.length === 0
      ? ['  (no data sources registered)']
      : sources.map((source) => {
          const aliasPart = source.aliases.length > 0 ? ` (aliases: ${source.aliases.join(', ')})` : '';
          const countLabel = source.endpointCount === 1 ? '1 endpoint' : `${source.endpointCount} endpoints`;
          return `  ${source.name}${aliasPart}  ${countLabel}  auth: ${formatAuthLabel(source.auth)}`;
        });

  return [
    'Usage: govdata <source> <endpoint> [--param value ...]',
    '',
    'Data sources:',
    ...sourceLines,
    '',
    'Global flags:',
    '  --help                   Show help (top, source, or endpoint level)',
    '  --json                   Output JSON (shorthand for --format json, or with --help)',
    '  --format <format>        Output format (json, markdown, csv, summary; default: json)',
    '  --all                    Collect all pages on paginated endpoints',
    '  --max-pages <n>          Maximum pages to collect with --all (default: 100)',
    '  --quiet                  Suppress advisory hints on stderr',
    '  --version                Print version and exit',
  ].join('\n');
};

export const renderSourceHelp = (inspection: SourceInspection): string => {
  const lines: string[] = [`Usage: govdata ${inspection.name} <endpoint> [--param value ...]`];
  if (inspection.aliases.length > 0) {
    lines.push(`Aliases: ${inspection.aliases.join(', ')}`);
  }
  lines.push(`Auth: ${formatAuthLabel(inspection.auth)}`);
  lines.push('');
  lines.push('Endpoints:');
  if (inspection.endpoints.length === 0) {
    lines.push('  (no endpoints registered)');
  } else {
    for (const ep of inspection.endpoints) {
      lines.push(`  ${ep.name}  ${ep.description}`);
    }
  }
  return lines.join('\n');
};

export const renderEndpointHelp = (inspection: EndpointInspection): string => {
  const lines: string[] = [
    `Usage: govdata ${inspection.source} ${inspection.name} [--param value ...]`,
    inspection.description,
    `Pagination: ${formatPaginationLabel(inspection.pagination)}`,
    '',
  ];

  if (inspection.params.length === 0) {
    lines.push('Parameters: none');
  } else {
    lines.push('Parameters:');
    for (const param of inspection.params) {
      const reqLabel = param.required ? 'required' : 'optional';
      lines.push(`  ${toKebabFlag(param.name)} <${formatParamType(param)}>  ${param.description} (${reqLabel})`);
    }
  }

  lines.push('');
  lines.push(
    inspection.responseFields.length === 0
      ? 'Response fields: none'
      : `Response fields: ${inspection.responseFields.join(', ')}`,
  );
  return lines.join('\n');
};

export const renderTopHelpJson = (version: string, sources: readonly SourceSummary[]): string => {
  const payload: TopHelpJson = {
    name: 'govdata',
    version,
    sources,
  };
  return JSON.stringify(payload);
};

export const renderSourceHelpJson = (inspection: SourceInspection): string => {
  const payload: SourceHelpJson = {
    source: inspection.name,
    aliases: inspection.aliases,
    auth: inspection.auth,
    endpoints: inspection.endpoints,
  };
  return JSON.stringify(payload);
};

export const renderEndpointHelpJson = (inspection: EndpointInspection): string => {
  const payload: EndpointHelpJson = {
    source: inspection.source,
    endpoint: inspection.name,
    description: inspection.description,
    pagination: inspection.pagination ?? null,
    params: inspection.params,
    responseFields: inspection.responseFields,
  };
  return JSON.stringify(payload);
};

const isPlainRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Checks whether a Query Result payload represents zero results matching D19 formatting rules. */
export const isEmptyQueryResult = (result: QueryResult<unknown>, formatters?: ResultFormatters): boolean => {
  if (formatters?.isEmpty !== undefined) return formatters.isEmpty(result);
  if (Array.isArray(result.data)) return result.data.length === 0;
  if (result.data === null || result.data === undefined) return true;
  if (isPlainRecord(result.data)) return Object.keys(result.data).length === 0;
  return false;
};

/** Maps a normalized QueryError kind to its semantic CLI exit code (D8). */
export const mapErrorToExitCode = (error: QueryError): CliExitCode => {
  switch (error.kind) {
    case 'validation':
    case 'authentication':
      return 1;
    case 'rate_limit':
    case 'upstream':
    case 'transport':
      return 2;
    default:
      return error satisfies never;
  }
};

/** Builds a CLI-actionable Next step recovery hint for a normalized QueryError (D24, D35, D36). */
export const buildCliErrorNextStep = (error: QueryError, source: DataSource, endpoint: Endpoint): string => {
  if (error.nextStep !== undefined) return error.nextStep;

  switch (error.kind) {
    case 'validation':
      return `Run 'govdata ${source.name} ${endpoint.name} --help' to see valid parameters.`;
    case 'authentication':
      if (source.auth.kind === 'required' || source.auth.kind === 'optional') {
        if (error.status === undefined) {
          return `Set the ${source.auth.envVar} environment variable and retry.`;
        }
        return `Verify that ${source.auth.envVar} is valid and has access, then retry.`;
      }
      return `Check credential requirements with 'govdata ${source.name} --help'.`;
    case 'rate_limit':
      if (error.retryAfterMs !== undefined) {
        const seconds = Math.max(1, Math.ceil(error.retryAfterMs / 1_000));
        return `Wait ${seconds}s and retry, or narrow your query.`;
      }
      if (source.auth.kind === 'optional') {
        return `Retry later or set ${source.auth.envVar} for higher rate limits.`;
      }
      return 'Wait and retry later, or narrow your query.';
    case 'upstream':
      return `Retry later or check the upstream ${source.name} API status.`;
    case 'transport':
      switch (error.reason) {
        case 'timeout':
          return 'Retry later or narrow your query to reduce upstream response time.';
        case 'network':
          return 'Check network connectivity and retry.';
        default:
          return error.reason satisfies never;
      }
    default:
      return error satisfies never;
  }
};

/** Builds a CLI-actionable empty-result recovery hint (D24, D32, D36). */
export const buildEmptyResultNextStep = (source: DataSourceName, endpoint: EndpointName): string =>
  `No records matched. Try broadening or removing filter parameters, or run 'govdata ${source} ${endpoint} --help'.`;

/** Formats a redacted plain-text CLI error block for stderr (D33, D35, I3). */
export const formatCliError = (message: string, options?: FormatCliErrorOptions): string => {
  const secrets = options?.secrets ?? [];
  const safeMessage = redactSecrets(message, secrets);
  const lines: string[] = [`Error: ${safeMessage}`];
  if (options?.suggestion !== undefined) {
    lines.push(`Did you mean "${redactSecrets(options.suggestion, secrets)}"?`);
  }
  if (options?.nextStep !== undefined) {
    lines.push(`Next step: ${redactSecrets(options.nextStep, secrets)}`);
  }
  return `${lines.join('\n')}\n`;
};
