import { describe, expect, it } from 'vitest';
import { createDogeMock } from '../integrations/doge/mock.ts';
import { dogeSource } from '../integrations/doge/source.ts';
import { createHttpSourceMock } from '../integrations/http-source/mock.ts';
import type { QueryError } from '../query/nouns.ts';
import { buildCatalog, inspectEndpoint } from '../query/verbs.ts';
import { DataSourceName, EndpointName } from '../shared/types.ts';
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
import { runCli } from './runner.ts';
import { parseCliArgs, resolveCliFlags } from './verbs.ts';

const buildTestCatalog = () => {
  const mock = createHttpSourceMock();
  const built = buildCatalog([...mock.sources(), dogeSource]);
  if (!built.ok) throw new Error(built.error.message);
  return { catalog: built.value, mock };
};

describe('parseCliArgs (UC-1, UC-2, UC-3, UC-4, UC-6, D29, D30, D31, D33)', () => {
  it('parses bare invocation as top-level help', () => {
    expect(parseCliArgs([])).toEqual({
      ok: true,
      value: { kind: 'help', level: 'top', json: false },
    });
  });

  it('parses --version cleanly and rejects extra args with --version', () => {
    expect(parseCliArgs(['--version'])).toEqual({
      ok: true,
      value: { kind: 'version' },
    });
    const extra = parseCliArgs(['--version', 'doge']);
    expect(extra.ok).toBe(false);
    if (!extra.ok) {
      expect(extra.error.message).toBe('unexpected argument "doge" with --version.');
    }

    const manyPositionals = parseCliArgs(['--version', 'a', 'b', 'c']);
    expect(manyPositionals.ok).toBe(false);
    if (!manyPositionals.ok) {
      expect(manyPositionals.error.message).toBe('unexpected argument "a" with --version.');
      expect(manyPositionals.error.nextStep).toBe("Run 'govdata --version' on its own.");
    }
  });

  it('parses top, source, and endpoint --help and --help --json', () => {
    expect(parseCliArgs(['--help'])).toEqual({
      ok: true,
      value: { kind: 'help', level: 'top', json: false },
    });
    expect(parseCliArgs(['--help', '--json'])).toEqual({
      ok: true,
      value: { kind: 'help', level: 'top', json: true },
    });
    expect(parseCliArgs(['doge'])).toEqual({
      ok: true,
      value: { kind: 'help', level: 'source', source: 'doge', json: false },
    });
    expect(parseCliArgs(['sa', '--help', '--json'])).toEqual({
      ok: true,
      value: { kind: 'help', level: 'source', source: 'sa', json: true },
    });
    expect(parseCliArgs(['doge', 'grants', '--help'])).toEqual({
      ok: true,
      value: { kind: 'help', level: 'endpoint', source: 'doge', endpoint: 'grants', json: false },
    });
    expect(parseCliArgs(['doge', 'grants', '--help', '--json'])).toEqual({
      ok: true,
      value: { kind: 'help', level: 'endpoint', source: 'doge', endpoint: 'grants', json: true },
    });
  });

  it('rejects single-letter short flags locally', () => {
    const parsed = parseCliArgs(['-h']);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.message).toBe('short flags are not supported (got "-h"). Use long flags such as --help.');
    }
  });

  it('rejects extra positional arguments beyond source and endpoint', () => {
    const parsed = parseCliArgs(['doge', 'grants', 'extra', '--help']);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.message).toBe(
        'unexpected positional argument "extra". Pass parameters as long flags (--param value).',
      );
      expect(parsed.error.nextStep).toBe("Run 'govdata doge grants --help' to see valid parameters.");
    }
  });

  it('rejects conflicting --json and non-json --format', () => {
    const parsed = parseCliArgs(['doge', 'grants', '--json', '--format', 'csv']);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.message).toBe('cannot combine --json with --format csv.');
    }
  });

  it('allows --json paired with --format json', () => {
    const parsed = parseCliArgs(['doge', 'grants', '--json', '--format', 'json']);
    expect(parsed.ok).toBe(true);
    if (parsed.ok && parsed.value.kind === 'query') {
      expect(parsed.value.format).toBe('json');
    }
  });

  it('rejects --max-pages without --all and invalid --max-pages values', () => {
    const withoutAll = parseCliArgs(['doge', 'grants', '--max-pages', '2']);
    expect(withoutAll.ok).toBe(false);
    if (!withoutAll.ok) {
      expect(withoutAll.error.message).toBe('--max-pages requires --all.');
    }

    const badValue = parseCliArgs(['doge', 'grants', '--all', '--max-pages', '0']);
    expect(badValue.ok).toBe(false);
    if (!badValue.ok) {
      expect(badValue.error.message).toBe('--max-pages must be a positive integer (got "0").');
    }

    const decimalValue = parseCliArgs(['doge', 'grants', '--all', '--max-pages=1.5']);
    expect(decimalValue.ok).toBe(false);

    const leadingDotNegMax = parseCliArgs(['doge', 'grants', '--all', '--max-pages', '-.5']);
    expect(leadingDotNegMax.ok).toBe(false);
    if (!leadingDotNegMax.ok) {
      expect(leadingDotNegMax.error.message).toBe('--max-pages must be a positive integer (got "-.5").');
    }

    const leadingDotNegParam = parseCliArgs(['doge', 'grants', '--ratio', '-.5']);
    expect(leadingDotNegParam.ok).toBe(true);
    if (leadingDotNegParam.ok && leadingDotNegParam.value.kind === 'query') {
      expect(leadingDotNegParam.value.rawFlags).toEqual([
        { rawFlag: '--ratio', name: 'ratio', value: '-.5', hasExplicitValue: true },
      ]);
    }

    const prePositionalParam = parseCliArgs(['--active', 'sa', 'records', '--code', '00421']);
    expect(prePositionalParam.ok).toBe(false);
    if (!prePositionalParam.ok) {
      expect(prePositionalParam.error.message).toBe('parameter flag "--active" must appear after <source> <endpoint>.');
    }

    const midPositionalParam = parseCliArgs(['sa', '--active', 'records', '--code', '00421']);
    expect(midPositionalParam.ok).toBe(false);
    if (!midPositionalParam.ok) {
      expect(midPositionalParam.error.message).toBe('parameter flag "--active" must appear after <source> <endpoint>.');
    }

    const preGlobalStillWorks = parseCliArgs(['--format', 'markdown', 'ra', 'sparse_rows']);
    expect(preGlobalStillWorks.ok).toBe(true);

    const prePositionalWithValue = parseCliArgs(['--code', '00421', 'sa', 'records']);
    expect(prePositionalWithValue.ok).toBe(false);
    if (!prePositionalWithValue.ok) {
      expect(prePositionalWithValue.error.message).toBe(
        'parameter flag "--code" must appear after <source> <endpoint>.',
      );
    }

    const midPositionalWithValue = parseCliArgs(['sa', '--code', '00421', 'records']);
    expect(midPositionalWithValue.ok).toBe(false);
    if (!midPositionalWithValue.ok) {
      expect(midPositionalWithValue.error.message).toBe(
        'parameter flag "--code" must appear after <source> <endpoint>.',
      );
    }

    const prePositionalWithHelp = parseCliArgs(['--code', '00421', 'sa', 'records', '--help']);
    expect(prePositionalWithHelp.ok).toBe(false);
    if (!prePositionalWithHelp.ok) {
      expect(prePositionalWithHelp.error.message).toBe('unexpected flag "--code" with --help.');
    }

    const prePositionalWithVersion = parseCliArgs(['--unknown', 'val', '--version']);
    expect(prePositionalWithVersion.ok).toBe(false);
    if (!prePositionalWithVersion.ok) {
      expect(prePositionalWithVersion.error.message).toBe('unexpected flag "--unknown" with --version.');
    }

    const dupFormat = parseCliArgs(['doge', 'grants', '--format', 'json', '--format', 'csv']);
    expect(dupFormat.ok).toBe(false);
    if (!dupFormat.ok) {
      expect(dupFormat.error.message).toBe('duplicate flag "--format".');
    }

    const dupMaxPages = parseCliArgs(['doge', 'grants', '--all', '--max-pages', '1', '--max-pages', '2']);
    expect(dupMaxPages.ok).toBe(false);
    if (!dupMaxPages.ok) {
      expect(dupMaxPages.error.message).toBe('duplicate flag "--max-pages".');
    }

    const idempotentGlobals = parseCliArgs(['--quiet', '--quiet', '--json', '--json', 'doge', 'grants']);
    expect(idempotentGlobals.ok).toBe(true);
    if (idempotentGlobals.ok && idempotentGlobals.value.kind === 'query') {
      expect(idempotentGlobals.value.quiet).toBe(true);
      expect(idempotentGlobals.value.format).toBe('json');
    }
  });

  it('rejects missing values on value-taking global flags and unknown --format', () => {
    const missingFormat = parseCliArgs(['doge', 'grants', '--format']);
    expect(missingFormat.ok).toBe(false);
    if (!missingFormat.ok) {
      expect(missingFormat.error.message).toBe('flag "--format" requires a value.');
    }

    const badFormat = parseCliArgs(['doge', 'grants', '--format', 'xml']);
    expect(badFormat.ok).toBe(false);
    if (!badFormat.ok) {
      expect(badFormat.error.message).toBe('unknown output format "xml" (expected json, markdown, csv, or summary).');
    }
  });

  it('rejects stray flags alongside --help', () => {
    const parsed = parseCliArgs(['doge', '--help', '--quiet']);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.message).toBe('unexpected flag "--quiet" with --help.');
    }
  });
});

