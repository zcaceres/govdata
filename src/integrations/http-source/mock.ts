import type { DataSource, HttpResponse } from '../../query/nouns.ts';
import type { FetchHttp, ReadEnv } from '../../query/ports.ts';
import { DataSourceName, err, ok } from '../../shared/types.ts';
import {
  filingFixtures,
  nestedProfileFixture,
  pagedAgencySource,
  pagedItemFixtures,
  reportAgencySource,
  sampleAgencySource,
  sampleRecordFixtures,
  secureAgencySource,
  secureReportFixtures,
  sparseRowFixtures,
} from './fixtures.ts';

type QueuedFault =
  | { readonly kind: 'malformed-json' }
  | { readonly kind: 'schema-drift' }
  | { readonly kind: 'status'; readonly status: number; readonly message: string }
  | { readonly kind: 'rate-limit'; readonly retryAfterSeconds?: number; readonly daily: boolean }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'network'; readonly message: string };

type CallTrap = {
  remainingBeforeFail: number;
  readonly status: number;
  readonly message: string;
};

export type HttpSourceMock = {
  readonly sources: () => readonly DataSource[];
  readonly fetchHttp: FetchHttp;
  readonly readEnv: ReadEnv;
  readonly setEnv: (key: string, value: string) => void;
  readonly clearEnv: (key: string) => void;
  readonly injectCollision: (identifier: string) => void;
  readonly nextMalformedJson: () => void;
  readonly nextSchemaDrift: () => void;
  readonly nextStatus: (status: number, message: string) => void;
  readonly next429: (retryAfterSeconds?: number, daily?: boolean) => void;
  readonly next5xx: (status: number, count: number) => void;
  readonly nextTimeout: () => void;
  readonly nextNetworkError: (message: string) => void;
  readonly nextEmptyTrailingPage: () => void;
  readonly failOnCall: (callNumber: number, status: number, message: string) => void;
};

const HTTP_5XX_MESSAGES: Readonly<Record<number, string>> = {
  500: 'Internal server error',
  502: 'Bad gateway',
  503: 'Service unavailable',
  504: 'Gateway timeout',
};

const toWireRecord = (record: (typeof sampleRecordFixtures)[number]) => ({
  code: record.code,
  title: record.title,
  status: record.status,
  active: record.active,
});

const serveFixture = (requestUrl: string, emptyTrailingArmed: { active: boolean }): HttpResponse => {
  const url = new URL(requestUrl);

  if (url.hostname === 'secure-agency.mock.gov' && url.pathname === '/reports') {
    return {
      status: 200,
      body: JSON.stringify({ items: secureReportFixtures, total: secureReportFixtures.length }),
    };
  }

  if (url.hostname === 'report-agency.mock.gov') {
    if (url.pathname === '/sparse_rows') {
      const empty = url.searchParams.get('empty') === 'true';
      const items = empty ? [] : sparseRowFixtures;
      return { status: 200, body: JSON.stringify({ items, total: items.length }) };
    }
    if (url.pathname === '/nested_profile') {
      return { status: 200, body: JSON.stringify(nestedProfileFixture) };
    }
    if (url.pathname === '/filings') {
      const includeUrls = url.searchParams.get('include_urls') !== 'false';
      const items = includeUrls
        ? filingFixtures
        : filingFixtures.map(({ id, title }) => ({
            id,
            title,
          }));
      return {
        status: 200,
        body: JSON.stringify({ items, total: items.length, include_urls: includeUrls }),
      };
    }
  }

  if (url.hostname === 'paged-agency.mock.gov') {
    if (url.pathname === '/by_page') {
      const page = Math.max(1, Number(url.searchParams.get('page') ?? '1'));
      const perPage = Math.max(1, Number(url.searchParams.get('per_page') ?? '2'));
      const start = (page - 1) * perPage;
      const items = pagedItemFixtures.slice(start, start + perPage);
      const totalPages = Math.ceil(pagedItemFixtures.length / perPage);
      const wasArmed = emptyTrailingArmed.active;
      if (items.length === 0 && emptyTrailingArmed.active) {
        emptyTrailingArmed.active = false;
      }
      return {
        status: 200,
        body: JSON.stringify({
          items,
          page,
          total_pages: wasArmed ? totalPages + 1 : totalPages,
          total_count: pagedItemFixtures.length,
        }),
      };
    }

    if (url.pathname === '/by_offset') {
      const offset = Math.max(0, Number(url.searchParams.get('offset') ?? '0'));
      const limit = Math.max(1, Number(url.searchParams.get('limit') ?? '2'));
      const items = pagedItemFixtures.slice(offset, offset + limit);
      const naturallyHasMore = offset + items.length < pagedItemFixtures.length;
      const hasMore = items.length === 0 ? false : naturallyHasMore || emptyTrailingArmed.active;
      if (items.length === 0 && emptyTrailingArmed.active) {
        emptyTrailingArmed.active = false;
      }
      return {
        status: 200,
        body: JSON.stringify({ items, offset, limit, has_more: hasMore }),
      };
    }

    if (url.pathname === '/by_has_next') {
      const page = Math.max(1, Number(url.searchParams.get('page') ?? '1'));
      const perPage = Math.max(1, Number(url.searchParams.get('per_page') ?? '2'));
      const start = (page - 1) * perPage;
      const items = pagedItemFixtures.slice(start, start + perPage);
      const naturallyHasNext = start + items.length < pagedItemFixtures.length;
      const hasNext = items.length === 0 ? false : naturallyHasNext || emptyTrailingArmed.active;
      if (items.length === 0 && emptyTrailingArmed.active) {
        emptyTrailingArmed.active = false;
      }
      return {
        status: 200,
        body: JSON.stringify({ items, page, has_next: hasNext }),
      };
    }
  }

  if (url.pathname === '/records') {
    const code = url.searchParams.get('code');
    const activeParam = url.searchParams.get('active');
    const statusParam = url.searchParams.get('status');
    const limitParam = url.searchParams.get('limit');
    const tags = url.searchParams.getAll('tag');

    const matched = sampleRecordFixtures.filter((record) => {
      if (code !== null && record.code !== code) return false;
      if (activeParam !== null && String(record.active) !== activeParam) return false;
      if (statusParam !== null && record.status !== statusParam) return false;
      if (tags.length > 0 && !tags.every((tag) => record.tags.includes(tag))) return false;
      return true;
    });

    const limit = limitParam !== null ? Number(limitParam) : matched.length;
    const items = matched.slice(0, limit).map(toWireRecord);
    return {
      status: 200,
      body: JSON.stringify({ items, total: matched.length }),
    };
  }

  if (url.pathname.startsWith('/records/')) {
    const id = decodeURIComponent(url.pathname.slice('/records/'.length));
    const found = sampleRecordFixtures.find((record) => record.id === id);
    if (found === undefined) {
      return { status: 404, body: JSON.stringify({ message: `Record "${id}" not found` }) };
    }
    return { status: 200, body: JSON.stringify({ item: toWireRecord(found) }) };
  }

  return { status: 404, body: JSON.stringify({ message: `Unknown path ${url.pathname}` }) };
};

