import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DataSourceName, EndpointName, ok } from '../shared/types.ts';
import { collectPages, mapTransportFailure, paginatePages } from './executor.ts';
import { type DataSource, defineEndpoint, type ParamSpec, type RawParamValue } from './nouns.ts';
import { buildCatalog, completeQuery, inspectEndpoint, planRetry, prepareQuery } from './verbs.ts';

const PROTOTYPE_KEYS = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'] as const;

const safeIdentifier = fc
  .stringMatching(/^[a-z][a-z0-9_-]{0,12}$/)
  .filter((name) => !PROTOTYPE_KEYS.some((key) => key === name));

const anyParamKey = fc.oneof(safeIdentifier, fc.constantFrom(...PROTOTYPE_KEYS));

const withOwnProperty = (
  base: Readonly<Record<string, RawParamValue>>,
  key: string,
  value: RawParamValue,
): Readonly<Record<string, RawParamValue>> => {
  const result: Record<string, RawParamValue> = { ...base };
  Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
  return result;
};

const buildSingleEndpointCatalog = (params: Readonly<Record<string, ParamSpec>>) => {
  const source: DataSource = {
    name: DataSourceName('prop-source'),
    aliases: ['ps'],
    auth: { kind: 'none' },
    endpoints: [
      defineEndpoint({
        name: EndpointName('lookup'),
        description: 'Property test endpoint',
        params,
        responseFields: ['id'],
        buildRequest: () => ({ method: 'GET', url: 'https://prop.gov/lookup' }),
        responseSchema: z.object({ ok: z.boolean(), count: z.number().int() }),
        extractResult: (parsed) => ({ data: parsed, meta: { hasMore: false } }),
      }),
    ],
  };
  const built = buildCatalog([source]);
  if (!built.ok) throw new Error(built.error.message);
  return built.value;
};