describe('suggestClosest (UC-12, D33)', () => {
  it('returns close case-insensitive matches and omits distant strings', () => {
    const sources = ['sample-agency', 'secure-agency', 'paged-agency', 'report-agency', 'doge'];
    expect(suggestClosest('dog', sources)).toBe('doge');
    expect(suggestClosest('DOGE', sources)).toBe('doge');
    expect(suggestClosest('sample-agncy', sources)).toBe('sample-agency');
    expect(suggestClosest('zzzzzz', sources)).toBeUndefined();
    expect(suggestClosest('xy', ['sa', 'pg'])).toBeUndefined();
  });

  it('suggests close endpoint names deterministically', () => {
    expect(suggestClosest('recors', ['records', 'detail'])).toBe('records');
    expect(suggestClosest('grant', ['grants', 'contracts', 'leases', 'payments', 'statistics'])).toBe('grants');
  });
});

describe('help renderers and formatCliError (UC-2, UC-3, UC-4, UC-12, D6, D11, D34, D35, I1)', () => {
  it('renders progressive human and JSON help derived from Source Catalog', () => {
    const { catalog } = buildTestCatalog();
    const topJson = JSON.parse(
      renderTopHelpJson(
        '0.0.0',
        catalog.sources.map((s) => ({
          name: s.name,
          aliases: s.aliases,
          auth: s.auth,
          endpointCount: s.endpoints.length,
        })),
      ),
    );
    expect(topJson.name).toBe('govdata');
    expect(topJson.version).toBe('0.0.0');
    expect(topJson.sources.length).toBe(5);

    const sourceInspect = inspectEndpoint(catalog, 'sec');
    expect(sourceInspect.ok).toBe(true);
    if (!sourceInspect.ok || sourceInspect.value.kind !== 'source') return;
    expect(renderSourceHelp(sourceInspect.value)).toContain('Auth: required (SECURE_API_KEY)');
    expect(JSON.parse(renderSourceHelpJson(sourceInspect.value)).source).toBe('secure-agency');

    const endpointInspect = inspectEndpoint(catalog, 'doge', 'grants');
    expect(endpointInspect.ok).toBe(true);
    if (!endpointInspect.ok || endpointInspect.value.kind !== 'endpoint') return;
    expect(endpointInspect.value.pagination).toEqual({ kind: 'page', pageParam: 'page' });
    const helpText = renderEndpointHelp(endpointInspect.value);
    expect(helpText).toContain('Pagination: page (via --page)');
    expect(helpText).toContain('--per-page <integer 1..500>');
    expect(JSON.parse(renderEndpointHelpJson(endpointInspect.value)).pagination).toEqual({
      kind: 'page',
      pageParam: 'page',
    });

    const topText = renderTopHelp(
      catalog.sources.map((s) => ({
        name: s.name,
        aliases: s.aliases,
        auth: s.auth,
        endpointCount: s.endpoints.length,
      })),
    );
    expect(topText).toContain('doge  5 endpoints  auth: none');

    const emptyFieldsHelp = renderEndpointHelp({
      ...endpointInspect.value,
      responseFields: [],
    });
    expect(emptyFieldsHelp).toContain('Response fields: none');
    expect(emptyFieldsHelp).not.toContain('Response fields: \n');
  });

  it('redacts secrets in formatCliError output (I3)', () => {
    const rendered = formatCliError('failed with secret-token-999', {
      nextStep: 'Check secret-token-999 config.',
      secrets: ['secret-token-999'],
    });
    expect(rendered).not.toContain('secret-token-999');
    expect(rendered).toContain('Error: failed with ***');
    expect(rendered).toContain('Next step: Check *** config.');
  });
});

