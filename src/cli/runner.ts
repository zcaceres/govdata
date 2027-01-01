import { collectPages, type ExecuteQueryPorts, executeQuery } from '../query/executor.ts';
import type { QueryError, QueryResult, SourceCatalog } from '../query/nouns.ts';
import type { FetchHttp, Now, ReadEnv, Sleep } from '../query/ports.ts';
import { formatResult, listSources } from '../query/queries.ts';
import { inspectEndpoint } from '../query/verbs.ts';
import type { CliOutcome } from './nouns.ts';
import {
  buildCliErrorNextStep,
  buildEmptyResultNextStep,
  formatCliError,
  isEmptyQueryResult,
  mapErrorToExitCode,
  renderEndpointHelp,
  renderEndpointHelpJson,
  renderSourceHelp,
  renderSourceHelpJson,
  renderTopHelp,
  renderTopHelpJson,
  suggestClosest,
} from './queries.ts';
import { parseCliArgs, resolveCliFlags } from './verbs.ts';

export type RunCliOptions = {
  readonly version: string;
  readonly secrets?: readonly string[];
  readonly fetchHttp?: FetchHttp;
  readonly readEnv?: ReadEnv;
  readonly now?: Now;
  readonly sleep?: Sleep;
};

const unknownSourceOutcome = (catalog: SourceCatalog, sourceRef: string, secrets: readonly string[]): CliOutcome => {
  const available = catalog.sources.map((s) => s.name);
  const suggestionCandidates = [...available, ...catalog.sources.flatMap((s) => s.aliases)];
  const suggestion = suggestClosest(sourceRef, suggestionCandidates);
  const availableList = available.length > 0 ? available.join(', ') : '(none)';
  return {
    exitCode: 1,
    stdout: '',
    stderr: formatCliError(`unknown data source "${sourceRef}". Available: ${availableList}.`, {
      ...(suggestion !== undefined ? { suggestion } : {}),
      nextStep: "Run 'govdata --help' to list available data sources.",
      secrets,
    }),
  };
};

const unknownEndpointOutcome = (
  catalog: SourceCatalog,
  sourceRef: string,
  endpointName: string,
  secrets: readonly string[],
): CliOutcome => {
  const source = catalog.byIdentifier.get(sourceRef);
  if (source === undefined) {
    return unknownSourceOutcome(catalog, sourceRef, secrets);
  }
  const available = source.endpoints.map((ep) => ep.name);
  const suggestion = suggestClosest(endpointName, available);
  const availableList = available.length > 0 ? available.join(', ') : '(none)';
  return {
    exitCode: 1,
    stdout: '',
    stderr: formatCliError(
      `unknown endpoint "${endpointName}" for data source "${source.name}". Available: ${availableList}.`,
      {
        ...(suggestion !== undefined ? { suggestion } : {}),
        nextStep: `Run 'govdata ${source.name} --help' to list available endpoints.`,
        secrets,
      },
    ),
  };
};

const collectCatalogSecrets = (
  catalog: SourceCatalog,
  baseSecrets: readonly string[],
  readEnv?: ReadEnv,
): readonly string[] => {
  if (readEnv === undefined) return baseSecrets;
  const collected: string[] = [...baseSecrets];
  for (const source of catalog.sources) {
    if (source.auth.kind === 'none') continue;
    const raw = readEnv(source.auth.envVar);
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed === '') continue;
    collected.push(trimmed);
    if (raw !== trimmed) collected.push(raw);
  }
  return collected;
};

const formatUnexpectedError = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return 'unexpected error';
  }
};

/**
 * Imperative shell executing a CLI invocation against a SourceCatalog (D8, D11, D29–D36).
 * Always returns a CliOutcome with clean stdout/stderr separation and semantic exit codes (0/1/2/3).
 */
