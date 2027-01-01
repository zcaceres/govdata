import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DataSourceName, EndpointName, err, ok } from '../shared/types.ts';
import { mapTransportFailure } from './executor.ts';
import { type DataSource, defineEndpoint } from './nouns.ts';
import {
  advancePagination,
  buildCatalog,
  completeQuery,
  inspectEndpoint,
  planRetry,
  prepareQuery,
  redactSecrets,
  stripContinuation,
  validateMaxPages,
} from './verbs.ts';

const responseSchema = z.object({
  items: z.array(
    z.object({
      code: z.string(),
      title: z.string(),
      status: z.enum(['open', 'closed']),
      active: z.boolean(),
    }),
  ),
  total: z.number().int().nonnegative(),
});

const sampleSource = (name = 'sample-agency', aliases: readonly string[] = ['sa']): DataSource => ({
  name: DataSourceName(name),
  aliases,
  auth: { kind: 'none' },
  endpoints: [
    defineEndpoint({
      name: EndpointName('records'),
      description: 'Search sample agency records',
      params: {
        code: { kind: 'string', required: true, description: 'Leading-zero classification code' },
        limit: { kind: 'number', required: false, integer: true, min: 1, max: 100, description: 'Maximum records' },
        active: { kind: 'boolean', required: false, description: 'Filter to active records' },
        tags: { kind: 'string[]', required: false, description: 'Filter by tags' },
        status: { kind: 'enum', required: false, values: ['open', 'closed'], description: 'Record status' },
        note: { kind: 'string', required: false, allowEmpty: true, description: 'Optional note allowing empty' },
      },
      responseFields: ['code', 'title', 'status', 'active'],
      buildRequest: (params) => ({
        method: 'GET',
        url: `https://sample.gov/records?code=${String(params.code ?? '')}`,
      }),
      responseSchema,
      extractResult: (parsed) => ({
        data: parsed.items,
        meta: { hasMore: false, totalCount: parsed.total },
      }),
    }),
  ],
});

describe('buildCatalog (QC-2, D20)', () => {
  it('refuses duplicate canonical Data Source names', () => {
    const built = buildCatalog([sampleSource('sample-agency', ['sa']), sampleSource('sample-agency', ['sb'])]);
    expect(built).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'catalog collision on identifier "sample-agency"' },
    });
  });

  it('refuses colliding aliases across Data Sources', () => {
    const built = buildCatalog([sampleSource('agency-a', ['shared']), sampleSource('agency-b', ['shared'])]);
    expect(built).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'catalog collision on identifier "shared"' },
    });
  });

  it('refuses an alias colliding with another Data Source canonical name', () => {
    const built = buildCatalog([sampleSource('alpha', []), sampleSource('beta', ['alpha'])]);
    expect(built).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'catalog collision on identifier "alpha"' },
    });
  });
});

describe('inspectEndpoint (QC-3, QC-4, D6, D20, I1)', () => {
  it('lists Endpoints for a Data Source by canonical name or alias', () => {
    const catalog = buildCatalog([sampleSource()]);
    expect(catalog.ok).toBe(true);
    if (!catalog.ok) return;

    const byName = inspectEndpoint(catalog.value, 'sample-agency');
    const byAlias = inspectEndpoint(catalog.value, 'sa');
    expect(byAlias).toEqual(byName);
    expect(byName).toEqual({
      ok: true,
      value: {
        kind: 'source',
        name: DataSourceName('sample-agency'),
        aliases: ['sa'],
        auth: { kind: 'none' },
        endpoints: [{ name: EndpointName('records'), description: 'Search sample agency records' }],
      },
    });
  });

  it('derives parameter metadata directly from the Endpoint schema', () => {
    const catalog = buildCatalog([sampleSource()]);
    if (!catalog.ok) return;

    const inspected = inspectEndpoint(catalog.value, 'sa', 'records');
    expect(inspected.ok).toBe(true);
    if (!inspected.ok || inspected.value.kind !== 'endpoint') return;

    expect(inspected.value.source).toBe(DataSourceName('sample-agency'));
    expect(inspected.value.pagination).toBeUndefined();
    expect(inspected.value.params).toEqual([
      { name: 'code', kind: 'string', required: true, description: 'Leading-zero classification code' },
      {
        name: 'limit',
        kind: 'number',
        required: false,
        integer: true,
        min: 1,
        max: 100,
        description: 'Maximum records',
      },
      { name: 'active', kind: 'boolean', required: false, description: 'Filter to active records' },
      { name: 'tags', kind: 'string[]', required: false, description: 'Filter by tags' },
      {
        name: 'status',
        kind: 'enum',
        required: false,
        values: ['open', 'closed'],
        description: 'Record status',
      },
      {
        name: 'note',
        kind: 'string',
        required: false,
        allowEmpty: true,
        description: 'Optional note allowing empty',
      },
    ]);
    expect(inspected.value.responseFields).toEqual(['code', 'title', 'status', 'active']);
  });

  it('refuses unknown Data Sources and unknown Endpoints', () => {
    const catalog = buildCatalog([sampleSource()]);
    if (!catalog.ok) return;

    expect(inspectEndpoint(catalog.value, 'missing')).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'unknown data source "missing"' },
    });
    expect(inspectEndpoint(catalog.value, 'sa', 'bogus')).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'unknown endpoint "bogus" on data source "sample-agency"' },
    });
  });
});