describe('runCli discovery, errors, and exit code 3 safety (UC-1 to UC-4, UC-12, D8, D35)', () => {
  it('returns exit 0 and clean stdout for --version and 3-level help', async () => {
    const { catalog } = buildTestCatalog();

    const ver = await runCli(['--version'], catalog, { version: '1.2.3' });
    expect(ver).toEqual({ exitCode: 0, stdout: '1.2.3\n', stderr: '' });

    const top = await runCli(['--help', '--json'], catalog, { version: '1.2.3' });
    expect(top.exitCode).toBe(0);
    expect(top.stderr).toBe('');
    expect(JSON.parse(top.stdout).version).toBe('1.2.3');

    const src = await runCli(['sa'], catalog, { version: '1.2.3' });
    expect(src.exitCode).toBe(0);
    expect(src.stderr).toBe('');
    expect(src.stdout).toContain('Usage: govdata sample-agency <endpoint>');

    const ep = await runCli(['doge', 'statistics', '--help', '--json'], catalog, { version: '1.2.3' });
    expect(ep.exitCode).toBe(0);
    expect(ep.stderr).toBe('');
    expect(JSON.parse(ep.stdout).pagination).toBeNull();
  });

  it('returns exit 1 on unknown source/endpoint with empty stdout, suggestion, and Next step', async () => {
    const { catalog } = buildTestCatalog();

    const badSource = await runCli(['dog', '--help'], catalog, { version: '0.0.0' });
    expect(badSource.exitCode).toBe(1);
    expect(badSource.stdout).toBe('');
    expect(badSource.stderr).toContain('Did you mean "doge"?');
    expect(badSource.stderr).toContain("Next step: Run 'govdata --help' to list available data sources.");

    const badEndpoint = await runCli(['sa', 'recors', '--help'], catalog, { version: '0.0.0' });
    expect(badEndpoint.exitCode).toBe(1);
    expect(badEndpoint.stdout).toBe('');
    expect(badEndpoint.stderr).toContain('unknown endpoint "recors" for data source "sample-agency"');
    expect(badEndpoint.stderr).toContain('Did you mean "records"?');

    const aliasTypo = await runCli(['SEC', '--help'], catalog, { version: '0.0.0' });
    expect(aliasTypo.exitCode).toBe(1);
    expect(aliasTypo.stdout).toBe('');
    expect(aliasTypo.stderr).toContain('Did you mean "sec"?');

    const aliasClose = await runCli(['secc', '--help'], catalog, { version: '0.0.0' });
    expect(aliasClose.exitCode).toBe(1);
    expect(aliasClose.stderr).toContain('Did you mean "sec"?');
  });

  it('catches unexpected runtime exceptions and exits 3 with redacted stderr (D8, I3)', async () => {
    const throwingCatalog = {
      get sources(): never {
        throw new Error('boom with my-secret-key');
      },
      byIdentifier: new Map(),
    };
    const outcome = await runCli(['--help'], throwingCatalog, {
      version: '0.0.0',
      secrets: ['my-secret-key'],
    });
    expect(outcome.exitCode).toBe(3);
    expect(outcome.stdout).toBe('');
    expect(outcome.stderr).toContain('Error: internal error: boom with ***');
    expect(outcome.stderr).not.toContain('my-secret-key');
  });

  it('redacts configured catalog env secrets from stderr on parse, help, unknown-source, and cross-source errors (I3, D8, D35)', async () => {
    const { catalog, mock } = buildTestCatalog();
    mock.setEnv('SECURE_API_KEY', 'top-secret-xyz');
    const options = { version: '0.0.0', readEnv: mock.readEnv };

    const outcomes = await Promise.all([
      runCli(['top-secret-xyz'], catalog, options),
      runCli(['--format', 'top-secret-xyz', 'sec', 'reports'], catalog, options),
      runCli(['sec', 'top-secret-xyz', '--help'], catalog, options),
      runCli(['top-secret-xyz', 'reports'], catalog, options),
      runCli(['doge', 'grants', '--top-secret-xyz'], catalog, options),
    ]);

    for (const outcome of outcomes) {
      expect(outcome.exitCode).toBe(1);
      expect(outcome.stdout).toBe('');
      expect(outcome.stderr).not.toContain('top-secret-xyz');
      expect(outcome.stderr).toContain('***');
    }
  });
});

