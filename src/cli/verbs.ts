import type { Endpoint, OutputFormat, RawParamValue } from '../query/nouns.ts';
import { type DataSourceName, err, ok, type Result } from '../shared/types.ts';
import type { CliCommand, CliParseError, RawCliFlag } from './nouns.ts';

const STRICT_INTEGER_RE = /^[+-]?\d+$/;
const NEGATIVE_NUMBER_RE = /^-(?:\d+\.?\d*|\.\d+)$/;

const parseError = (message: string, nextStep?: string): Result<never, CliParseError> =>
  err(nextStep !== undefined ? { message, nextStep } : { message });

const parseFormatValue = (raw: string): Result<OutputFormat, CliParseError> => {
  switch (raw) {
    case 'json':
    case 'markdown':
    case 'csv':
    case 'summary':
      return ok(raw);
    default:
      return parseError(
        `unknown output format "${raw}" (expected json, markdown, csv, or summary).`,
        'Use --format json, markdown, csv, or summary.',
      );
  }
};

const parseMaxPagesValue = (raw: string): Result<number, CliParseError> => {
  const trimmed = raw.trim();
  if (!STRICT_INTEGER_RE.test(trimmed)) {
    return parseError(
      `--max-pages must be a positive integer (got "${raw}").`,
      'Pass a positive whole number such as --max-pages 5.',
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return parseError(
      `--max-pages must be a positive integer (got "${raw}").`,
      'Pass a positive whole number such as --max-pages 5.',
    );
  }
  return ok(parsed);
};

const isGlobalBooleanFlag = (name: string): boolean =>
  name === 'help' || name === 'version' || name === 'json' || name === 'all' || name === 'quiet';

const isGlobalValueFlag = (name: string): boolean => name === 'format' || name === 'max-pages';

/**
 * Pure CLI argv parser enforcing long-flag-only syntax (D11, D29, D30, D31, D33).
 * Preserves raw parameter flag strings untouched for schema-typed validation (D6, D15).
 */
export const parseCliArgs = (argv: readonly string[]): Result<CliCommand, CliParseError> => {
  const positionals: string[] = [];
  const rawFlags: RawCliFlag[] = [];
  const prePositionalFlags: string[] = [];
  const seenGlobalFlags: string[] = [];

  let help = false;
  let version = false;
  let json = false;
  let quiet = false;
  let all = false;
  let explicitFormat: OutputFormat | undefined;
  let maxPages: number | undefined;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? '';

    if (token.startsWith('--')) {
      const body = token.slice(2);
      const eq = body.indexOf('=');
      const name = eq === -1 ? body : body.slice(0, eq);
      const inlineValue = eq === -1 ? undefined : body.slice(eq + 1);

      if (name === '') {
        return parseError(`flag "${token}" is missing a name.`, "Run 'govdata --help' to see supported global flags.");
      }

      if (isGlobalBooleanFlag(name)) {
        if (inlineValue !== undefined) {
          return parseError(`flag "--${name}" does not take a value.`, `Pass --${name} without an inline value.`);
        }
        seenGlobalFlags.push(`--${name}`);
        if (name === 'help') help = true;
        if (name === 'version') version = true;
        if (name === 'json') json = true;
        if (name === 'all') all = true;
        if (name === 'quiet') quiet = true;
        continue;
      }

      if (isGlobalValueFlag(name)) {
        seenGlobalFlags.push(`--${name}`);
        let rawVal: string | undefined;
        if (inlineValue !== undefined) {
          rawVal = inlineValue;
        } else {
          const next = argv[i + 1];
          if (
            next === undefined ||
            (next.startsWith('-') && !(name === 'max-pages' && NEGATIVE_NUMBER_RE.test(next)))
          ) {
            return parseError(
              `flag "--${name}" requires a value.`,
              name === 'format'
                ? 'Pass --format json, markdown, csv, or summary.'
                : 'Pass a positive whole number such as --max-pages 5.',
            );
          }
          rawVal = next;
          i++;
        }

        if (name === 'format') {
          if (explicitFormat !== undefined) {
            return parseError('duplicate flag "--format".', 'Specify --format only once.');
          }
          const parsedFormat = parseFormatValue(rawVal);
          if (!parsedFormat.ok) return parsedFormat;
          explicitFormat = parsedFormat.value;
        } else {
          if (maxPages !== undefined) {
            return parseError('duplicate flag "--max-pages".', 'Specify --max-pages only once.');
          }
          const parsedMax = parseMaxPagesValue(rawVal);
          if (!parsedMax.ok) return parsedMax;
          maxPages = parsedMax.value;
        }
        continue;
      }

      if (positionals.length < 2) {
        prePositionalFlags.push(`--${name}`);
        continue;
      }

      if (inlineValue !== undefined) {
        rawFlags.push({ rawFlag: `--${name}`, name, value: inlineValue, hasExplicitValue: true });
      } else {
        const next = argv[i + 1];
        if (next !== undefined && (!next.startsWith('-') || NEGATIVE_NUMBER_RE.test(next))) {
          rawFlags.push({ rawFlag: `--${name}`, name, value: next, hasExplicitValue: true });
          i++;
        } else {
          rawFlags.push({ rawFlag: `--${name}`, name, hasExplicitValue: false });
        }
      }
      continue;
    }

    if (token.startsWith('-')) {
      return parseError(
        `short flags are not supported (got "${token}"). Use long flags such as --help.`,
        "Run 'govdata --help' to see supported global flags.",
      );
    }

    positionals.push(token);
  }

  if (version) {
    const extraGlobal = seenGlobalFlags.find((flag) => flag !== '--version');
    if (extraGlobal !== undefined) {
      return parseError(`unexpected flag "${extraGlobal}" with --version.`, "Run 'govdata --version' on its own.");
    }
    if (prePositionalFlags.length > 0) {
      return parseError(
        `unexpected flag "${prePositionalFlags[0]}" with --version.`,
        "Run 'govdata --version' on its own.",
      );
    }
    if (rawFlags.length > 0) {
      return parseError(
        `unexpected flag "${rawFlags[0]?.rawFlag}" with --version.`,
        "Run 'govdata --version' on its own.",
      );
    }
    if (positionals.length > 0) {
      return parseError(
        `unexpected argument "${positionals[0]}" with --version.`,
        "Run 'govdata --version' on its own.",
      );
    }
    return ok({ kind: 'version' });
  }

  if (help) {
    const extraGlobal = seenGlobalFlags.find((flag) => flag !== '--help' && flag !== '--json');
    if (extraGlobal !== undefined) {
      return parseError(
        `unexpected flag "${extraGlobal}" with --help.`,
        "Use '--help' or '--help --json' without query flags.",
      );
    }
    if (prePositionalFlags.length > 0) {
      return parseError(
        `unexpected flag "${prePositionalFlags[0]}" with --help.`,
        "Use '--help' or '--help --json' without query flags.",
      );
    }
    if (rawFlags.length > 0) {
      return parseError(
        `unexpected flag "${rawFlags[0]?.rawFlag}" with --help.`,
        "Use '--help' or '--help --json' without query flags.",
      );
    }
    if (positionals.length > 2) {
      const source = positionals[0] ?? '<source>';
      const endpoint = positionals[1] ?? '<endpoint>';
      const extra = positionals[2] ?? '';
      return parseError(
        `unexpected positional argument "${extra}". Pass parameters as long flags (--param value).`,
        `Run 'govdata ${source} ${endpoint} --help' to see valid parameters.`,
      );
    }
    if (positionals.length === 0) {
      return ok({ kind: 'help', level: 'top', json });
    }
    if (positionals.length === 1) {
      const source = positionals[0] ?? '';
      return ok({ kind: 'help', level: 'source', source, json });
    }
    const source = positionals[0] ?? '';
    const endpoint = positionals[1] ?? '';
    return ok({ kind: 'help', level: 'endpoint', source, endpoint, json });
  }

  if (prePositionalFlags.length > 0) {
    return parseError(
      `parameter flag "${prePositionalFlags[0]}" must appear after <source> <endpoint>.`,
      "Run 'govdata <source> <endpoint> [--param value ...]'.",
    );
  }

  if (positionals.length > 2) {
    const source = positionals[0] ?? '<source>';
    const endpoint = positionals[1] ?? '<endpoint>';
    const extra = positionals[2] ?? '';
    return parseError(
      `unexpected positional argument "${extra}". Pass parameters as long flags (--param value).`,
      `Run 'govdata ${source} ${endpoint} --help' to see valid parameters.`,
    );
  }

  const hasAnyFlag = seenGlobalFlags.length > 0 || rawFlags.length > 0;

  if (positionals.length === 0) {
    if (!hasAnyFlag) {
      return ok({ kind: 'help', level: 'top', json: false });
    }
    return parseError('missing data source and endpoint.', "Run 'govdata --help' to list available data sources.");
  }

  if (positionals.length === 1) {
    const source = positionals[0] ?? '';
    if (!hasAnyFlag) {
      return ok({ kind: 'help', level: 'source', source, json: false });
    }
    return parseError(
      `missing endpoint for data source "${source}".`,
      `Run 'govdata ${source} --help' to list available endpoints.`,
    );
  }

  if (json && explicitFormat !== undefined && explicitFormat !== 'json') {
    return parseError(
      `cannot combine --json with --format ${explicitFormat}.`,
      'Use either --json or --format <json|markdown|csv|summary>.',
    );
  }

  if (maxPages !== undefined && !all) {
    return parseError('--max-pages requires --all.', 'Pass --all alongside --max-pages <n> to collect multiple pages.');
  }

  const source = positionals[0] ?? '';
  const endpoint = positionals[1] ?? '';
  const format: OutputFormat = explicitFormat ?? 'json';

  return ok({
    kind: 'query',
    source,
    endpoint,
    rawFlags,
    format,
    quiet,
    all,
    ...(maxPages !== undefined ? { maxPages } : {}),
  });
};