describe('prepareQuery (QC-5, QC-6, D6, D15, D20, I2)', () => {
  it('preserves leading-zero strings, parses typed numbers/booleans/lists, and stamps canonical source via alias', () => {
    const catalog = buildCatalog([sampleSource()]);
    if (!catalog.ok) return;

    const prepared = prepareQuery(catalog.value, {
      source: 'sa',
      endpoint: 'records',
      params: { code: '00421', limit: '10', active: 'true', tags: 'water,grant', status: 'open', note: '' },
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;

    expect(prepared.value.source).toBe(DataSourceName('sample-agency'));
    expect(prepared.value.params).toEqual({
      code: '00421',
      limit: 10,
      active: true,
      tags: ['water', 'grant'],
      status: 'open',
      note: '',
    });
  });

  it('accepts repeated list values as string arrays', () => {
    const catalog = buildCatalog([sampleSource()]);
    if (!catalog.ok) return;

    const prepared = prepareQuery(catalog.value, {
      source: 'sample-agency',
      endpoint: 'records',
      params: { code: '00421', tags: ['water', 'audit'] },
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.value.params.tags).toEqual(['water', 'audit']);
  });

  it('rejects unknown parameters, missing required parameters, empty strings, and malformed typed values', () => {
    const catalog = buildCatalog([sampleSource()]);
    if (!catalog.ok) return;

    expect(
      prepareQuery(catalog.value, {
        source: 'sample-agency',
        endpoint: 'records',
        params: { code: '00421', bogus: '1' },
      }),
    ).toEqual({ ok: false, error: { kind: 'validation', message: 'unknown parameter "bogus"' } });

    expect(
      prepareQuery(catalog.value, { source: 'sample-agency', endpoint: 'records', params: { limit: '5' } }),
    ).toEqual({ ok: false, error: { kind: 'validation', message: 'missing required parameter "code"' } });

    expect(prepareQuery(catalog.value, { source: 'sample-agency', endpoint: 'records', params: { code: '' } })).toEqual(
      { ok: false, error: { kind: 'validation', message: 'parameter "code" cannot be empty' } },
    );

    expect(
      prepareQuery(catalog.value, {
        source: 'sample-agency',
        endpoint: 'records',
        params: { code: '00421', limit: 'abc' },
      }),
    ).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "limit" must be a finite number (got "abc")' },
    });

    expect(
      prepareQuery(catalog.value, {
        source: 'sample-agency',
        endpoint: 'records',
        params: { code: '00421', active: 'yes' },
      }),
    ).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "active" must be "true" or "false" (got "yes")' },
    });

    expect(
      prepareQuery(catalog.value, {
        source: 'sample-agency',
        endpoint: 'records',
        params: { code: '00421', status: 'pending' },
      }),
    ).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "status" must be one of: open, closed (got "pending")' },
    });
  });
});

describe('completeQuery (QC-5, QC-9, D7, D8, D18, D20)', () => {
  it('returns canonical Query Result when upstream JSON satisfies the Endpoint response schema', () => {
    const catalog = buildCatalog([sampleSource()]);
    if (!catalog.ok) return;
    const prepared = prepareQuery(catalog.value, {
      source: 'sa',
      endpoint: 'records',
      params: { code: '00421' },
    });
    if (!prepared.ok) return;

    const completed = completeQuery(prepared.value, {
      status: 200,
      body: JSON.stringify({
        items: [{ code: '00421', title: 'Clean Water Grant', status: 'open', active: true }],
        total: 1,
      }),
    });

    expect(completed).toEqual({
      ok: true,
      value: {
        source: DataSourceName('sample-agency'),
        endpoint: EndpointName('records'),
        data: [{ code: '00421', title: 'Clean Water Grant', status: 'open', active: true }],
        meta: { hasMore: false, totalCount: 1 },
      },
    });
  });

  it('fails with upstream error on malformed JSON, response schema mismatch, and non-2xx responses', () => {
    const catalog = buildCatalog([sampleSource()]);
    if (!catalog.ok) return;
    const prepared = prepareQuery(catalog.value, {
      source: 'sample-agency',
      endpoint: 'records',
      params: { code: '00421' },
    });
    if (!prepared.ok) return;

    expect(completeQuery(prepared.value, { status: 200, body: '{not-json' })).toEqual({
      ok: false,
      error: { kind: 'upstream', message: 'malformed JSON response from sample-agency.records', status: 200 },
    });

    const schemaMismatch = completeQuery(prepared.value, { status: 200, body: JSON.stringify({ unexpected: true }) });
    expect(schemaMismatch.ok).toBe(false);
    if (!schemaMismatch.ok) {
      expect(schemaMismatch.error.kind).toBe('upstream');
      if (schemaMismatch.error.kind === 'upstream') {
        expect(schemaMismatch.error.status).toBe(200);
        expect(schemaMismatch.error.message).toContain('response schema mismatch from sample-agency.records: ');
        expect(schemaMismatch.error.message).toContain('items:');
      }
    }

    expect(
      completeQuery(prepared.value, { status: 404, body: JSON.stringify({ message: 'Record not found' }) }),
    ).toEqual({
      ok: false,
      error: { kind: 'upstream', message: 'HTTP 404 from sample-agency.records: Record not found', status: 404 },
    });
  });

  it('redacts secrets embedded in upstream 4xx error responses (QC-7, I3)', () => {
    const secure: DataSource = {
      name: DataSourceName('secure-agency'),
      aliases: ['sec'],
      auth: { kind: 'required', envVar: 'SECURE_API_KEY' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('reports'),
          description: 'Reports',
          params: {},
          responseFields: ['id'],
          buildRequest: (_params, credential) => ({
            method: 'GET',
            url: 'https://secure.gov/reports',
            ...(credential !== undefined ? { headers: { 'X-API-KEY': credential } } : {}),
          }),
          responseSchema: z.object({ items: z.array(z.object({ id: z.string() })) }),
          extractResult: (parsed) => ({ data: parsed.items, meta: { hasMore: false } }),
        }),
      ],
    };
    const catalog = buildCatalog([secure]);
    if (!catalog.ok) return;

    const prepared = prepareQuery(
      catalog.value,
      { source: 'secure-agency', endpoint: 'reports', params: {} },
      () => 'super-secret+key=1',
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;

    expect(prepared.value.httpRequest.timeoutMs).toBe(30_000);
    expect(prepared.value.secrets).toEqual(['super-secret+key=1']);

    const bad = completeQuery(prepared.value, {
      status: 400,
      body: `bad request for super-secret+key=1 and ${encodeURIComponent('super-secret+key=1')}`,
    });
    expect(bad).toEqual({
      ok: false,
      error: {
        kind: 'upstream',
        status: 400,
        message: 'HTTP 400 from secure-agency.reports: bad request for *** and ***',
      },
    });
  });
});