describe('resolveCliFlags (UC-5, UC-6, UC-7, D6, D15, D30, I1, I2)', () => {
  it('maps kebab-case and snake_case flags, bare booleans, repeated lists, and leading zeros', () => {
    const { catalog } = buildTestCatalog();
    const dogeGrants = catalog.byIdentifier.get('doge')?.endpoints.find((ep) => ep.name === 'grants');
    const sampleRecords = catalog.byIdentifier.get('sample-agency')?.endpoints.find((ep) => ep.name === 'records');
    expect(dogeGrants).toBeDefined();
    expect(sampleRecords).toBeDefined();
    if (dogeGrants === undefined || sampleRecords === undefined) return;

    const dogeParsed = resolveCliFlags(DataSourceName('doge'), dogeGrants, [
      { rawFlag: '--sort-by', name: 'sort-by', value: 'savings', hasExplicitValue: true },
      { rawFlag: '--sort_order', name: 'sort_order', value: 'desc', hasExplicitValue: true },
      { rawFlag: '--per-page', name: 'per-page', value: '1', hasExplicitValue: true },
    ]);
    expect(dogeParsed).toEqual({
      ok: true,
      value: { sort_by: 'savings', sort_order: 'desc', per_page: '1' },
    });

    const sampleParsed = resolveCliFlags(DataSourceName('sample-agency'), sampleRecords, [
      { rawFlag: '--code', name: 'code', value: '00421', hasExplicitValue: true },
      { rawFlag: '--active', name: 'active', hasExplicitValue: false },
      { rawFlag: '--tags', name: 'tags', value: 'water', hasExplicitValue: true },
      { rawFlag: '--tags', name: 'tags', value: 'grant', hasExplicitValue: true },
      { rawFlag: '--limit', name: 'limit', value: '5', hasExplicitValue: true },
    ]);
    expect(sampleParsed).toEqual({
      ok: true,
      value: { code: '00421', active: 'true', tags: ['water', 'grant'], limit: '5' },
    });

    const mixedList = resolveCliFlags(DataSourceName('sample-agency'), sampleRecords, [
      { rawFlag: '--code', name: 'code', value: '00421', hasExplicitValue: true },
      { rawFlag: '--tags', name: 'tags', value: 'water,grant', hasExplicitValue: true },
      { rawFlag: '--tags', name: 'tags', value: 'audit', hasExplicitValue: true },
    ]);
    expect(mixedList).toEqual({
      ok: true,
      value: { code: '00421', tags: ['water', 'grant', 'audit'] },
    });

    const trailingCommaList = resolveCliFlags(DataSourceName('sample-agency'), sampleRecords, [
      { rawFlag: '--code', name: 'code', value: '00421', hasExplicitValue: true },
      { rawFlag: '--tags', name: 'tags', value: 'water,', hasExplicitValue: true },
      { rawFlag: '--tags', name: 'tags', value: 'audit', hasExplicitValue: true },
    ]);
    expect(trailingCommaList).toEqual({
      ok: true,
      value: { code: '00421', tags: ['water', '', 'audit'] },
    });
  });

  it('refuses unknown parameters, prototype keys, bare non-boolean flags, and duplicate non-list flags', () => {
    const { catalog } = buildTestCatalog();
    const dogeGrants = catalog.byIdentifier.get('doge')?.endpoints.find((ep) => ep.name === 'grants');
    const sampleRecords = catalog.byIdentifier.get('sample-agency')?.endpoints.find((ep) => ep.name === 'records');
    if (dogeGrants === undefined || sampleRecords === undefined) return;

    const unknown = resolveCliFlags(DataSourceName('sample-agency'), sampleRecords, [
      { rawFlag: '--bogus', name: 'bogus', value: 'foo', hasExplicitValue: true },
    ]);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.error.message).toBe('unknown parameter "bogus".');
    }

    const proto = resolveCliFlags(DataSourceName('sample-agency'), sampleRecords, [
      { rawFlag: '--toString', name: 'toString', value: 'x', hasExplicitValue: true },
    ]);
    expect(proto.ok).toBe(false);

    const missingVal = resolveCliFlags(DataSourceName('sample-agency'), sampleRecords, [
      { rawFlag: '--code', name: 'code', hasExplicitValue: false },
    ]);
    expect(missingVal.ok).toBe(false);
    if (!missingVal.ok) {
      expect(missingVal.error.message).toBe('flag "--code" requires a value.');
    }

    const duplicateMixed = resolveCliFlags(DataSourceName('doge'), dogeGrants, [
      { rawFlag: '--sort-by', name: 'sort-by', value: 'savings', hasExplicitValue: true },
      { rawFlag: '--sort_by', name: 'sort_by', value: 'date', hasExplicitValue: true },
    ]);
    expect(duplicateMixed.ok).toBe(false);
    if (!duplicateMixed.ok) {
      expect(duplicateMixed.error.message).toBe('duplicate flag for parameter "sort_by".');
    }

    const duplicateBool = resolveCliFlags(DataSourceName('sample-agency'), sampleRecords, [
      { rawFlag: '--active', name: 'active', hasExplicitValue: false },
      { rawFlag: '--active', name: 'active', hasExplicitValue: false },
    ]);
    expect(duplicateBool.ok).toBe(false);
    if (!duplicateBool.ok) {
      expect(duplicateBool.error.message).toBe('duplicate flag for parameter "active".');
    }

    const allowEmptyEndpoint = {
      ...sampleRecords,
      params: {
        ...sampleRecords.params,
        tags: { kind: 'string[]' as const, required: false, allowEmpty: true, description: 'Optional tags' },
      },
    };
    expect(
      resolveCliFlags(DataSourceName('sample-agency'), allowEmptyEndpoint, [
        { rawFlag: '--tags', name: 'tags', value: '', hasExplicitValue: true },
      ]),
    ).toEqual({ ok: true, value: { tags: [] } });
    expect(
      resolveCliFlags(DataSourceName('sample-agency'), allowEmptyEndpoint, [
        { rawFlag: '--tags', name: 'tags', value: '', hasExplicitValue: true },
        { rawFlag: '--tags', name: 'tags', value: 'audit', hasExplicitValue: true },
      ]),
    ).toEqual({ ok: true, value: { tags: ['audit'] } });
  });
});

