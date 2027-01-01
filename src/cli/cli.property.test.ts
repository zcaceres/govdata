import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { dogeSource } from '../integrations/doge/source.ts';
import { createHttpSourceMock } from '../integrations/http-source/mock.ts';
import type { QueryError, QueryResult } from '../query/nouns.ts';
import { formatResult } from '../query/queries.ts';
import { buildCatalog, inspectEndpoint, prepareQuery } from '../query/verbs.ts';
import { DataSourceName, EndpointName } from '../shared/types.ts';
import {
  buildCliErrorNextStep,
  formatCliError,
  isEmptyQueryResult,
  mapErrorToExitCode,
  renderEndpointHelpJson,
  suggestClosest,
} from './queries.ts';
import { runCli } from './runner.ts';
import { parseCliArgs, resolveCliFlags } from './verbs.ts';

describe('CLI discovery and parsing property tests (I1, D30, D33, D34)', () => {
  it('renderEndpointHelpJson matches inspectEndpoint and Endpoint schema across all registered Endpoints (I1)', async () => {
    const mock = createHttpSourceMock();
    const built = buildCatalog([...mock.sources(), dogeSource]);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const pairs = built.value.sources.flatMap((source) => source.endpoints.map((endpoint) => ({ source, endpoint })));

    await fc.assert(
      fc.property(fc.constantFrom(...pairs), ({ source, endpoint }) => {
        const inspected = inspectEndpoint(built.value, source.name, endpoint.name);
        expect(inspected.ok).toBe(true);
        if (!inspected.ok || inspected.value.kind !== 'endpoint') return;

        const rendered = JSON.parse(renderEndpointHelpJson(inspected.value));
        expect(rendered.source).toBe(source.name);
        expect(rendered.endpoint).toBe(endpoint.name);
        expect(rendered.description).toBe(endpoint.description);
        expect(rendered.pagination).toEqual(endpoint.pagination ?? null);
        expect(rendered.params).toEqual(inspected.value.params);
        expect(rendered.params.map((p: { name: string }) => p.name)).toEqual(Object.keys(endpoint.params));
        expect(rendered.responseFields).toEqual(endpoint.responseFields);
      }),
      { numRuns: 100 },
    );
  });

  it('suggestClosest always returns an existing candidate or undefined, and exact matches resolve', async () => {
    const candidateArb = fc.array(fc.stringMatching(/^[a-z][a-z0-9_-]{0,14}$/), { minLength: 0, maxLength: 10 });

    await fc.assert(
      fc.property(fc.string({ maxLength: 20 }), candidateArb, (input, candidates) => {
        const suggestion = suggestClosest(input, candidates);
        if (candidates.length === 0) {
          expect(suggestion).toBeUndefined();
          return;
        }
        if (suggestion !== undefined) {
          expect(candidates).toContain(suggestion);
        }
      }),
      { numRuns: 150 },
    );

    const nonEmptyCandidates = fc.array(fc.stringMatching(/^[a-z][a-z0-9_-]{1,14}$/), {
      minLength: 1,
      maxLength: 10,
    });
    await fc.assert(
      fc.property(nonEmptyCandidates, (candidates) => {
        const target = candidates[0];
        if (target === undefined) return;
        expect(suggestClosest(target.toUpperCase(), candidates)).toBe(target);
      }),
      { numRuns: 150 },
    );
  });

  it('parseCliArgs refuses every single-hyphen short flag token locally (D30)', async () => {
    const shortFlagArb = fc.stringMatching(/^-[a-zA-Z0-9]{1,3}$/);

    await fc.assert(
      fc.property(shortFlagArb, (flag) => {
        const parsed = parseCliArgs([flag]);
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
          expect(parsed.error.message).toContain('short flags are not supported');
        }
      }),
      { numRuns: 120 },
    );
  });

  it('parseCliArgs maps --help --json at every valid depth to a JSON help command (D34)', async () => {
    const tokenArb = fc.stringMatching(/^[a-z][a-z0-9_-]{0,12}$/);
    const emptyPos: readonly string[] = [];
    const depthArb: fc.Arbitrary<readonly string[]> = fc.oneof(
      fc.constant(emptyPos),
      tokenArb.map((s): readonly string[] => [s]),
      fc.tuple(tokenArb, tokenArb).map(([s, e]): readonly string[] => [s, e]),
    );

    await fc.assert(
      fc.property(depthArb, fc.boolean(), (positionals, jsonFirst) => {
        const flags = jsonFirst ? ['--json', '--help'] : ['--help', '--json'];
        const parsed = parseCliArgs([...positionals, ...flags]);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value.kind).toBe('help');
        if (parsed.value.kind !== 'help') return;
        expect(parsed.value.json).toBe(true);
        const expectedLevel = positionals.length === 0 ? 'top' : positionals.length === 1 ? 'source' : 'endpoint';
        expect(parsed.value.level).toBe(expectedLevel);
      }),
      { numRuns: 120 },
    );
  });

  it('parseCliArgs is total and upholds structural invariants over arbitrary argv arrays (D29, D30, D31, D33)', async () => {
    const argvArb = fc.array(
      fc.oneof(
        fc.constantFrom(
          '--help',
          '--version',
          '--json',
          '--all',
          '--quiet',
          '--format',
          '--max-pages',
          '-',
          '--',
          '-h',
        ),
        fc.string({ maxLength: 16 }),
      ),
      { maxLength: 12 },
    );

    await fc.assert(
      fc.property(argvArb, (argv) => {
        const parsed = parseCliArgs(argv);
        if (!parsed.ok) {
          expect(parsed.error.message.length).toBeGreaterThan(0);
          return;
        }
        if (parsed.value.kind === 'query') {
          expect(['json', 'markdown', 'csv', 'summary']).toContain(parsed.value.format);
          if (parsed.value.maxPages !== undefined) {
            expect(parsed.value.all).toBe(true);
            expect(Number.isSafeInteger(parsed.value.maxPages)).toBe(true);
            expect(parsed.value.maxPages).toBeGreaterThanOrEqual(1);
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it('formatCliError redacts raw and percent-encoded secrets across message, suggestion, and nextStep (I3)', async () => {
    const safePartArb = fc.stringMatching(/^[a-zA-Z0-9._-]{2,8}$/);
    const reservedCharArb = fc.constantFrom('+', '/', '=', '&', '%', ' ', '#');
    const secretArb = fc
      .tuple(safePartArb, reservedCharArb, safePartArb)
      .map(([left, special, right]) => `${left}${special}${right}`);

    await fc.assert(
      fc.property(secretArb, (secret) => {
        const encoded = encodeURIComponent(secret);
        expect(encoded).not.toBe(secret);
        const rendered = formatCliError(`upstream rejected ${secret} (${encoded})`, {
          suggestion: `alt-${secret}`,
          nextStep: `check ${encoded} in env`,
          secrets: [secret],
        });
        expect(rendered).not.toContain(secret);
        expect(rendered).not.toContain(encoded);
      }),
      { numRuns: 150 },
    );
  });

  it('resolveCliFlags rejects every unrecognized flag name locally (I2)', async () => {
    const mock = createHttpSourceMock();
    const sample = mock.sources().find((s) => s.name === 'sample-agency');
    const records = sample?.endpoints.find((ep) => ep.name === 'records');
    expect(records).toBeDefined();
    if (records === undefined) return;

    const declared = new Set<string>(Object.keys(records.params).flatMap((k) => [k, k.replaceAll('_', '-')]));
    const unknownFlagArb = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9_-]{0,14}$/).filter((name) => !declared.has(name));

    await fc.assert(
      fc.property(unknownFlagArb, fc.string({ maxLength: 12 }), (flagName, val) => {
        const resolved = resolveCliFlags(DataSourceName('sample-agency'), records, [
          { rawFlag: `--${flagName}`, name: flagName, value: val, hasExplicitValue: true },
        ]);
        expect(resolved.ok).toBe(false);
        if (!resolved.ok) {
          expect(resolved.error.message).toBe(`unknown parameter "${flagName}".`);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('resolveCliFlags preserves leading-zero digit strings verbatim (D6, D15, D30)', async () => {
    const mock = createHttpSourceMock();
    const sample = mock.sources().find((s) => s.name === 'sample-agency');
    const records = sample?.endpoints.find((ep) => ep.name === 'records');
    if (records === undefined) return;

    const leadingZeroArb = fc.stringMatching(/^0+[0-9]{1,8}$/);
    await fc.assert(
      fc.property(leadingZeroArb, (code) => {
        const resolved = resolveCliFlags(DataSourceName('sample-agency'), records, [
          { rawFlag: '--code', name: 'code', value: code, hasExplicitValue: true },
        ]);
        expect(resolved).toEqual({ ok: true, value: { code } });
      }),
      { numRuns: 150 },
    );
  });

  it('mapErrorToExitCode and buildCliErrorNextStep cover every QueryError kind deterministically (D8, D36)', async () => {
    const endpoint = dogeSource.endpoints[0];
    if (endpoint === undefined) return;

    const errorArb: fc.Arbitrary<QueryError> = fc.oneof(
      fc.string({ minLength: 1, maxLength: 30 }).map((message): QueryError => ({ kind: 'validation', message })),
      fc
        .tuple(fc.string({ minLength: 1, maxLength: 30 }), fc.option(fc.constantFrom(401, 403), { nil: undefined }))
        .map(
          ([message, status]): QueryError => ({
            kind: 'authentication',
            message,
            ...(status !== undefined ? { status } : {}),
          }),
        ),
      fc
        .tuple(
          fc.string({ minLength: 1, maxLength: 30 }),
          fc.option(fc.integer({ min: 1_000, max: 300_000 }), { nil: undefined }),
        )
        .map(
          ([message, retryAfterMs]): QueryError => ({
            kind: 'rate_limit',
            message,
            ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
          }),
        ),
      fc.string({ minLength: 1, maxLength: 30 }).map((message): QueryError => ({ kind: 'upstream', message })),
      fc
        .tuple(fc.constantFrom<'timeout' | 'network'>('timeout', 'network'), fc.string({ minLength: 1, maxLength: 30 }))
        .map(([reason, message]): QueryError => ({ kind: 'transport', reason, message })),
    );

    await fc.assert(
      fc.property(errorArb, (error) => {
        const exitCode = mapErrorToExitCode(error);
        const expected = error.kind === 'validation' || error.kind === 'authentication' ? 1 : 2;
        expect(exitCode).toBe(expected);
        const hint = buildCliErrorNextStep(error, dogeSource, endpoint);
        expect(hint.trim().length).toBeGreaterThan(0);
      }),
      { numRuns: 150 },
    );
  });

  it('isEmptyQueryResult agrees with Markdown and CSV empty formatters across tabular and doge statistics payloads (D19, D28, D32)', async () => {
    const statsEndpoint = dogeSource.endpoints.find((ep) => ep.name === 'statistics');
    if (statsEndpoint === undefined) return;

    const statsDataArb = fc.record({
      agency: fc.array(
        fc.record({ agency_name: fc.string({ maxLength: 8 }), count: fc.integer({ min: 0, max: 50 }) }),
        {
          maxLength: 2,
        },
      ),
      request_date: fc.array(fc.record({ date: fc.string({ maxLength: 8 }), count: fc.integer({ min: 0, max: 50 }) }), {
        maxLength: 2,
      }),
      org_names: fc.array(
        fc.record({ org_name: fc.string({ maxLength: 8 }), count: fc.integer({ min: 0, max: 50 }) }),
        {
          maxLength: 2,
        },
      ),
    });

    await fc.assert(
      fc.property(statsDataArb, (data) => {
        const result: QueryResult<unknown> = {
          source: DataSourceName('doge'),
          endpoint: EndpointName('statistics'),
          data,
          meta: { hasMore: false },
        };
        const mdEmpty = formatResult(result, 'markdown', statsEndpoint.formatters) === 'No results found.';
        const csvEmpty = formatResult(result, 'csv', statsEndpoint.formatters) === '';
        const detected = isEmptyQueryResult(result, statsEndpoint.formatters);
        expect(detected).toBe(mdEmpty);
        expect(detected).toBe(csvEmpty);
      }),
      { numRuns: 120 },
    );

    const defaultPayloadArb = fc.oneof(
      fc.array(
        fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), fc.string({ maxLength: 8 }), { minKeys: 1, maxKeys: 3 }),
        {
          maxLength: 3,
        },
      ),
      fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), fc.string({ maxLength: 8 }), { maxKeys: 3 }),
      fc.constant(null),
      fc.constant(undefined),
    );

    await fc.assert(
      fc.property(defaultPayloadArb, (data) => {
        const result: QueryResult<unknown> = {
          source: DataSourceName('report-agency'),
          endpoint: EndpointName('sparse_rows'),
          data,
          meta: { hasMore: false },
        };
        const mdEmpty = formatResult(result, 'markdown') === 'No results found.';
        const csvEmpty = formatResult(result, 'csv') === '';
        const detected = isEmptyQueryResult(result);
        expect(detected).toBe(mdEmpty);
        expect(detected).toBe(csvEmpty);
      }),
      { numRuns: 120 },
    );
  });

  it('resolveCliFlags -> prepareQuery splits mixed repeated and comma-separated list flags consistently and rejects empty tokens (D15, D30)', async () => {
    const mock = createHttpSourceMock();
    const built = buildCatalog(mock.sources());
    if (!built.ok) return;
    const sample = built.value.byIdentifier.get('sample-agency');
    const records = sample?.endpoints.find((ep) => ep.name === 'records');
    if (records === undefined) return;

    const tokenArb = fc.stringMatching(/^[a-z0-9]{1,8}$/);
    const groupArb = fc.array(tokenArb, { minLength: 1, maxLength: 3 }).map((parts) => parts.join(','));
    const groupsArb = fc.array(groupArb, { minLength: 1, maxLength: 4 });

    await fc.assert(
      fc.property(groupsArb, (groups) => {
        const rawFlags = [
          { rawFlag: '--code', name: 'code', value: '00421', hasExplicitValue: true },
          ...groups.map((g) => ({ rawFlag: '--tags', name: 'tags', value: g, hasExplicitValue: true })),
        ];
        const resolved = resolveCliFlags(DataSourceName('sample-agency'), records, rawFlags);
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) return;

        const prepared = prepareQuery(built.value, {
          source: 'sample-agency',
          endpoint: 'records',
          params: resolved.value,
        });
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) return;
        expect(prepared.value.params.tags).toEqual(groups.flatMap((g) => g.split(',')));
      }),
      { numRuns: 150 },
    );

    const badGroupArb = fc.oneof(
      tokenArb.map((t) => `${t},`),
      tokenArb.map((t) => `,${t}`),
      fc.constant(''),
    );
    await fc.assert(
      fc.property(badGroupArb, tokenArb, (badGroup, goodToken) => {
        const rawFlags = [
          { rawFlag: '--code', name: 'code', value: '00421', hasExplicitValue: true },
          { rawFlag: '--tags', name: 'tags', value: badGroup, hasExplicitValue: true },
          { rawFlag: '--tags', name: 'tags', value: goodToken, hasExplicitValue: true },
        ];
        const resolved = resolveCliFlags(DataSourceName('sample-agency'), records, rawFlags);
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) return;

        const prepared = prepareQuery(built.value, {
          source: 'sample-agency',
          endpoint: 'records',
          params: resolved.value,
        });
        expect(prepared.ok).toBe(false);
        if (!prepared.ok) {
          expect(prepared.error.kind).toBe('validation');
        }
      }),
      { numRuns: 100 },
    );
  });

  it('parseCliArgs refuses space-separated pre-positional parameter flags and duplicate value-taking global flags (D30, D33)', async () => {
    const globalNames = new Set(['help', 'version', 'json', 'format', 'all', 'max-pages', 'quiet']);
    const paramFlagArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,12}$/).filter((name) => !globalNames.has(name));
    const valueArb = fc.stringMatching(/^[a-z0-9]{1,10}$/);

    await fc.assert(
      fc.property(paramFlagArb, valueArb, fc.boolean(), (flagName, val, afterSource) => {
        const argv = afterSource ? ['sa', `--${flagName}`, val, 'records'] : [`--${flagName}`, val, 'sa', 'records'];
        const parsed = parseCliArgs(argv);
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
          expect(parsed.error.message).toBe(`parameter flag "--${flagName}" must appear after <source> <endpoint>.`);
        }
      }),
      { numRuns: 120 },
    );

    const fmtArb = fc.constantFrom('json', 'markdown', 'csv', 'summary');
    await fc.assert(
      fc.property(fmtArb, fmtArb, (first, second) => {
        const parsed = parseCliArgs(['doge', 'grants', '--format', first, '--format', second]);
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
          expect(parsed.error.message).toBe('duplicate flag "--format".');
        }
      }),
      { numRuns: 40 },
    );

    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 100 }), fc.integer({ min: 1, max: 100 }), (first, second) => {
        const parsed = parseCliArgs([
          'doge',
          'grants',
          '--all',
          '--max-pages',
          String(first),
          '--max-pages',
          String(second),
        ]);
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
          expect(parsed.error.message).toBe('duplicate flag "--max-pages".');
        }
      }),
      { numRuns: 60 },
    );
  });

  it('runCli --all --max-pages never fabricates totals on offset Endpoints and reports accurate truncation (UC-11, I4)', async () => {
    const mock = createHttpSourceMock();
    const built = buildCatalog(mock.sources());
    if (!built.ok) return;

    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (maxPages) => {
        const outcome = await runCli(['pg', 'by_offset', '--all', '--max-pages', String(maxPages)], built.value, {
          version: '0.0.0',
          fetchHttp: mock.fetchHttp,
          readEnv: mock.readEnv,
          now: () => new Date('2026-12-31T00:00:00.000Z'),
          sleep: async () => {},
        });
        expect(outcome.exitCode).toBe(0);
        expect(outcome.stderr).toBe('');
        const body = JSON.parse(outcome.stdout);
        expect(body.meta.totalCount).toBeUndefined();
        expect(body.meta.totalPages).toBeUndefined();
        if (maxPages < 3) {
          expect(body.data).toHaveLength(maxPages * 2);
          expect(body.meta.hasMore).toBe(true);
          expect(body.meta.truncated).toBe(true);
          expect(body.meta.next).toEqual({ kind: 'offset', offset: maxPages * 2 });
        } else {
          expect(body.data).toHaveLength(5);
          expect(body.meta.hasMore).toBe(false);
          expect(body.meta.truncated).toBeUndefined();
          expect(body.meta.next).toBeUndefined();
        }
      }),
      { numRuns: 30 },
    );
  });
});