export const createHttpSourceMock = (): HttpSourceMock => {
  let collisionIdentifier: string | undefined;
  const env = new Map<string, string>();
  const faultQueue: QueuedFault[] = [];
  const emptyTrailingArmed = { active: false };
  let callTrap: CallTrap | undefined;

  return {
    sources: () => {
      const base: readonly DataSource[] = [
        sampleAgencySource,
        secureAgencySource,
        pagedAgencySource,
        reportAgencySource,
      ];
      if (collisionIdentifier === undefined) return base;
      const collidingSource: DataSource = {
        name: DataSourceName('colliding-agency'),
        aliases: [collisionIdentifier],
        auth: { kind: 'none' },
        endpoints: [],
      };
      return [...base, collidingSource];
    },

    readEnv: (key) => env.get(key),

    setEnv: (key, value) => {
      env.set(key, value);
    },

    clearEnv: (key) => {
      env.delete(key);
    },

    injectCollision: (identifier) => {
      collisionIdentifier = identifier;
    },

    nextMalformedJson: () => {
      faultQueue.push({ kind: 'malformed-json' });
    },

    nextSchemaDrift: () => {
      faultQueue.push({ kind: 'schema-drift' });
    },

    nextStatus: (status, message) => {
      faultQueue.push({ kind: 'status', status, message });
    },

    next429: (retryAfterSeconds, daily = false) => {
      faultQueue.push({
        kind: 'rate-limit',
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        daily,
      });
    },

    next5xx: (status, count) => {
      const message = HTTP_5XX_MESSAGES[status] ?? `Upstream error ${status}`;
      for (let i = 0; i < count; i++) {
        faultQueue.push({ kind: 'status', status, message });
      }
    },

    nextTimeout: () => {
      faultQueue.push({ kind: 'timeout' });
    },

    nextNetworkError: (message) => {
      faultQueue.push({ kind: 'network', message });
    },

    nextEmptyTrailingPage: () => {
      emptyTrailingArmed.active = true;
    },

    failOnCall: (callNumber, status, message) => {
      callTrap = { remainingBeforeFail: callNumber - 1, status, message };
    },

    fetchHttp: async (request) => {
      if (callTrap !== undefined) {
        if (callTrap.remainingBeforeFail === 0) {
          const trapped = callTrap;
          callTrap = undefined;
          return ok({ status: trapped.status, body: JSON.stringify({ message: trapped.message }) });
        }
        callTrap.remainingBeforeFail--;
      }

      const fault = faultQueue.shift();

      if (fault !== undefined) {
        switch (fault.kind) {
          case 'malformed-json':
            return ok({ status: 200, body: '{not-valid-json' });
          case 'schema-drift':
            return ok({ status: 200, body: JSON.stringify({ drifted: true, records: 'unexpected' }) });
          case 'status': {
            const secret = request.headers?.['X-API-KEY'] ?? '';
            const renderedMessage = fault.message.split('{secret}').join(secret);
            return ok({ status: fault.status, body: JSON.stringify({ message: renderedMessage }) });
          }
          case 'rate-limit': {
            const message = fault.daily ? 'Daily request quota exceeded' : 'Too many requests';
            return ok({
              status: 429,
              body: JSON.stringify({ message }),
              ...(fault.retryAfterSeconds !== undefined
                ? { headers: { 'Retry-After': String(fault.retryAfterSeconds) } }
                : {}),
            });
          }
          case 'timeout':
            return err({ reason: 'timeout', message: 'request timed out' });
          case 'network':
            return err({ reason: 'network', message: fault.message });
          default:
            return fault satisfies never;
        }
      }

      return ok(serveFixture(request.url, emptyTrailingArmed));
    },
  };
};
