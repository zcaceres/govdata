export { defaultCatalog, defaultDataSources } from './catalog.ts';
export type { CliCommand, CliExitCode, CliOutcome, CliParseError } from './cli/nouns.ts';
export { type RunCliOptions, runCli } from './cli/runner.ts';
export { parseCliArgs } from './cli/verbs.ts';
export {
  createDoge,
  type DogeClient,
  type DogeEndpointName,
  type DogePaginatedMethod,
  type DogePaymentsParams,
  type DogeSavingsParams,
  doge,
} from './integrations/doge/facade.ts';
export {
  DOGE_BASE_URL,
  DOGE_MAX_PER_PAGE,
  DOGE_PAYMENTS_FILTER,
  DOGE_PAYMENTS_SORT_BY,
  DOGE_SAVINGS_SORT_BY,
  DOGE_SORT_ORDER,
  type DogeContract,
  type DogeGrant,
  type DogeLease,
  type DogeMeta,
  type DogePayment,
  type DogeStatistics,
  dogeSource,
  extractValidHttpUrl,
  formatDogeStatisticsCsv,
  formatDogeStatisticsMarkdown,
  formatDogeStatisticsSummary,
} from './integrations/doge/source.ts';
export { type CreateFetchHttpOptions, createFetchHttp, type FetchLike } from './integrations/http/fetch.ts';
export {
  collectPages,
  type ExecuteQueryPorts,
  executeQuery,
  mapTransportFailure,
  paginatePages,
} from './query/executor.ts';
export {
  type AuthRequirement,
  type DataSource,
  DEFAULT_MAX_PAGES,
  DEFAULT_TIMEOUT_MS,
  defineEndpoint,
  type Endpoint,
  type EndpointDefinition,
  type EndpointInspection,
  type EndpointSummary,
  formatQueryError,
  type HttpRequest,
  type HttpResponse,
  MAX_RETRIES,
  MAX_RETRY_AFTER_MS,
  type OutputFormat,
  type PageCursor,
  type PageInfo,
  type PaginateOptions,
  type PaginationSpec,
  type ParamDescriptor,
  type ParamSchema,
  type ParamSpec,
  type ParsedEndpointResponse,
  type Query,
  type QueryError,
  type QueryRequest,
  type QueryResult,
  type QueryResultMeta,
  type RawParamValue,
  type ResponseContext,
  type ResultFormatters,
  type SourceCatalog,
  type SourceInspection,
  type SourceSummary,
  type ValidatedParams,
  type ValidatedParamValue,
} from './query/nouns.ts';
export type { FetchHttp, Now, ReadEnv, Sleep, TransportFailure } from './query/ports.ts';
export { formatJson, formatResult, listSources } from './query/queries.ts';
export { buildCatalog, inspectEndpoint } from './query/verbs.ts';
export { DataSourceName, EndpointName, err, ok, type Result } from './shared/types.ts';