describe('planRetry and mapTransportFailure (QC-7, QC-8, QC-10, D8, D13, D17, I3)', () => {
  const now = new Date('2026-01-05T09:00:00.000Z');

  const prepareSecure = () => {
    const secure: DataSource = {
      name: DataSourceName('secure-agency'),
      aliases: ['sec'],
      auth: { kind: 'required', envVar: 'SECURE_API_KEY' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('reports'),
          description: 'Reports',
          params: {},
          responseFields: ['id'],
          buildRequest: () => ({ method: 'GET', url: 'https://secure.gov/reports' }),
          responseSchema: z.object({ ok: z.boolean() }),
          extractResult: (parsed) => ({ data: parsed, meta: { hasMore: false } }),
        }),
      ],
    };
    const catalog = buildCatalog([secure]);
    if (!catalog.ok) throw new Error(catalog.error.message);
    const prepared = prepareQuery(
      catalog.value,
      { source: 'secure-agency', endpoint: 'reports', params: {} },
      () => 'secret-xyz',
    );
    if (!prepared.ok) throw new Error(prepared.error.message);
    return prepared.value;
  };

  it('fails immediately on 401/403 with redacted authentication error', () => {
    const prepared = prepareSecure();
    expect(
      planRetry(prepared, { status: 401, body: JSON.stringify({ message: 'Rejected secret-xyz' }) }, 0, now),
    ).toEqual({
      action: 'fail',
      error: {
        kind: 'authentication',
        status: 401,
        message: 'HTTP 401 from secure-agency.reports: Rejected ***',
      },
    });
    expect(planRetry(prepared, { status: 403, body: 'Forbidden for secret-xyz' }, 0, now)).toEqual({
      action: 'fail',
      error: {
        kind: 'authentication',
        status: 403,
        message: 'HTTP 403 from secure-agency.reports: Forbidden for ***',
      },
    });
  });

  it('supports numeric and HTTP-date Retry-After within ceiling and rejects values above 60s', () => {
    const prepared = prepareSecure();
    expect(planRetry(prepared, { status: 429, body: 'Too many', headers: { 'retry-after': '5' } }, 0, now)).toEqual({
      action: 'retry',
      delayMs: 5000,
    });

    const futureWithin = new Date(now.getTime() + 12_000).toUTCString();
    expect(
      planRetry(prepared, { status: 429, body: 'Too many', headers: { 'Retry-After': futureWithin } }, 0, now),
    ).toEqual({ action: 'retry', delayMs: 12_000 });

    const futureOver = new Date(now.getTime() + 90_000).toUTCString();
    expect(
      planRetry(prepared, { status: 429, body: 'Too many', headers: { 'Retry-After': futureOver } }, 0, now),
    ).toEqual({
      action: 'fail',
      error: {
        kind: 'rate_limit',
        status: 429,
        retryAfterMs: 90_000,
        message: 'HTTP 429 from secure-agency.reports: retry-after 90s exceeds 60s ceiling',
      },
    });
  });

  it('preserves retryAfterMs on daily quota exhaustion when Retry-After is present (D17, QC-8)', () => {
    const prepared = prepareSecure();
    expect(
      planRetry(
        prepared,
        {
          status: 429,
          body: JSON.stringify({ message: 'Daily request quota exceeded' }),
          headers: { 'Retry-After': '3600' },
        },
        0,
        now,
      ),
    ).toEqual({
      action: 'fail',
      error: {
        kind: 'rate_limit',
        status: 429,
        retryAfterMs: 3_600_000,
        message: 'daily quota exhausted for secure-agency.reports: Daily request quota exceeded',
      },
    });
  });

  it('falls back to exponential backoff on malformed, negative, decimal, or overflowing Retry-After headers (D17, QC-8)', () => {
    const prepared = prepareSecure();
    for (const invalidHeader of ['-5', '1.5', 'not-a-date', '9'.repeat(306)]) {
      expect(
        planRetry(prepared, { status: 429, body: 'Too many', headers: { 'Retry-After': invalidHeader } }, 0, now),
      ).toEqual({ action: 'retry', delayMs: 1000 });
      expect(
        planRetry(prepared, { status: 429, body: 'Too many', headers: { 'Retry-After': invalidHeader } }, 1, now),
      ).toEqual({ action: 'retry', delayMs: 2000 });
    }
  });

  it('rejects whitespace-only required credentials and handles optional auth cleanly (QC-7, D8, I3)', () => {
    const requiredSource: DataSource = {
      name: DataSourceName('secure-agency'),
      aliases: [],
      auth: { kind: 'required', envVar: 'SECURE_API_KEY' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('reports'),
          description: 'Reports',
          params: {},
          responseFields: ['id'],
          buildRequest: () => ({ method: 'GET', url: 'https://secure.gov/reports' }),
          responseSchema: z.object({ ok: z.boolean() }),
          extractResult: (parsed) => ({ data: parsed, meta: { hasMore: false } }),
        }),
      ],
    };
    const optionalSource: DataSource = {
      name: DataSourceName('optional-agency'),
      aliases: [],
      auth: { kind: 'optional', envVar: 'OPTIONAL_API_KEY' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('series'),
          description: 'Series',
          params: {},
          responseFields: ['ok'],
          buildRequest: (_params, credential) => ({
            method: 'GET',
            url: 'https://optional.gov/series',
            ...(credential !== undefined ? { headers: { 'X-API-KEY': credential } } : {}),
          }),
          responseSchema: z.object({ ok: z.boolean() }),
          extractResult: (parsed) => ({ data: parsed, meta: { hasMore: false } }),
        }),
      ],
    };
    const catalog = buildCatalog([requiredSource, optionalSource]);
    if (!catalog.ok) throw new Error(catalog.error.message);

    for (const blank of ['', '   ', '\t\n']) {
      expect(
        prepareQuery(catalog.value, { source: 'secure-agency', endpoint: 'reports', params: {} }, () => blank),
      ).toEqual({
        ok: false,
        error: {
          kind: 'authentication',
          message: 'missing required environment variable "SECURE_API_KEY" for data source "secure-agency"',
        },
      });
    }

    const optUnset = prepareQuery(
      catalog.value,
      { source: 'optional-agency', endpoint: 'series', params: {} },
      () => undefined,
    );
    expect(optUnset.ok).toBe(true);
    if (optUnset.ok) {
      expect(optUnset.value.secrets).toEqual([]);
      expect(optUnset.value.httpRequest.headers).toBeUndefined();
    }

    const optBlank = prepareQuery(
      catalog.value,
      { source: 'optional-agency', endpoint: 'series', params: {} },
      () => '   ',
    );
    expect(optBlank.ok).toBe(true);
    if (optBlank.ok) {
      expect(optBlank.value.secrets).toEqual([]);
      expect(optBlank.value.httpRequest.headers).toBeUndefined();
    }

    const optSet = prepareQuery(
      catalog.value,
      { source: 'optional-agency', endpoint: 'series', params: {} },
      () => 'opt-secret-77',
    );
    expect(optSet.ok).toBe(true);
    if (optSet.ok) {
      expect(optSet.value.secrets).toEqual(['opt-secret-77']);
      expect(optSet.value.httpRequest.headers).toEqual({ 'X-API-KEY': 'opt-secret-77' });
    }
  });

  it('trims whitespace-padded required and optional credentials and redacts their trimmed form across error paths (QC-7, D8, I3)', () => {
    const requiredSource: DataSource = {
      name: DataSourceName('secure-agency'),
      aliases: [],
      auth: { kind: 'required', envVar: 'SECURE_API_KEY' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('reports'),
          description: 'Reports',
          params: {},
          responseFields: ['id'],
          buildRequest: (_params, credential) => ({
            method: 'GET',
            url: 'https://secure.gov/reports',
            ...(credential !== undefined ? { headers: { 'X-API-KEY': credential } } : {}),
          }),
          responseSchema: z.object({ ok: z.boolean() }),
          extractResult: (parsed) => ({ data: parsed, meta: { hasMore: false } }),
        }),
      ],
    };
    const optionalSource: DataSource = {
      name: DataSourceName('optional-agency'),
      aliases: [],
      auth: { kind: 'optional', envVar: 'OPTIONAL_API_KEY' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('series'),
          description: 'Series',
          params: {},
          responseFields: ['ok'],
          buildRequest: (_params, credential) => ({
            method: 'GET',
            url: 'https://optional.gov/series',
            ...(credential !== undefined ? { headers: { 'X-API-KEY': credential } } : {}),
          }),
          responseSchema: z.object({ ok: z.boolean() }),
          extractResult: (parsed) => ({ data: parsed, meta: { hasMore: false } }),
        }),
      ],
    };
    const catalog = buildCatalog([requiredSource, optionalSource]);
    if (!catalog.ok) throw new Error(catalog.error.message);

    for (const rawEnv of [' secret-token-99 ', 'secret-token-99\n']) {
      const prepared = prepareQuery(
        catalog.value,
        { source: 'secure-agency', endpoint: 'reports', params: {} },
        () => rawEnv,
      );
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;

      expect(prepared.value.httpRequest.headers).toEqual({ 'X-API-KEY': 'secret-token-99' });

      expect(
        planRetry(
          prepared.value,
          { status: 401, body: JSON.stringify({ message: 'Invalid key "secret-token-99" rejected' }) },
          0,
          now,
        ),
      ).toEqual({
        action: 'fail',
        error: {
          kind: 'authentication',
          status: 401,
          message: 'HTTP 401 from secure-agency.reports: Invalid key "***" rejected',
        },
      });

      expect(
        completeQuery(prepared.value, {
          status: 400,
          body: 'Invalid key "secret-token-99" rejected',
        }),
      ).toEqual({
        ok: false,
        error: {
          kind: 'upstream',
          status: 400,
          message: 'HTTP 400 from secure-agency.reports: Invalid key "***" rejected',
        },
      });

      expect(
        mapTransportFailure(prepared.value, {
          reason: 'network',
          message: 'dial failed for key=secret-token-99',
        }),
      ).toEqual({
        kind: 'transport',
        reason: 'network',
        message: 'network error for secure-agency.reports: dial failed for key=***',
      });
    }

    const optPrepared = prepareQuery(
      catalog.value,
      { source: 'optional-agency', endpoint: 'series', params: {} },
      () => '  opt-secret-77\n',
    );
    expect(optPrepared.ok).toBe(true);
    if (!optPrepared.ok) return;
    expect(optPrepared.value.httpRequest.headers).toEqual({ 'X-API-KEY': 'opt-secret-77' });

    expect(planRetry(optPrepared.value, { status: 403, body: 'Forbidden for opt-secret-77' }, 0, now)).toEqual({
      action: 'fail',
      error: {
        kind: 'authentication',
        status: 403,
        message: 'HTTP 403 from optional-agency.series: Forbidden for ***',
      },
    });
  });

  it('uses 1s -> 2s -> 4s exponential backoff on 5xx and stops after 3 retries', () => {
    const prepared = prepareSecure();
    expect(planRetry(prepared, { status: 503, body: 'Busy' }, 0, now)).toEqual({ action: 'retry', delayMs: 1000 });
    expect(planRetry(prepared, { status: 503, body: 'Busy' }, 1, now)).toEqual({ action: 'retry', delayMs: 2000 });
    expect(planRetry(prepared, { status: 503, body: 'Busy' }, 2, now)).toEqual({ action: 'retry', delayMs: 4000 });
    expect(planRetry(prepared, { status: 503, body: 'Busy' }, 3, now)).toEqual({
      action: 'fail',
      error: {
        kind: 'upstream',
        status: 503,
        message: 'HTTP 503 from secure-agency.reports after 3 retries: Busy',
      },
    });
  });

  it('respects numeric and HTTP-date Retry-After on transient 5xx and fails immediately above 60s (D8, D17, QC-8)', () => {
    const prepared = prepareSecure();
    expect(planRetry(prepared, { status: 503, body: 'Busy', headers: { 'Retry-After': '5' } }, 0, now)).toEqual({
      action: 'retry',
      delayMs: 5000,
    });

    const futureWithin = new Date(now.getTime() + 12_000).toUTCString();
    expect(
      planRetry(prepared, { status: 502, body: 'Bad gateway', headers: { 'retry-after': futureWithin } }, 0, now),
    ).toEqual({ action: 'retry', delayMs: 12_000 });

    expect(
      planRetry(prepared, { status: 503, body: 'Maintenance', headers: { 'Retry-After': '120' } }, 0, now),
    ).toEqual({
      action: 'fail',
      error: {
        kind: 'rate_limit',
        status: 503,
        retryAfterMs: 120_000,
        message: 'HTTP 503 from secure-agency.reports: retry-after 120s exceeds 60s ceiling',
      },
    });

    expect(
      planRetry(prepared, { status: 503, body: 'Busy', headers: { 'Retry-After': 'not-a-date' } }, 1, now),
    ).toEqual({ action: 'retry', delayMs: 2000 });
  });

  it('maps timeout and network transport failures with secret redaction', () => {
    const prepared = prepareSecure();
    expect(mapTransportFailure(prepared, { reason: 'timeout', message: 'aborted' })).toEqual({
      kind: 'transport',
      reason: 'timeout',
      message: 'request timed out after 30000ms for secure-agency.reports',
    });
    expect(mapTransportFailure(prepared, { reason: 'network', message: 'dial failed with key secret-xyz' })).toEqual({
      kind: 'transport',
      reason: 'network',
      message: 'network error for secure-agency.reports: dial failed with key ***',
    });
  });
});