/**
 * Resolves raw CLI parameter flags against an Endpoint's single parameter schema (D6, D15, D30, I1, I2).
 * Accepts exact parameter names and kebab-case equivalents, maps bare boolean flags to "true", collects
 * repeated list flags, rejects duplicate non-list flags and unknown parameters, and preserves raw strings.
 */
export const resolveCliFlags = (
  sourceName: DataSourceName,
  endpoint: Endpoint,
  rawFlags: readonly RawCliFlag[],
): Result<Readonly<Record<string, RawParamValue>>, CliParseError> => {
  const flagToParam = new Map<string, string>();
  for (const paramName of Object.keys(endpoint.params)) {
    flagToParam.set(paramName, paramName);
  }
  for (const paramName of Object.keys(endpoint.params)) {
    const kebab = paramName.replaceAll('_', '-');
    if (!flagToParam.has(kebab)) {
      flagToParam.set(kebab, paramName);
    }
  }

  const helpNextStep = `Run 'govdata ${sourceName} ${endpoint.name} --help' to see valid parameters.`;
  const resolved: Record<string, string | string[]> = {};

  for (const flag of rawFlags) {
    const paramName = flagToParam.get(flag.name);
    if (paramName === undefined) {
      return parseError(`unknown parameter "${flag.name}".`, helpNextStep);
    }
    const spec = endpoint.params[paramName];
    if (spec === undefined) {
      return parseError(`unknown parameter "${flag.name}".`, helpNextStep);
    }

    let rawValue: string;
    if (flag.hasExplicitValue) {
      rawValue = flag.value ?? '';
    } else if (spec.kind === 'boolean') {
      rawValue = 'true';
    } else {
      return parseError(`flag "${flag.rawFlag}" requires a value.`, helpNextStep);
    }

    const existing = Object.hasOwn(resolved, paramName) ? resolved[paramName] : undefined;
    if (spec.kind === 'string[]') {
      const tokens = rawValue === '' ? (spec.allowEmpty ? [] : ['']) : rawValue.split(',');
      const prior = existing === undefined ? [] : typeof existing === 'string' ? [existing] : existing;
      const nextValue: string[] = [...prior, ...tokens];
      Object.defineProperty(resolved, paramName, {
        value: nextValue,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      if (existing !== undefined) {
        const displayFlag = `--${paramName.replaceAll('_', '-')}`;
        return parseError(`duplicate flag for parameter "${paramName}".`, `Specify ${displayFlag} only once.`);
      }
      Object.defineProperty(resolved, paramName, {
        value: rawValue,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  return ok(resolved);
};