describe('query-core invariants (property tests)', () => {
  it('I1: inspectEndpoint metadata matches the exact parameter names, required flags, and enum values enforced by prepareQuery', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(safeIdentifier, { minLength: 1, maxLength: 5 }),
        fc.uniqueArray(safeIdentifier, { minLength: 1, maxLength: 4 }),
        (paramNames, enumValues) => {
          const [firstEnum, ...restEnum] = enumValues;
          if (firstEnum === undefined) return;
          const enumTuple: readonly [string, ...string[]] = [firstEnum, ...restEnum];

          const schema: Record<string, ParamSpec> = {};
          paramNames.forEach((name, idx) => {
            schema[name] =
              idx === 0
                ? { kind: 'enum', required: true, values: enumTuple, description: `Enum ${name}` }
                : { kind: 'string', required: idx % 2 === 0, description: `Param ${name}` };
          });

          const catalog = buildSingleEndpointCatalog(schema);
          const inspected = inspectEndpoint(catalog, 'prop-source', 'lookup');
          expect(inspected.ok).toBe(true);
          if (!inspected.ok || inspected.value.kind !== 'endpoint') return;

          expect(inspected.value.params.map((p) => p.name)).toEqual(paramNames);

          const validParams: Record<string, string> = {};
          for (const descriptor of inspected.value.params) {
            if (descriptor.required) {
              validParams[descriptor.name] = descriptor.values?.[0] ?? 'val';
            }
          }
          expect(prepareQuery(catalog, { source: 'ps', endpoint: 'lookup', params: validParams }).ok).toBe(true);

          const firstParam = inspected.value.params[0];
          if (firstParam !== undefined) {
            const { [firstParam.name]: _omitted, ...missingFirst } = validParams;
            expect(prepareQuery(catalog, { source: 'ps', endpoint: 'lookup', params: missingFirst }).ok).toBe(false);

            const invalidEnum = `${enumTuple.join('_')}_disallowed`;
            const withBadEnum = { ...validParams, [firstParam.name]: invalidEnum };
            expect(prepareQuery(catalog, { source: 'ps', endpoint: 'lookup', params: withBadEnum }).ok).toBe(false);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('I2: any unknown parameter key (including prototype keys) is always rejected by prepareQuery', async () => {
    const catalog = buildSingleEndpointCatalog({
      code: { kind: 'string', required: true, description: 'Code' },
    });

    await fc.assert(
      fc.property(
        anyParamKey.filter((key) => key !== 'code'),
        fc.string({ minLength: 1, maxLength: 20 }),
        (unknownKey, value) => {
          const params = withOwnProperty({ code: '00123' }, unknownKey, value);
          const result = prepareQuery(catalog, {
            source: 'prop-source',
            endpoint: 'lookup',
            params,
          });
          expect(result).toEqual({
            ok: false,
            error: { kind: 'validation', message: `unknown parameter "${unknownKey}"` },
          });
        },
      ),
      { numRuns: 150 },
    );
  });

  it('D15: leading-zero strings are preserved verbatim and empty strings are rejected unless allowed', async () => {
    const catalog = buildSingleEndpointCatalog({
      code: { kind: 'string', required: true, description: 'Code' },
      optionalNote: { kind: 'string', required: false, allowEmpty: true, description: 'Note' },
    });

    await fc.assert(
      fc.property(fc.stringMatching(/^0[0-9]{1,12}$/), (leadingZeroCode) => {
        const result = prepareQuery(catalog, {
          source: 'prop-source',
          endpoint: 'lookup',
          params: { code: leadingZeroCode, optionalNote: '' },
        });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.params.code).toBe(leadingZeroCode);
        expect(result.value.params.optionalNote).toBe('');
      }),
      { numRuns: 150 },
    );

    expect(
      prepareQuery(catalog, {
        source: 'prop-source',
        endpoint: 'lookup',
        params: { code: '' },
      }),
    ).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "code" cannot be empty' },
    });
  });

  it('D15: strict numeric, boolean, and list raw-string parsers accept valid domains and reject malformed edge inputs', async () => {
    const catalog = buildSingleEndpointCatalog({
      limit: { kind: 'number', required: false, integer: true, min: 1, max: 100, description: 'Limit' },
      active: { kind: 'boolean', required: false, description: 'Active' },
      tags: { kind: 'string[]', required: false, description: 'Tags' },
    });

    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 100 }), (n) => {
        const res = prepareQuery(catalog, { source: 'ps', endpoint: 'lookup', params: { limit: String(n) } });
        expect(res.ok).toBe(true);
        if (res.ok) expect(res.value.params.limit).toBe(n);
      }),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: -500, max: 0 }).map(String),
          fc.integer({ min: 101, max: 500 }).map(String),
          fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9]{0,8}$/),
          fc.constantFrom('', '   ', '1.5', '1e2', 'NaN', 'Infinity'),
        ),
        (badLimit) => {
          const res = prepareQuery(catalog, { source: 'ps', endpoint: 'lookup', params: { limit: badLimit } });
          expect(res.ok).toBe(false);
          if (!res.ok) expect(res.error.kind).toBe('validation');
        },
      ),
      { numRuns: 120 },
    );

    await fc.assert(
      fc.property(
        fc.string().filter((s) => s !== 'true' && s !== 'false'),
        (badBool) => {
          const res = prepareQuery(catalog, { source: 'ps', endpoint: 'lookup', params: { active: badBool } });
          expect(res.ok).toBe(false);
          if (!res.ok) expect(res.error.kind).toBe('validation');
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(fc.array(fc.stringMatching(/^[a-z0-9-]{1,10}$/), { minLength: 1, maxLength: 5 }), (validTags) => {
        const csvRes = prepareQuery(catalog, {
          source: 'ps',
          endpoint: 'lookup',
          params: { tags: validTags.join(',') },
        });
        expect(csvRes.ok).toBe(true);
        if (csvRes.ok) expect(csvRes.value.params.tags).toEqual(validTags);

        const badTrailing = prepareQuery(catalog, {
          source: 'ps',
          endpoint: 'lookup',
          params: { tags: `${validTags.join(',')},` },
        });
        expect(badTrailing.ok).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('D18: completeQuery classifies arbitrary non-2xx statuses, malformed JSON, and schema-drifted payloads as upstream errors', async () => {
    const catalog = buildSingleEndpointCatalog({});
    const prepared = prepareQuery(catalog, { source: 'ps', endpoint: 'lookup', params: {} });
    if (!prepared.ok) throw new Error(prepared.error.message);

    await fc.assert(
      fc.property(
        fc.oneof(fc.integer({ min: 400, max: 599 }), fc.integer({ min: 100, max: 199 })),
        fc.string({ maxLength: 40 }),
        (status, body) => {
          const res = completeQuery(prepared.value, { status, body });
          expect(res.ok).toBe(false);
          if (!res.ok) expect(res.error.kind).toBe('upstream');
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 40 }).filter((s) => {
          try {
            JSON.parse(s);
            return false;
          } catch {
            return true;
          }
        }),
        (badJson) => {
          const res = completeQuery(prepared.value, { status: 200, body: badJson });
          expect(res.ok).toBe(false);
          if (!res.ok) expect(res.error.kind).toBe('upstream');
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(fc.record({ ok: fc.string(), count: fc.string() }), (driftedPayload) => {
        const res = completeQuery(prepared.value, { status: 200, body: JSON.stringify(driftedPayload) });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.kind).toBe('upstream');
          expect(res.error.message).toContain('response schema mismatch from prop-source.lookup: ');
        }
      }),
      { numRuns: 100 },
    );
  });

  it('D20: buildCatalog rejects any colliding canonical name or alias across sources', async () => {
    await fc.assert(
      fc.property(safeIdentifier, safeIdentifier, (firstName, secondName) => {
        fc.pre(firstName !== secondName);
        const makeMinSource = (name: string, aliases: readonly string[]): DataSource => ({
          name: DataSourceName(name),
          aliases,
          auth: { kind: 'none' },
          endpoints: [],
        });

        expect(buildCatalog([makeMinSource(firstName, []), makeMinSource(firstName, [])]).ok).toBe(false);
        expect(buildCatalog([makeMinSource(firstName, []), makeMinSource(secondName, [firstName])]).ok).toBe(false);
        expect(buildCatalog([makeMinSource(firstName, []), makeMinSource(secondName, [])]).ok).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('I3: secrets (raw and URL-encoded) never appear unredacted in authentication, upstream, rate-limit, or transport errors', async () => {
    const secureSource: DataSource = {
      name: DataSourceName('secret-prop-source'),
      aliases: [],
      auth: { kind: 'required', envVar: 'PROP_SECRET' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('fetch'),
          description: 'Fetch',
          params: {},
          responseFields: ['ok'],
          buildRequest: () => ({ method: 'GET', url: 'https://prop.gov/fetch' }),
          responseSchema: z.object({ ok: z.boolean() }),
          extractResult: (parsed) => ({ data: parsed, meta: { hasMore: false } }),
        }),
      ],
    };
    const built = buildCatalog([secureSource]);
    if (!built.ok) throw new Error(built.error.message);
    const now = new Date('2026-01-05T09:00:00.000Z');

    await fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Za-z0-9_+=/&%' -]{6,24}$/).filter((s) => s.trim().length >= 6 && !s.includes('*')),
        fc.constantFrom('', ' ', '\t', '\n'),
        fc.constantFrom('', ' ', '\t', '\n'),
        (coreSecretRaw, leadWs, trailWs) => {
          const coreSecret = coreSecretRaw.trim();
          const rawSecret = `${leadWs}${coreSecret}${trailWs}`;
          const prepared = prepareQuery(
            built.value,
            { source: 'secret-prop-source', endpoint: 'fetch', params: {} },
            () => rawSecret,
          );
          expect(prepared.ok).toBe(true);
          if (!prepared.ok) return;

          const encodedCore = encodeURIComponent(coreSecret);
          const uriEncodedCore = encodeURI(coreSecret);
          const urlQueryHref = new URL(`https://agency.gov/filings?api_key=${coreSecret}`).href.slice(
            'https://agency.gov/filings?api_key='.length,
          );
          const lowerEncodedCore = encodedCore.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
          const formEncodedCore = new URLSearchParams({ k: coreSecret }).toString().slice(2);
          const doubleEncodedCore = encodeURIComponent(encodedCore);
          const tripleEncodedCore = encodeURIComponent(encodeURIComponent(lowerEncodedCore));
          const encodedRaw = encodeURIComponent(rawSecret);
          const leakedBody = [
            `token=${coreSecret}`,
            `raw=${rawSecret}`,
            `uri=${uriEncodedCore}`,
            `urlHref=${urlQueryHref}`,
            `encoded=${encodedCore}`,
            `lower=${lowerEncodedCore}`,
            `form=${formEncodedCore}`,
            `double=${doubleEncodedCore}`,
            `triple=${tripleEncodedCore}`,
            `rawEncoded=${encodedRaw}`,
          ].join(' ');

          const assertRedacted = (message: string): void => {
            expect(message).not.toContain(coreSecret);
            expect(message).not.toContain(uriEncodedCore);
            expect(message).not.toContain(urlQueryHref);
            expect(message).not.toContain(encodedCore);
            expect(message).not.toContain(lowerEncodedCore);
            expect(message).not.toContain(formEncodedCore);
            expect(message).not.toContain(doubleEncodedCore);
            expect(message).not.toContain(tripleEncodedCore);
            expect(message).not.toContain(rawSecret);
            expect(message).not.toContain(encodedRaw);
          };

          for (const status of [401, 403] as const) {
            const authDecision = planRetry(prepared.value, { status, body: leakedBody }, 0, now);
            expect(authDecision.action).toBe('fail');
            if (authDecision.action === 'fail') {
              assertRedacted(authDecision.error.message);
            }
          }

          const dailyDecision = planRetry(
            prepared.value,
            { status: 429, body: `Daily quota exceeded for ${leakedBody}` },
            0,
            now,
          );
          expect(dailyDecision.action).toBe('fail');
          if (dailyDecision.action === 'fail') {
            assertRedacted(dailyDecision.error.message);
          }

          const exhausted429 = planRetry(prepared.value, { status: 429, body: leakedBody }, 3, now);
          expect(exhausted429.action).toBe('fail');
          if (exhausted429.action === 'fail') {
            assertRedacted(exhausted429.error.message);
          }

          const exhausted503 = planRetry(prepared.value, { status: 503, body: leakedBody }, 3, now);
          expect(exhausted503.action).toBe('fail');
          if (exhausted503.action === 'fail') {
            assertRedacted(exhausted503.error.message);
          }

          const upstreamRes = completeQuery(prepared.value, { status: 400, body: leakedBody });
          expect(upstreamRes.ok).toBe(false);
          if (!upstreamRes.ok) {
            assertRedacted(upstreamRes.error.message);
          }

          const transportErr = mapTransportFailure(prepared.value, { reason: 'network', message: leakedBody });
          assertRedacted(transportErr.message);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('D17: planRetry never retries past MAX_RETRIES and enforces the 60-second Retry-After ceiling', async () => {
    const catalog = buildSingleEndpointCatalog({});
    const prepared = prepareQuery(catalog, { source: 'ps', endpoint: 'lookup', params: {} });
    if (!prepared.ok) throw new Error(prepared.error.message);
    const now = new Date('2026-01-05T09:00:00.000Z');
    const retryableStatus = fc.constantFrom(429, 500, 502, 503, 504);

    await fc.assert(
      fc.property(fc.integer({ min: 3, max: 20 }), retryableStatus, (attempt, status) => {
        const decision = planRetry(prepared.value, { status, body: 'fail' }, attempt, now);
        expect(decision.action).toBe('fail');
      }),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        fc.integer({ min: 61, max: 100_000 }),
        fc.integer({ min: 0, max: 2 }),
        retryableStatus,
        (seconds, attempt, status) => {
          const decision = planRetry(
            prepared.value,
            { status, body: 'slow down', headers: { 'Retry-After': String(seconds) } },
            attempt,
            now,
          );
          expect(decision.action).toBe('fail');
          if (decision.action === 'fail' && decision.error.kind === 'rate_limit') {
            expect(decision.error.retryAfterMs).toBe(seconds * 1000);
          }
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 0, max: 2 }),
        retryableStatus,
        (seconds, attempt, status) => {
          const decision = planRetry(
            prepared.value,
            { status, body: 'slow down', headers: { 'Retry-After': String(seconds) } },
            attempt,
            now,
          );
          expect(decision).toEqual({ action: 'retry', delayMs: seconds * 1000 });
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: -1000, max: -1 }).map(String),
          fc
            .double({ min: 0.1, max: 50, noNaN: true })
            .filter((n) => !Number.isInteger(n))
            .map((n) => n.toFixed(2)),
          fc.constantFrom('not-a-date', 'NaN', 'Infinity', '9'.repeat(306)),
        ),
        fc.integer({ min: 0, max: 2 }),
        retryableStatus,
        (invalidRetryAfter, attempt, status) => {
          const decision = planRetry(
            prepared.value,
            { status, body: 'slow down', headers: { 'Retry-After': invalidRetryAfter } },
            attempt,
            now,
          );
          expect(decision).toEqual({ action: 'retry', delayMs: 1000 * 2 ** attempt });
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 0, max: 2 }),
        retryableStatus,
        (offsetSeconds, attempt, status) => {
          const httpDate = new Date(now.getTime() + offsetSeconds * 1000).toUTCString();
          const decision = planRetry(
            prepared.value,
            { status, body: 'slow down', headers: { 'Retry-After': httpDate } },
            attempt,
            now,
          );
          expect(decision).toEqual({ action: 'retry', delayMs: offsetSeconds * 1000 });
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(fc.integer({ min: 61, max: 86_400 }), retryableStatus, (offsetSeconds, status) => {
        const httpDate = new Date(now.getTime() + offsetSeconds * 1000).toUTCString();
        const decision = planRetry(
          prepared.value,
          { status, body: 'slow down', headers: { 'Retry-After': httpDate } },
          0,
          now,
        );
        expect(decision.action).toBe('fail');
        if (decision.action === 'fail' && decision.error.kind === 'rate_limit') {
          expect(decision.error.retryAfterMs).toBe(offsetSeconds * 1000);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('I4, D5, D16: bounded pagination never fabricates totals, preserves exact item order, and resumes cleanly without loss or duplication', async () => {
    const offsetSource: DataSource = {
      name: DataSourceName('offset-prop'),
      aliases: [],
      auth: { kind: 'none' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('items'),
          description: 'Offset-paginated items',
          params: {
            offset: { kind: 'number', required: false, integer: true, min: 0, description: 'Offset' },
            limit: { kind: 'number', required: false, integer: true, min: 1, description: 'Limit' },
          },
          responseFields: ['id'],
          pagination: { kind: 'offset', offsetParam: 'offset' },
          buildRequest: (params) => ({
            method: 'GET',
            url: `https://offset.gov/items?offset=${String(params.offset ?? 0)}&limit=${String(params.limit ?? 2)}`,
          }),
          responseSchema: z.object({
            items: z.array(z.object({ id: z.number().int() })),
            offset: z.number().int(),
            limit: z.number().int(),
          }),
          extractResult: (parsed) => ({
            data: parsed.items,
            meta: {
              hasMore: parsed.items.length === parsed.limit,
              ...(parsed.items.length === parsed.limit
                ? { next: { kind: 'offset' as const, offset: parsed.offset + parsed.items.length } }
                : {}),
            },
          }),
        }),
      ],
    };
    const built = buildCatalog([offsetSource]);
    if (!built.ok) throw new Error(built.error.message);

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 1, max: 8 }),
        async (totalItems, pageSize, maxPages) => {
          const allItems = Array.from({ length: totalItems }, (_, i) => ({ id: i }));
          const fetchHttp = async (req: { readonly url: string }) => {
            const url = new URL(req.url);
            const offset = Number(url.searchParams.get('offset') ?? '0');
            const limit = Number(url.searchParams.get('limit') ?? String(pageSize));
            return ok({
              status: 200,
              body: JSON.stringify({ items: allItems.slice(offset, offset + limit), offset, limit }),
            });
          };

          const first = await collectPages(
            built.value,
            { source: 'offset-prop', endpoint: 'items', params: { limit: String(pageSize), offset: '0' } },
            { fetchHttp },
            { maxPages },
          );
          expect(first.ok).toBe(true);
          if (!first.ok) return;

          // I4: offset upstream never reports totals -> never fabricated
          expect(first.value.meta.totalCount).toBeUndefined();
          expect(first.value.meta.totalPages).toBeUndefined();

          const expectedFirstCount = Math.min(totalItems, pageSize * maxPages);
          expect(first.value.data).toEqual(allItems.slice(0, expectedFirstCount));

          // Note: when totalItems === pageSize * maxPages and totalItems > 0, offset API sees full last page so
          // hasMore is still true at the cap (server didn't know if another item existed without an extra call).
          if (totalItems > pageSize * maxPages) {
            expect(first.value.meta.truncated).toBe(true);
            expect(first.value.meta.hasMore).toBe(true);
            expect(first.value.meta.next).toEqual({ kind: 'offset', offset: expectedFirstCount });

            const resumed = await collectPages(
              built.value,
              {
                source: 'offset-prop',
                endpoint: 'items',
                params: { limit: String(pageSize), offset: String(expectedFirstCount) },
              },
              { fetchHttp },
              { maxPages: 100 },
            );
            expect(resumed.ok).toBe(true);
            if (resumed.ok) {
              expect([...first.value.data, ...resumed.value.data]).toEqual(allItems);
              expect(resumed.value.meta.hasMore).toBe(false);
            }
          } else if (totalItems < pageSize * maxPages) {
            expect(first.value.meta.truncated).toBeUndefined();
            expect(first.value.meta.hasMore).toBe(false);
          }

          // Lazy paginatePages never yields an empty page
          for await (const page of paginatePages(
            built.value,
            { source: 'offset-prop', endpoint: 'items', params: { limit: String(pageSize), offset: '0' } },
            { fetchHttp },
            { maxPages },
          )) {
            expect(page.ok).toBe(true);
            if (page.ok) {
              expect(page.value.data.length).toBeGreaterThan(0);
              expect(page.value.meta.totalCount).toBeUndefined();
              expect(page.value.meta.totalPages).toBeUndefined();
            }
          }
        },
      ),
      { numRuns: 100 },
    );

    // Exact-cap conservation & truncation iff law across page-based (with totals) and hasNext-based (no totals)
    const exactSource: DataSource = {
      name: DataSourceName('exact-prop'),
      aliases: [],
      auth: { kind: 'none' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('by_page'),
          description: 'Page-based with totals',
          params: {
            page: { kind: 'number', required: false, integer: true, min: 1, description: 'Page' },
            per_page: { kind: 'number', required: false, integer: true, min: 1, description: 'Per page' },
          },
          responseFields: ['id'],
          pagination: { kind: 'page', pageParam: 'page' },
          buildRequest: (params) => ({
            method: 'GET',
            url: `https://exact.gov/by_page?page=${String(params.page ?? 1)}&per_page=${String(params.per_page ?? 2)}`,
          }),
          responseSchema: z.object({
            items: z.array(z.object({ id: z.number().int() })),
            page: z.number().int(),
            total_pages: z.number().int(),
            total_count: z.number().int(),
          }),
          extractResult: (parsed) => ({
            data: parsed.items,
            meta: {
              hasMore: parsed.page < parsed.total_pages,
              ...(parsed.page < parsed.total_pages ? { next: { kind: 'page' as const, page: parsed.page + 1 } } : {}),
              totalCount: parsed.total_count,
              totalPages: parsed.total_pages,
            },
          }),
        }),
        defineEndpoint({
          name: EndpointName('by_has_next'),
          description: 'hasNext without totals',
          params: {
            page: { kind: 'number', required: false, integer: true, min: 1, description: 'Page' },
            per_page: { kind: 'number', required: false, integer: true, min: 1, description: 'Per page' },
          },
          responseFields: ['id'],
          pagination: { kind: 'page', pageParam: 'page' },
          buildRequest: (params) => ({
            method: 'GET',
            url: `https://exact.gov/by_has_next?page=${String(params.page ?? 1)}&per_page=${String(params.per_page ?? 2)}`,
          }),
          responseSchema: z.object({
            items: z.array(z.object({ id: z.number().int() })),
            page: z.number().int(),
            has_next: z.boolean(),
          }),
          extractResult: (parsed) => ({
            data: parsed.items,
            meta: {
              hasMore: parsed.has_next,
              ...(parsed.has_next ? { next: { kind: 'page' as const, page: parsed.page + 1 } } : {}),
            },
          }),
        }),
      ],
    };
    const exactCatalog = buildCatalog([exactSource]);
    if (!exactCatalog.ok) throw new Error(exactCatalog.error.message);

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('by_page', 'by_has_next'),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 1, max: 8 }),
        async (endpoint, totalItems, pageSize, maxPages) => {
          const allItems = Array.from({ length: totalItems }, (_, i) => ({ id: i }));
          const totalPages = Math.ceil(totalItems / pageSize);
          const fetchHttp = async (req: { readonly url: string }) => {
            const url = new URL(req.url);
            const page = Number(url.searchParams.get('page') ?? '1');
            const perPage = Number(url.searchParams.get('per_page') ?? String(pageSize));
            const start = (page - 1) * perPage;
            const items = allItems.slice(start, start + perPage);
            if (url.pathname === '/by_page') {
              return ok({
                status: 200,
                body: JSON.stringify({ items, page, total_pages: totalPages, total_count: totalItems }),
              });
            }
            return ok({
              status: 200,
              body: JSON.stringify({ items, page, has_next: start + items.length < totalItems }),
            });
          };

          const collected = await collectPages(
            exactCatalog.value,
            { source: 'exact-prop', endpoint, params: { per_page: String(pageSize) } },
            { fetchHttp },
            { maxPages },
          );
          expect(collected.ok).toBe(true);
          if (!collected.ok) return;

          const expectedCount = Math.min(totalItems, pageSize * maxPages);
          expect(collected.value.data).toEqual(allItems.slice(0, expectedCount));
          expect(collected.value.meta.truncated === true).toBe(totalItems > pageSize * maxPages);
          expect(collected.value.meta.hasMore).toBe(totalItems > pageSize * maxPages);

          if (endpoint === 'by_has_next') {
            expect(collected.value.meta.totalCount).toBeUndefined();
            expect(collected.value.meta.totalPages).toBeUndefined();
          } else {
            expect(collected.value.meta.totalCount).toBe(totalItems);
            expect(collected.value.meta.totalPages).toBe(totalPages);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('D22, I3: completeQuery never emits a non-HTTP(S), malformed, control-char, credential-bearing, or secret-bearing verifyUrl', async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Za-z0-9_+=/& -]{6,20}$/).filter((s) => s.trim().length >= 6 && !s.includes('*')),
        fc.constantFrom('', ' ', '\n'),
        fc.oneof(
          fc.constant('https://agency.gov/query?page=1'),
          fc.constant('http://agency.gov/record/42'),
          fc.constant('javascript:alert(1)'),
          fc.constant('file:///etc/passwd'),
          fc.constant('not a valid url'),
          fc.constant('   '),
          fc.constant('https://user:pass@agency.gov/query'),
          fc.constant('https://apikey@agency.gov/query'),
          fc.constant('https://agency.gov/query\nline2'),
          fc.constant('LEAK_RAW'),
          fc.constant('LEAK_ENCODED'),
          fc.constant('LEAK_FORM'),
          fc.constant('LEAK_LOWER'),
          fc.constant('LEAK_DOUBLE'),
          fc.constant('LEAK_TAB_SPLIT'),
          fc.constant('LEAK_BARE_PERCENT'),
        ),
        (coreSecretRaw, pad, candidateKind) => {
          const coreSecret = coreSecretRaw.trim();
          const rawSecret = `${pad}${coreSecret}${pad}`;
          const encoded = encodeURIComponent(coreSecret);
          const formEncoded = new URLSearchParams({ key: coreSecret }).toString().slice(4);
          const lowerEncoded = encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
          const doubleEncoded = encodeURIComponent(encoded);
          const tabSplit = `${coreSecret.slice(0, 3)}\t${coreSecret.slice(3)}`;
          const firstHex = `%${coreSecret.charCodeAt(0).toString(16).padStart(2, '0')}`;
          const barePercentPath = `https://agency.gov/filings/${firstHex}${coreSecret.slice(1)}?note=100%`;

          let candidateUrl: string = candidateKind;
          if (candidateKind === 'LEAK_RAW') candidateUrl = `https://agency.gov/data?key=${coreSecret}`;
          else if (candidateKind === 'LEAK_ENCODED') candidateUrl = `https://agency.gov/data?key=${encoded}`;
          else if (candidateKind === 'LEAK_FORM') candidateUrl = `https://agency.gov/data?key=${formEncoded}`;
          else if (candidateKind === 'LEAK_LOWER') candidateUrl = `https://agency.gov/data?key=${lowerEncoded}`;
          else if (candidateKind === 'LEAK_DOUBLE') candidateUrl = `https://agency.gov/data?key=${doubleEncoded}`;
          else if (candidateKind === 'LEAK_TAB_SPLIT') candidateUrl = `https://agency.gov/data?key=${tabSplit}`;
          else if (candidateKind === 'LEAK_BARE_PERCENT') candidateUrl = barePercentPath;

          const source: DataSource = {
            name: DataSourceName('prov-prop'),
            aliases: [],
            auth: { kind: 'required', envVar: 'PROP_SECRET' },
            endpoints: [
              defineEndpoint({
                name: EndpointName('items'),
                description: 'Provenance property endpoint',
                params: {},
                responseFields: ['id'],
                buildRequest: () => ({ method: 'GET', url: 'https://agency.gov/items' }),
                responseSchema: z.object({ items: z.array(z.object({ id: z.string() })) }),
                extractResult: (parsed) => ({
                  data: parsed.items,
                  meta: { hasMore: false, verifyUrl: candidateUrl },
                }),
              }),
            ],
          };
          const built = buildCatalog([source]);
          if (!built.ok) throw new Error(built.error.message);

          const prepared = prepareQuery(
            built.value,
            { source: 'prov-prop', endpoint: 'items', params: {} },
            () => rawSecret,
          );
          if (!prepared.ok) throw new Error(prepared.error.message);

          const completed = completeQuery(prepared.value, {
            status: 200,
            body: JSON.stringify({ items: [{ id: '1' }] }),
          });
          expect(completed.ok).toBe(true);
          if (!completed.ok) return;

          const emitted = completed.value.meta.verifyUrl;
          if (emitted !== undefined) {
            const parsedUrl = new URL(emitted);
            expect(parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:').toBe(true);
            expect(parsedUrl.username).toBe('');
            expect(parsedUrl.password).toBe('');
            const hasControl = [...emitted].some((ch) => {
              const code = ch.charCodeAt(0);
              return code <= 0x1f || code === 0x7f;
            });
            expect(hasControl).toBe(false);
            expect(emitted).not.toContain(coreSecret);
            expect(emitted).not.toContain(encoded);
            expect(emitted).not.toContain(formEncoded);
            expect(emitted).not.toContain(lowerEncoded);
            expect(emitted).not.toContain(doubleEncoded);
            expect(emitted).not.toContain(rawSecret);
            expect(emitted).not.toContain(encodeURIComponent(rawSecret));
          } else {
            expect('verifyUrl' in completed.value.meta).toBe(false);
          }

          if (candidateKind === 'https://agency.gov/query?page=1' || candidateKind === 'http://agency.gov/record/42') {
            expect(emitted).toBe(candidateKind);
          } else {
            expect(emitted).toBeUndefined();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