describe('validateMaxPages and advancePagination (QC-11, QC-12, D5, D13, D16, I4)', () => {
  const pageEndpoint = defineEndpoint({
    name: EndpointName('by_page'),
    description: 'Page-based endpoint',
    params: { page: { kind: 'number', required: false, integer: true, min: 1, description: 'Page' } },
    responseFields: ['id'],
    pagination: { kind: 'page', pageParam: 'page' },
    buildRequest: () => ({ method: 'GET', url: 'https://paged.gov/by_page' }),
    responseSchema: z.object({ items: z.array(z.object({ id: z.string() })) }),
    extractResult: (parsed) => ({ data: parsed.items, meta: { hasMore: false } }),
  });

  const offsetEndpoint = defineEndpoint({
    name: EndpointName('by_offset'),
    description: 'Offset-based endpoint',
    params: { offset: { kind: 'number', required: false, integer: true, min: 0, description: 'Offset' } },
    responseFields: ['id'],
    pagination: { kind: 'offset', offsetParam: 'offset' },
    buildRequest: () => ({ method: 'GET', url: 'https://paged.gov/by_offset' }),
    responseSchema: z.object({ items: z.array(z.object({ id: z.string() })) }),
    extractResult: (parsed) => ({ data: parsed.items, meta: { hasMore: false } }),
  });

  it('defaults maxPages to 100 and rejects non-positive or non-integer values', () => {
    expect(validateMaxPages(undefined)).toEqual({ ok: true, value: 100 });
    expect(validateMaxPages(5)).toEqual({ ok: true, value: 5 });
    expect(validateMaxPages(0)).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'maxPages must be a positive integer (got "0")' },
    });
    expect(validateMaxPages(-2)).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'maxPages must be a positive integer (got "-2")' },
    });
    expect(validateMaxPages(1.5)).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'maxPages must be a positive integer (got "1.5")' },
    });
    expect(validateMaxPages(1e25)).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'maxPages must be a positive integer (got "1e+25")' },
    });
  });

  it('advances page and offset cursors without mutating current params or fabricating totals', () => {
    const original = { per_page: '2' };
    const nextPage = advancePagination(
      pageEndpoint,
      original,
      {
        source: DataSourceName('paged-agency'),
        endpoint: EndpointName('by_page'),
        data: [{ id: '1' }],
        meta: { hasMore: true, next: { kind: 'page', page: 2 }, totalCount: 5, totalPages: 3 },
      },
      1,
      10,
    );
    expect(nextPage).toEqual({ ok: true, value: { action: 'next', nextParams: { per_page: '2', page: '2' } } });
    expect(original).toEqual({ per_page: '2' });

    const nextOffset = advancePagination(
      offsetEndpoint,
      { limit: '2', offset: '0' },
      {
        source: DataSourceName('paged-agency'),
        endpoint: EndpointName('by_offset'),
        data: [{ id: '1' }],
        meta: { hasMore: true, next: { kind: 'offset', offset: 2 } },
      },
      1,
      10,
    );
    expect(nextOffset).toEqual({ ok: true, value: { action: 'next', nextParams: { limit: '2', offset: '2' } } });
  });

  it('returns done when hasMore is false (even at maxPages) and truncated when maxPages is reached with more pages remaining', () => {
    const exactDone = advancePagination(
      pageEndpoint,
      {},
      {
        source: DataSourceName('paged-agency'),
        endpoint: EndpointName('by_page'),
        data: [{ id: '5' }],
        meta: { hasMore: false, totalCount: 5, totalPages: 3 },
      },
      3,
      3,
    );
    expect(exactDone).toEqual({
      ok: true,
      value: { action: 'done', meta: { hasMore: false, totalCount: 5, totalPages: 3 } },
    });

    const capped = advancePagination(
      pageEndpoint,
      {},
      {
        source: DataSourceName('paged-agency'),
        endpoint: EndpointName('by_page'),
        data: [{ id: '4' }],
        meta: { hasMore: true, next: { kind: 'page', page: 3 }, totalCount: 5, totalPages: 3 },
      },
      2,
      2,
    );
    expect(capped).toEqual({
      ok: true,
      value: {
        action: 'truncated',
        meta: { hasMore: true, next: { kind: 'page', page: 3 }, totalCount: 5, totalPages: 3, truncated: true },
      },
    });
  });

  it('rejects mismatched cursor kinds and unpaginated endpoints even when pagesFetched reaches maxPages', () => {
    const mismatched = advancePagination(
      pageEndpoint,
      {},
      {
        source: DataSourceName('paged-agency'),
        endpoint: EndpointName('by_page'),
        data: [{ id: '1' }],
        meta: { hasMore: true, next: { kind: 'offset', offset: 2 } },
      },
      1,
      1,
    );
    expect(mismatched).toEqual({
      ok: false,
      error: {
        kind: 'upstream',
        message: 'pagination cursor kind "offset" does not match endpoint pagination "page"',
      },
    });

    const unpaginatedEndpoint = defineEndpoint({
      name: EndpointName('single'),
      description: 'Single',
      params: {},
      responseFields: ['id'],
      buildRequest: () => ({ method: 'GET', url: 'https://paged.gov/single' }),
      responseSchema: z.object({ items: z.array(z.object({ id: z.string() })) }),
      extractResult: (parsed) => ({ data: parsed.items, meta: { hasMore: false } }),
    });
    expect(
      advancePagination(
        unpaginatedEndpoint,
        {},
        {
          source: DataSourceName('paged-agency'),
          endpoint: EndpointName('single'),
          data: [{ id: '1' }],
          meta: { hasMore: true, next: { kind: 'page', page: 2 } },
        },
        1,
        1,
      ),
    ).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'endpoint "paged-agency.single" does not support pagination' },
    });
  });

  it('advances cursor-based pagination and rejects empty upstream cursor strings as upstream errors', () => {
    const cursorEndpoint = defineEndpoint({
      name: EndpointName('by_cursor'),
      description: 'Cursor-based',
      params: { cursor: { kind: 'string', required: false, description: 'Opaque cursor' } },
      responseFields: ['id'],
      pagination: { kind: 'cursor', cursorParam: 'cursor' },
      buildRequest: () => ({ method: 'GET', url: 'https://paged.gov/by_cursor' }),
      responseSchema: z.object({ items: z.array(z.object({ id: z.string() })) }),
      extractResult: (parsed) => ({ data: parsed.items, meta: { hasMore: false } }),
    });

    expect(
      advancePagination(
        cursorEndpoint,
        {},
        {
          source: DataSourceName('paged-agency'),
          endpoint: EndpointName('by_cursor'),
          data: [{ id: '1' }],
          meta: { hasMore: true, next: { kind: 'cursor', cursor: 'tok_2' } },
        },
        1,
        10,
      ),
    ).toEqual({ ok: true, value: { action: 'next', nextParams: { cursor: 'tok_2' } } });

    expect(
      advancePagination(
        cursorEndpoint,
        {},
        {
          source: DataSourceName('paged-agency'),
          endpoint: EndpointName('by_cursor'),
          data: [{ id: '1' }],
          meta: { hasMore: true, next: { kind: 'cursor', cursor: '' } },
        },
        1,
        10,
      ),
    ).toEqual({
      ok: false,
      error: { kind: 'upstream', message: 'empty pagination cursor returned by "paged-agency.by_cursor"' },
    });
  });

  it('preserves meta.verifyUrl across stripContinuation while clearing continuation cursor (QC-15, D5, D22)', () => {
    expect(
      stripContinuation({
        hasMore: true,
        next: { kind: 'page', page: 2 },
        totalCount: 10,
        totalPages: 5,
        truncated: true,
        verifyUrl: 'https://agency.gov/filings?page=1',
      }),
    ).toEqual({
      hasMore: false,
      totalCount: 10,
      totalPages: 5,
      verifyUrl: 'https://agency.gov/filings?page=1',
    });

    expect(stripContinuation({ hasMore: true, next: { kind: 'offset', offset: 10 } })).toEqual({
      hasMore: false,
    });
  });
});