describe('error exit codes, nextStep hints, and empty-result detection (UC-10, UC-12, D8, D24, D32, D35, D36)', () => {
  it('maps every QueryError kind to its semantic exit code and actionable Next step hint', () => {
    const { catalog } = buildTestCatalog();
    const secureSource = catalog.byIdentifier.get('secure-agency');
    const secureReports = secureSource?.endpoints[0];
    const doge = catalog.byIdentifier.get('doge');
    const dogeGrants = doge?.endpoints[0];
    if (secureSource === undefined || secureReports === undefined || doge === undefined || dogeGrants === undefined) {
      return;
    }

    const cases: readonly { readonly error: QueryError; readonly exitCode: 1 | 2; readonly expectedHint: string }[] = [
      {
        error: { kind: 'validation', message: 'bad param' },
        exitCode: 1,
        expectedHint: "Run 'govdata doge grants --help' to see valid parameters.",
      },
      {
        error: { kind: 'authentication', message: 'missing key' },
        exitCode: 1,
        expectedHint: 'Set the SECURE_API_KEY environment variable and retry.',
      },
      {
        error: { kind: 'authentication', message: 'rejected', status: 401 },
        exitCode: 1,
        expectedHint: 'Verify that SECURE_API_KEY is valid and has access, then retry.',
      },
      {
        error: { kind: 'rate_limit', message: 'limited', retryAfterMs: 120_000 },
        exitCode: 2,
        expectedHint: 'Wait 120s and retry, or narrow your query.',
      },
      {
        error: { kind: 'upstream', message: 'drifted' },
        exitCode: 2,
        expectedHint: 'Retry later or check the upstream doge API status.',
      },
      {
        error: { kind: 'transport', reason: 'timeout', message: 'timed out' },
        exitCode: 2,
        expectedHint: 'Retry later or narrow your query to reduce upstream response time.',
      },
      {
        error: { kind: 'transport', reason: 'network', message: 'dns failed' },
        exitCode: 2,
        expectedHint: 'Check network connectivity and retry.',
      },
    ];

    for (const item of cases) {
      expect(mapErrorToExitCode(item.error)).toBe(item.exitCode);
      const src = item.error.kind === 'authentication' ? secureSource : doge;
      const ep = item.error.kind === 'authentication' ? secureReports : dogeGrants;
      expect(buildCliErrorNextStep(item.error, src, ep)).toBe(item.expectedHint);
    }

    expect(
      buildCliErrorNextStep({ kind: 'validation', message: 'x', nextStep: 'Custom recovery hint.' }, doge, dogeGrants),
    ).toBe('Custom recovery hint.');
  });

  it('detects empty Query Results and formats empty-result nextStep', () => {
    expect(
      isEmptyQueryResult({
        source: DataSourceName('report-agency'),
        endpoint: EndpointName('sparse_rows'),
        data: [],
        meta: { hasMore: false },
      }),
    ).toBe(true);
    expect(
      isEmptyQueryResult({
        source: DataSourceName('report-agency'),
        endpoint: EndpointName('sparse_rows'),
        data: [{ id: '1' }],
        meta: { hasMore: false },
      }),
    ).toBe(false);

    const statsEndpoint = dogeSource.endpoints.find((ep) => ep.name === 'statistics');
    expect(statsEndpoint).toBeDefined();
    if (statsEndpoint !== undefined) {
      expect(
        isEmptyQueryResult(
          {
            source: DataSourceName('doge'),
            endpoint: EndpointName('statistics'),
            data: { agency: [], request_date: [], org_names: [] },
            meta: { hasMore: false },
          },
          statsEndpoint.formatters,
        ),
      ).toBe(true);
      expect(
        isEmptyQueryResult(
          {
            source: DataSourceName('doge'),
            endpoint: EndpointName('statistics'),
            data: { agency: [{ agency_name: 'NASA', count: 1 }], request_date: [], org_names: [] },
            meta: { hasMore: false },
          },
          statsEndpoint.formatters,
        ),
      ).toBe(false);
    }
    expect(buildEmptyResultNextStep(DataSourceName('report-agency'), EndpointName('sparse_rows'))).toBe(
      "No records matched. Try broadening or removing filter parameters, or run 'govdata report-agency sparse_rows --help'.",
    );
  });
});

