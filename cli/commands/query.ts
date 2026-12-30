import { collectPages, executeQuery, paginatePages } from '../../src/query/executor.ts';
import {
  type AuthRequirement,
  formatQueryError,
  type OutputFormat,
  type ParamDescriptor,
  type RawParamValue,
  type SourceCatalog,
} from '../../src/query/nouns.ts';
import { formatJson, formatResult, listSources } from '../../src/query/queries.ts';
import { buildCatalog, inspectEndpoint } from '../../src/query/verbs.ts';
import { err, ok, type Result } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const formatAuth = (auth: AuthRequirement): string => {
  switch (auth.kind) {
    case 'none':
      return 'none';
    case 'optional':
      return `optional(${auth.envVar})`;
    case 'required':
      return `required(${auth.envVar})`;
    default:
      return auth satisfies never;
  }
};

const formatParamDescriptor = (param: ParamDescriptor): string => {
  const typeLabel =
    param.kind === 'enum' && param.values !== undefined ? `enum[${param.values.join('|')}]` : param.kind;
  const reqLabel = param.required ? 'required' : 'optional';
  return `param: ${param.name} (${typeLabel}, ${reqLabel}) - ${param.description}`;
};

export const parseRawTokens = (tokens: readonly string[]): Result<Readonly<Record<string, RawParamValue>>, string> => {
  const params: Record<string, string | string[]> = {};
  for (const token of tokens) {
    const eq = token.indexOf('=');
    if (eq <= 0) {
      return err(`validation: invalid parameter token "${token}" (expected key=value)`);
    }
    const key = token.slice(0, eq);
    const value = token.slice(eq + 1);
    const existing = Object.hasOwn(params, key) ? params[key] : undefined;
    const nextValue: string | string[] =
      existing === undefined ? value : typeof existing === 'string' ? [existing, value] : [...existing, value];
    Object.defineProperty(params, key, {
      value: nextValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return ok(params);
};

export const listSourcesCommand: Command = {
  kind: 'domain',
  usage: 'list-sources',
  summary: 'list registered Data Sources in the Source Catalog',
  run: async (_args, world) => {
    const catalog = buildCatalog(world.httpSource.sources());
    if (!catalog.ok) return err(formatQueryError(catalog.error));

    const summaries = listSources(catalog.value);
    if (summaries.length === 0) return ok(['(no data sources registered)']);
    return ok(
      summaries.map((source) => {
        const aliases = source.aliases.length > 0 ? source.aliases.join(', ') : 'none';
        return `${source.name} (aliases: ${aliases}) auth=${formatAuth(source.auth)} endpoints=${source.endpointCount}`;
      }),
    );
  },
};

export const inspectEndpointCommand: Command = {
  kind: 'domain',
  usage: 'inspect-endpoint <source> [endpoint]',
  summary: 'inspect a Data Source or a single Endpoint schema',
  run: async ([sourceRef, endpointName], world) => {
    if (sourceRef === undefined) return err(`usage: ${inspectEndpointCommand.usage}`);

    const catalog = buildCatalog(world.httpSource.sources());
    if (!catalog.ok) return err(formatQueryError(catalog.error));

    const inspected = inspectEndpoint(catalog.value, sourceRef, endpointName);
    if (!inspected.ok) return err(formatQueryError(inspected.error));

    const value = inspected.value;
    if (value.kind === 'source') {
      const aliases = value.aliases.length > 0 ? value.aliases.join(', ') : 'none';
      return ok([
        `source: ${value.name} (aliases: ${aliases}) auth=${formatAuth(value.auth)}`,
        ...value.endpoints.map((ep) => `endpoint: ${ep.name} - ${ep.description}`),
      ]);
    }

    return ok([
      `source: ${value.source}`,
      `endpoint: ${value.name} - ${value.description}`,
      ...value.params.map(formatParamDescriptor),
      `responseFields: ${value.responseFields.join(', ')}`,
    ]);
  },
};

export const queryCommand: Command = {
  kind: 'domain',
  usage: 'query <source> <endpoint> [key=value ...]',
  summary: 'validate and execute a read-only Query returning canonical JSON',
  run: async ([sourceRef, endpointName, ...rawTokens], world) => {
    if (sourceRef === undefined || endpointName === undefined) {
      return err(`usage: ${queryCommand.usage}`);
    }

    const catalog = buildCatalog(world.httpSource.sources());
    if (!catalog.ok) return err(formatQueryError(catalog.error));

    const parsedParams = parseRawTokens(rawTokens);
    if (!parsedParams.ok) return err(parsedParams.error);

    const result = await executeQuery(
      catalog.value,
      { source: sourceRef, endpoint: endpointName, params: parsedParams.value },
      {
        fetchHttp: world.httpSource.fetchHttp,
        readEnv: world.httpSource.readEnv,
        now: world.clock.now,
        sleep: async (ms) => {
          world.clock.advance({ ms });
        },
      },
    );
    if (!result.ok) return err(formatQueryError(result.error));

    const endpoint = findEndpoint(catalog.value, result.value.source, result.value.endpoint);
    world.lastResult = {
      result: result.value,
      ...(endpoint?.formatters !== undefined ? { formatters: endpoint.formatters } : {}),
    };

    return ok([formatJson(result.value)]);
  },
};

const findEndpoint = (catalog: SourceCatalog, sourceName: string, endpointName: string) =>
  catalog.byIdentifier.get(sourceName)?.endpoints.find((ep) => ep.name === endpointName);

const parseOutputFormat = (raw: string): Result<OutputFormat, string> => {
  switch (raw) {
    case 'json':
    case 'markdown':
    case 'csv':
    case 'summary':
      return ok(raw);
    default:
      return err(`validation: unknown output format "${raw}" (expected json, markdown, csv, or summary)`);
  }
};

export const formatCommand: Command = {
  kind: 'domain',
  usage: 'format <json|markdown|csv|summary>',
  summary: 'format the most recent Query Result as JSON, Markdown, CSV, or summary text',
  run: async ([rawFormat, ...extra], world) => {
    if (rawFormat === undefined || extra.length > 0) {
      return err(`usage: ${formatCommand.usage}`);
    }
    const parsedFormat = parseOutputFormat(rawFormat);
    if (!parsedFormat.ok) return err(parsedFormat.error);

    if (world.lastResult === undefined) {
      return err('validation: no query result available to format; run query or paginate first');
    }

    const rendered = formatResult(world.lastResult.result, parsedFormat.value, world.lastResult.formatters);
    if (rendered === '') return ok(['(empty)']);
    return ok(rendered.split('\n'));
  },
};

export const paginateCommand: Command = {
  kind: 'domain',
  usage: 'paginate <all|pages> <source> <endpoint> [--max-pages=<n>] [key=value ...]',
  summary: 'paginate a Query lazily across pages or collect bounded results',
  run: async ([mode, sourceRef, endpointName, ...rawTokens], world) => {
    if ((mode !== 'all' && mode !== 'pages') || sourceRef === undefined || endpointName === undefined) {
      return err(`usage: ${paginateCommand.usage}`);
    }

    let rawMaxPages: string | undefined;
    const paramTokens: string[] = [];
    for (const token of rawTokens) {
      if (token.startsWith('--max-pages=')) {
        if (rawMaxPages !== undefined) {
          return err('validation: duplicate "--max-pages" option');
        }
        rawMaxPages = token.slice('--max-pages='.length);
      } else {
        paramTokens.push(token);
      }
    }

    let maxPages: number | undefined;
    if (rawMaxPages !== undefined) {
      const parsed = Number(rawMaxPages);
      if (!/^-?\d+(?:\.\d+)?$/.test(rawMaxPages) || !Number.isSafeInteger(parsed) || parsed < 1) {
        return err(`validation: maxPages must be a positive integer (got "${rawMaxPages}")`);
      }
      maxPages = parsed;
    }

    const catalog = buildCatalog(world.httpSource.sources());
    if (!catalog.ok) return err(formatQueryError(catalog.error));

    const parsedParams = parseRawTokens(paramTokens);
    if (!parsedParams.ok) return err(parsedParams.error);

    const ports = {
      fetchHttp: world.httpSource.fetchHttp,
      readEnv: world.httpSource.readEnv,
      now: world.clock.now,
      sleep: async (ms: number) => {
        world.clock.advance({ ms });
      },
    };
    const options = maxPages !== undefined ? { maxPages } : undefined;
    const request = { source: sourceRef, endpoint: endpointName, params: parsedParams.value };

    if (mode === 'all') {
      const collected = await collectPages(catalog.value, request, ports, options);
      if (!collected.ok) return err(formatQueryError(collected.error));
      const endpoint = findEndpoint(catalog.value, collected.value.source, collected.value.endpoint);
      world.lastResult = {
        result: collected.value,
        ...(endpoint?.formatters !== undefined ? { formatters: endpoint.formatters } : {}),
      };
      return ok([formatJson(collected.value)]);
    }

    const lines: string[] = [];
    let pageNumber = 0;
    for await (const step of paginatePages(catalog.value, request, ports, options)) {
      if (!step.ok) {
        if (lines.length === 0) return err(formatQueryError(step.error));
        lines.push(`error: ${formatQueryError(step.error)}`);
        return ok(lines);
      }
      pageNumber++;
      const endpoint = findEndpoint(catalog.value, step.value.source, step.value.endpoint);
      world.lastResult = {
        result: step.value,
        ...(endpoint?.formatters !== undefined ? { formatters: endpoint.formatters } : {}),
      };
      lines.push(`page ${pageNumber}: ${formatJson(step.value)}`);
    }
    return ok(lines.length > 0 ? lines : ['(0 pages yielded)']);
  },
};