describe('provenance URLs in completeQuery (QC-15, D7, D22, I3)', () => {
  const buildProvenanceCatalog = (
    verifyUrlFactory: (requestUrl: string | undefined) => string | undefined,
    auth: DataSource['auth'] = { kind: 'none' },
  ) => {
    const source: DataSource = {
      name: DataSourceName('prov-agency'),
      aliases: [],
      auth,
      endpoints: [
        defineEndpoint({
          name: EndpointName('filings'),
          description: 'Filings with optional provenance',
          params: {},
          responseFields: ['id', 'verify_url'],
          buildRequest: (_params, credential) => ({
            method: 'GET',
            url:
              credential !== undefined
                ? `https://prov.gov/filings?api_key=${encodeURIComponent(credential)}`
                : 'https://prov.gov/filings',
          }),
          responseSchema: z.object({
            items: z.array(z.object({ id: z.string(), verify_url: z.string().optional() })),
          }),
          extractResult: (parsed, context) => {
            const verifyUrl = verifyUrlFactory(context?.requestUrl);
            return {
              data: parsed.items,
              meta: {
                hasMore: false,
                ...(verifyUrl !== undefined ? { verifyUrl } : {}),
              },
            };
          },
        }),
      ],
    };
    const built = buildCatalog([source]);
    if (!built.ok) throw new Error(built.error.message);
    return built.value;
  };

  it('passes requestUrl to extractResult and preserves valid http/https verifyUrl while trimming whitespace', () => {
    const catalog = buildProvenanceCatalog((requestUrl) =>
      requestUrl !== undefined ? `  ${requestUrl}  ` : undefined,
    );
    const prepared = prepareQuery(catalog, { source: 'prov-agency', endpoint: 'filings', params: {} });
    if (!prepared.ok) throw new Error(prepared.error.message);

    const completed = completeQuery(prepared.value, {
      status: 200,
      body: JSON.stringify({ items: [{ id: '1', verify_url: 'https://prov.gov/filings/1' }] }),
    });
    expect(completed).toEqual({
      ok: true,
      value: {
        source: DataSourceName('prov-agency'),
        endpoint: EndpointName('filings'),
        data: [{ id: '1', verify_url: 'https://prov.gov/filings/1' }],
        meta: { hasMore: false, verifyUrl: 'https://prov.gov/filings' },
      },
    });
  });

  it('omits blank, malformed, non-HTTP(S), or secret-bearing verifyUrl values rather than emitting unsafe links (D22, I3)', () => {
    for (const invalidUrl of [
      '',
      '   ',
      'not-a-url',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'ftp://prov.gov/f',
      'https://user:pass@prov.gov/filings',
      'https://apikey@prov.gov/filings',
      'https://prov.gov/filings\nfoo',
      'https://prov.gov/filings\rbar',
      'https://prov.gov/filings\tbaz',
    ]) {
      const catalog = buildProvenanceCatalog(() => invalidUrl);
      const prepared = prepareQuery(catalog, { source: 'prov-agency', endpoint: 'filings', params: {} });
      if (!prepared.ok) throw new Error(prepared.error.message);
      const completed = completeQuery(prepared.value, {
        status: 200,
        body: JSON.stringify({ items: [{ id: '1' }] }),
      });
      expect(completed.ok).toBe(true);
      if (completed.ok) {
        expect(completed.value.meta).toEqual({ hasMore: false });
        expect('verifyUrl' in completed.value.meta).toBe(false);
      }
    }

    const secretCases: readonly { readonly env: string; readonly candidateUrl: string }[] = [
      { env: '  top+secret=99  ', candidateUrl: 'https://prov.gov/filings?api_key=top%2Bsecret%3D99' },
      { env: 'my secret token', candidateUrl: 'https://prov.gov/filings?api_key=my+secret+token' },
      { env: 'sec/1', candidateUrl: 'https://prov.gov/filings?k=sec%2f1' },
      { env: 'sec/1', candidateUrl: 'https://prov.gov/filings?k=sec%252F1' },
      { env: 'sec/1', candidateUrl: 'https://prov.gov/filings?k=sec%252f1' },
      { env: 'secret123', candidateUrl: 'https://prov.gov/filings?k=sec\tret123' },
      { env: 'secret123', candidateUrl: 'https://agency.gov/filings/%73ecret123?note=100%' },
      { env: 'secret123', candidateUrl: 'https://agency.gov/filings?note=100%#%73ecret123' },
      { env: 'secret123', candidateUrl: 'https://agency.gov/filings/100%%73ecret123' },
      { env: 'secret123', candidateUrl: 'https://agency.gov/filings?k=100%%2573ecret123' },
      { env: 'secret123', candidateUrl: 'https://agency.gov/filings/%FF%73ecret123' },
    ];
    for (const { env, candidateUrl } of secretCases) {
      const secretCatalog = buildProvenanceCatalog(() => candidateUrl, {
        kind: 'required',
        envVar: 'PROV_API_KEY',
      });
      const preparedSecret = prepareQuery(
        secretCatalog,
        { source: 'prov-agency', endpoint: 'filings', params: {} },
        () => env,
      );
      if (!preparedSecret.ok) throw new Error(preparedSecret.error.message);

      const completedSecret = completeQuery(preparedSecret.value, {
        status: 200,
        body: JSON.stringify({ items: [{ id: '1' }] }),
      });
      expect(completedSecret.ok).toBe(true);
      if (completedSecret.ok) {
        expect(completedSecret.value.meta).toEqual({ hasMore: false });
        expect('verifyUrl' in completedSecret.value.meta).toBe(false);
      }
    }
  });

  it('redacts URLSearchParams plus-encoded, encodeURI, lowercase percent-encoded, and multi-encoded secrets in error messages (QC-7, D8, I3)', () => {
    expect(redactSecrets('Failed fetching https://agency.gov/api?api_key=my+secret+token', ['my secret token'])).toBe(
      'Failed fetching https://agency.gov/api?api_key=***',
    );
    expect(
      redactSecrets(`Failed fetching ${new URL('https://agency.gov/filings?k=my secret/key').href}`, ['my secret/key']),
    ).toBe('Failed fetching https://agency.gov/filings?k=***');
    expect(
      redactSecrets('Failed key=sec%2f1 and double=sec%252f1 and upper=sec%252F1 and triple=sec%25252f1', ['sec/1']),
    ).toBe('Failed key=*** and double=*** and upper=*** and triple=***');
  });

  it('redacts WHATWG URL.href query-serialized secrets containing single quotes, percent signs, spaces, and slashes (QC-7, D8, I3)', () => {
    for (const secret of ['sec %1', "my secret'key", "sec/1'2", "my secret#frag'1"]) {
      const href = new URL(`https://agency.gov/filings?api_key=${secret}`).href;
      expect(redactSecrets(`Failed fetching ${href}`, [secret])).toBe(
        'Failed fetching https://agency.gov/filings?api_key=***',
      );
    }
  });
});