describe('runCli single-page queries, formatting, empty hints, and error exit codes (UC-5 to UC-10, UC-12)', () => {
  it('executes queries, renders all formats, handles empty hints/--quiet, and redacts secrets on errors', async () => {
    const { catalog, mock } = buildTestCatalog();
    const dogeMock = createDogeMock();
    const fetchHttp = async (req: Parameters<typeof mock.fetchHttp>[0]) =>
      new URL(req.url).hostname === 'api.doge.gov' ? dogeMock.fetchHttp(req) : mock.fetchHttp(req);

    const ports = {
      version: '0.0.0',
      fetchHttp,
      readEnv: mock.readEnv,
      now: () => new Date('2026-12-31T00:00:00.000Z'),
      sleep: async () => {},
    };

    const okJson = await runCli(
      ['sa', 'records', '--code', '00421', '--active', '--tags', 'water', '--tags', 'grant'],
      catalog,
      ports,
    );
    expect(okJson.exitCode).toBe(0);
    expect(okJson.stderr).toBe('');
    expect(JSON.parse(okJson.stdout).source).toBe('sample-agency');
    expect(JSON.parse(okJson.stdout).data[0].code).toBe('00421');

    const emptyJson = await runCli(['ra', 'sparse_rows', '--empty'], catalog, ports);
    expect(emptyJson.exitCode).toBe(0);
    expect(emptyJson.stderr).toBe('');
    expect(JSON.parse(emptyJson.stdout).meta.nextStep).toContain('No records matched.');

    const emptyMd = await runCli(['ra', 'sparse_rows', '--empty', '--format', 'markdown'], catalog, ports);
    expect(emptyMd.exitCode).toBe(0);
    expect(emptyMd.stdout).toBe('No results found.\n');
    expect(emptyMd.stderr).toContain('Next step: No records matched.');

    const emptyMdQuiet = await runCli(
      ['ra', 'sparse_rows', '--empty', '--format', 'markdown', '--quiet'],
      catalog,
      ports,
    );
    expect(emptyMdQuiet.exitCode).toBe(0);
    expect(emptyMdQuiet.stdout).toBe('No results found.\n');
    expect(emptyMdQuiet.stderr).toBe('');

    const emptyCsv = await runCli(['ra', 'sparse_rows', '--empty', '--format', 'csv'], catalog, ports);
    expect(emptyCsv.exitCode).toBe(0);
    expect(emptyCsv.stdout).toBe('');
    expect(emptyCsv.stderr).toContain('Next step: No records matched.');

    const emptyStatsJson = await runCli(['doge', 'statistics'], catalog, {
      ...ports,
      fetchHttp: async () => ({
        ok: true,
        value: {
          status: 200,
          body: JSON.stringify({
            success: true,
            result: { agency: [], request_date: [], org_names: [] },
          }),
        },
      }),
    });
    expect(emptyStatsJson.exitCode).toBe(0);
    expect(emptyStatsJson.stderr).toBe('');
    expect(JSON.parse(emptyStatsJson.stdout).meta.nextStep).toContain('No records matched.');

    const emptyStatsMd = await runCli(['doge', 'statistics', '--format', 'markdown'], catalog, {
      ...ports,
      fetchHttp: async () => ({
        ok: true,
        value: {
          status: 200,
          body: JSON.stringify({
            success: true,
            result: { agency: [], request_date: [], org_names: [] },
          }),
        },
      }),
    });
    expect(emptyStatsMd.exitCode).toBe(0);
    expect(emptyStatsMd.stdout).toBe('No results found.\n');
    expect(emptyStatsMd.stderr).toContain('Next step: No records matched.');

    const emptyStatsPorts = {
      ...ports,
      fetchHttp: async () => ({
        ok: true as const,
        value: {
          status: 200,
          body: JSON.stringify({
            success: true,
            result: { agency: [], request_date: [], org_names: [] },
          }),
        },
      }),
    };

    const emptyStatsCsv = await runCli(['doge', 'statistics', '--format', 'csv'], catalog, emptyStatsPorts);
    expect(emptyStatsCsv.exitCode).toBe(0);
    expect(emptyStatsCsv.stdout).toBe('');
    expect(emptyStatsCsv.stderr).toContain('Next step: No records matched.');

    const emptyStatsSummary = await runCli(['doge', 'statistics', '--format', 'summary'], catalog, emptyStatsPorts);
    expect(emptyStatsSummary.exitCode).toBe(0);
    expect(emptyStatsSummary.stdout).toBe('doge.statistics: 0 agencies, 0 dates, 0 organizations\n');
    expect(emptyStatsSummary.stderr).toContain('Next step: No records matched.');

    const emptyStatsQuiet = await runCli(
      ['doge', 'statistics', '--format', 'summary', '--quiet'],
      catalog,
      emptyStatsPorts,
    );
    expect(emptyStatsQuiet.exitCode).toBe(0);
    expect(emptyStatsQuiet.stdout).toBe('doge.statistics: 0 agencies, 0 dates, 0 organizations\n');
    expect(emptyStatsQuiet.stderr).toBe('');

    mock.setEnv('SECURE_API_KEY', 'super-secret-777');
    const throwingRun = await runCli(['sec', 'reports'], catalog, {
      ...ports,
      fetchHttp: async () => {
        throw new Error('socket exploded with super-secret-777');
      },
    });
    expect(throwingRun.exitCode).toBe(3);
    expect(throwingRun.stdout).toBe('');
    expect(throwingRun.stderr).not.toContain('super-secret-777');
    expect(throwingRun.stderr).toContain('Error: internal error: socket exploded with ***');
  });
});