export const runCli = async (
  argv: readonly string[],
  catalog: SourceCatalog,
  options: RunCliOptions,
): Promise<CliOutcome> => {
  let activeSecrets: readonly string[] = options.secrets ?? [];
  try {
    activeSecrets = collectCatalogSecrets(catalog, activeSecrets, options.readEnv);
    const parsed = parseCliArgs(argv);
    if (!parsed.ok) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: formatCliError(parsed.error.message, {
          ...(parsed.error.nextStep !== undefined ? { nextStep: parsed.error.nextStep } : {}),
          secrets: activeSecrets,
        }),
      };
    }

    const command = parsed.value;
    switch (command.kind) {
      case 'version':
        return { exitCode: 0, stdout: `${options.version}\n`, stderr: '' };

      case 'help': {
        switch (command.level) {
          case 'top': {
            const sources = listSources(catalog);
            const text = command.json ? renderTopHelpJson(options.version, sources) : renderTopHelp(sources);
            return { exitCode: 0, stdout: `${text}\n`, stderr: '' };
          }
          case 'source': {
            const inspected = inspectEndpoint(catalog, command.source);
            if (!inspected.ok || inspected.value.kind !== 'source') {
              return unknownSourceOutcome(catalog, command.source, activeSecrets);
            }
            const text = command.json ? renderSourceHelpJson(inspected.value) : renderSourceHelp(inspected.value);
            return { exitCode: 0, stdout: `${text}\n`, stderr: '' };
          }
          case 'endpoint': {
            const source = catalog.byIdentifier.get(command.source);
            if (source === undefined) {
              return unknownSourceOutcome(catalog, command.source, activeSecrets);
            }
            const inspected = inspectEndpoint(catalog, command.source, command.endpoint);
            if (!inspected.ok || inspected.value.kind !== 'endpoint') {
              return unknownEndpointOutcome(catalog, command.source, command.endpoint, activeSecrets);
            }
            const text = command.json ? renderEndpointHelpJson(inspected.value) : renderEndpointHelp(inspected.value);
            return { exitCode: 0, stdout: `${text}\n`, stderr: '' };
          }
          default:
            return command satisfies never;
        }
      }

      case 'query': {
        const source = catalog.byIdentifier.get(command.source);
        if (source === undefined) {
          return unknownSourceOutcome(catalog, command.source, activeSecrets);
        }

        const endpoint = source.endpoints.find((ep) => ep.name === command.endpoint);
        if (endpoint === undefined) {
          return unknownEndpointOutcome(catalog, command.source, command.endpoint, activeSecrets);
        }

        const resolvedParams = resolveCliFlags(source.name, endpoint, command.rawFlags);
        if (!resolvedParams.ok) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: formatCliError(resolvedParams.error.message, {
              ...(resolvedParams.error.nextStep !== undefined ? { nextStep: resolvedParams.error.nextStep } : {}),
              secrets: activeSecrets,
            }),
          };
        }

        if (options.fetchHttp === undefined) {
          return {
            exitCode: 3,
            stdout: '',
            stderr: formatCliError('internal error: HTTP port is not configured for CLI query execution.', {
              secrets: activeSecrets,
            }),
          };
        }

        const ports: ExecuteQueryPorts = {
          fetchHttp: options.fetchHttp,
          ...(options.readEnv !== undefined ? { readEnv: options.readEnv } : {}),
          ...(options.now !== undefined ? { now: options.now } : {}),
          ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
        };

        const queryRequest = { source: source.name, endpoint: endpoint.name, params: resolvedParams.value };
        const executed = command.all
          ? await collectPages(
              catalog,
              queryRequest,
              ports,
              command.maxPages !== undefined ? { maxPages: command.maxPages } : undefined,
            )
          : await executeQuery(catalog, queryRequest, ports);
        if (!executed.ok) {
          const nextStep = buildCliErrorNextStep(executed.error, source, endpoint);
          const enrichedError: QueryError = { ...executed.error, nextStep };
          return {
            exitCode: mapErrorToExitCode(enrichedError),
            stdout: '',
            stderr: formatCliError(enrichedError.message, {
              ...(enrichedError.nextStep !== undefined ? { nextStep: enrichedError.nextStep } : {}),
              secrets: activeSecrets,
            }),
          };
        }

        const empty = isEmptyQueryResult(executed.value, endpoint.formatters);
        const emptyNextStep = empty
          ? (executed.value.meta.nextStep ?? buildEmptyResultNextStep(executed.value.source, executed.value.endpoint))
          : undefined;
        const resultToFormat: QueryResult<unknown> =
          emptyNextStep !== undefined
            ? { ...executed.value, meta: { ...executed.value.meta, nextStep: emptyNextStep } }
            : executed.value;

        const rendered = formatResult(resultToFormat, command.format, endpoint.formatters);
        const stdout = rendered === '' ? '' : `${rendered}\n`;
        const stderr =
          emptyNextStep !== undefined && command.format !== 'json' && !command.quiet
            ? `Next step: ${emptyNextStep}\n`
            : '';

        return { exitCode: 0, stdout, stderr };
      }

      default:
        return command satisfies never;
    }
  } catch (error) {
    return {
      exitCode: 3,
      stdout: '',
      stderr: formatCliError(`internal error: ${formatUnexpectedError(error)}`, { secrets: activeSecrets }),
    };
  }
};