describe('cross-parameter Endpoint.validateParams in prepareQuery (D6, D25)', () => {
  it('runs cross-parameter validation before credential checks or request building and refuses invalid pairs locally', () => {
    let buildRequestCalled = false;
    let readEnvCalled = false;
    const source: DataSource = {
      name: DataSourceName('paired-agency'),
      aliases: [],
      auth: { kind: 'required', envVar: 'PAIRED_KEY' },
      endpoints: [
        defineEndpoint({
          name: EndpointName('items'),
          description: 'Items with paired filter parameters',
          params: {
            filter: { kind: 'enum', required: false, values: ['agency', 'date'], description: 'Filter field' },
            filter_value: { kind: 'string', required: false, description: 'Filter value' },
          },
          responseFields: ['id'],
          validateParams: (params) => {
            if (params.filter !== undefined && params.filter_value === undefined) {
              return err('parameter "filter_value" is required when "filter" is provided');
            }
            if (params.filter_value !== undefined && params.filter === undefined) {
              return err('parameter "filter" is required when "filter_value" is provided');
            }
            return ok(undefined);
          },
          buildRequest: () => {
            buildRequestCalled = true;
            return { method: 'GET', url: 'https://paired.gov/items' };
          },
          responseSchema: z.object({ items: z.array(z.object({ id: z.string() })) }),
          extractResult: (parsed) => ({ data: parsed.items, meta: { hasMore: false } }),
        }),
      ],
    };

    const built = buildCatalog([source]);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const missingValue = prepareQuery(
      built.value,
      { source: 'paired-agency', endpoint: 'items', params: { filter: 'agency' } },
      () => {
        readEnvCalled = true;
        return undefined;
      },
    );
    expect(missingValue).toEqual({
      ok: false,
      error: { kind: 'validation', message: 'parameter "filter_value" is required when "filter" is provided' },
    });
    expect(readEnvCalled).toBe(false);
    expect(buildRequestCalled).toBe(false);

    const validPair = prepareQuery(
      built.value,
      { source: 'paired-agency', endpoint: 'items', params: { filter: 'agency', filter_value: 'NASA' } },
      () => 'secret-token',
    );
    expect(validPair.ok).toBe(true);
    expect(buildRequestCalled).toBe(true);
  });

  it('preserves meta.nextStep across stripContinuation while clearing continuation cursor (D32, D36)', () => {
    const stripped = stripContinuation({
      hasMore: true,
      next: { kind: 'page' as const, page: 2 },
      totalCount: 10,
      totalPages: 5,
      truncated: true,
      verifyUrl: 'https://agency.gov/filings?page=1',
      nextStep: 'Widen your agency filter and retry.',
    });
    expect(stripped).toEqual({
      hasMore: false,
      totalCount: 10,
      totalPages: 5,
      verifyUrl: 'https://agency.gov/filings?page=1',
      nextStep: 'Widen your agency filter and retry.',
    });
  });
});