describe('runCli opt-in --all / --max-pages pagination (UC-11, D5, D13, D16, D21, D31, I4)', () => {
  it('collects multiple pages, bounds with --max-pages without fabricating totals, and refuses non-paginated endpoints upfront', async () => {
    const { catalog, mock } = buildTestCatalog();
    const dogeMock = createDogeMock();
    let fetchCount = 0;
    const fetchHttp = async (req: Parameters<typeof mock.fetchHttp>[0]) => {
      fetchCount++;
      return new URL(req.url).hostname === 'api.doge.gov' ? dogeMock.fetchHttp(req) : mock.fetchHttp(req);
    };

    const ports = {
      version: '0.0.0',
      fetchHttp,
      readEnv: mock.readEnv,
      now: () => new Date('2026-12-31T00:00:00.000Z'),
      sleep: async () => {},
    };

    const nonPaginated = await runCli(['doge', 'statistics', '--all'], catalog, ports);
    expect(nonPaginated.exitCode).toBe(1);
    expect(nonPaginated.stdout).toBe('');
    expect(nonPaginated.stderr).toContain('Error: endpoint "doge.statistics" does not support pagination');
    expect(fetchCount).toBe(0);

    const allPages = await runCli(['pg', 'by_page', '--all'], catalog, ports);
    expect(allPages.exitCode).toBe(0);
    expect(allPages.stderr).toBe('');
    const allParsed = JSON.parse(allPages.stdout);
    expect(allParsed.data).toHaveLength(5);
    expect(allParsed.meta).toEqual({ hasMore: false, totalCount: 5, totalPages: 3 });

    const boundedOffset = await runCli(['pg', 'by_offset', '--all', '--max-pages', '2'], catalog, ports);
    expect(boundedOffset.exitCode).toBe(0);
    expect(boundedOffset.stderr).toBe('');
    const offsetParsed = JSON.parse(boundedOffset.stdout);
    expect(offsetParsed.data).toHaveLength(4);
    expect(offsetParsed.meta).toEqual({
      hasMore: true,
      next: { kind: 'offset', offset: 4 },
      truncated: true,
    });
    expect(offsetParsed.meta.totalCount).toBeUndefined();
    expect(offsetParsed.meta.totalPages).toBeUndefined();

    const emptyAllMd = await runCli(
      ['doge', 'grants', '--page', '99', '--all', '--format', 'markdown'],
      catalog,
      ports,
    );
    expect(emptyAllMd.exitCode).toBe(0);
    expect(emptyAllMd.stdout).toBe('No results found.\n');
    expect(emptyAllMd.stderr).toContain('Next step: No records matched.');

    mock.failOnCall(2, 400, 'Bad page cursor');
    const midStreamFail = await runCli(['pg', 'by_page', '--all'], catalog, ports);
    expect(midStreamFail.exitCode).toBe(2);
    expect(midStreamFail.stdout).toBe('');
    expect(midStreamFail.stderr).toContain('Error: HTTP 400 from paged-agency.by_page: Bad page cursor');
  });
});
