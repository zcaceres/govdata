import { type ClockMock, createClockMock } from '../src/integrations/clock/mock.ts';
import { createDogeMock, type DogeMock } from '../src/integrations/doge/mock.ts';
import { dogeSource } from '../src/integrations/doge/source.ts';
import { createHttpSourceMock, type HttpSourceMock } from '../src/integrations/http-source/mock.ts';
import type { DataSource, QueryResult, ResultFormatters } from '../src/query/nouns.ts';
import type { FetchHttp } from '../src/query/ports.ts';

export type StoredResult = {
  readonly result: QueryResult<unknown>;
  readonly formatters?: ResultFormatters;
};

/**
 * The outside world, as the harness plays it: one in-memory mock per external system, each in
 * `src/integrations/<system>/mock.ts`, starting from its fixtures. A mock implements the ports the contexts declare and
 * adds the controls that world commands drive (`clock advance 14d`, `http-source next-malformed-json`, `doge next-429 5`).
 * Contexts never see the world; a command hands each verb or query only the ports and payloads it needs.
 */
export type World = {
  readonly clock: ClockMock;
  readonly httpSource: HttpSourceMock;
  readonly doge: DogeMock;
  readonly sources: () => readonly DataSource[];
  readonly fetchHttp: FetchHttp;
  lastResult?: StoredResult;
};

export const createWorld = (): World => {
  const clock = createClockMock();
  const httpSource = createHttpSourceMock();
  const doge = createDogeMock();

  const fetchHttp: FetchHttp = async (request) => {
    const hostname = new URL(request.url).hostname;
    if (hostname === 'api.doge.gov') {
      return doge.fetchHttp(request);
    }
    return httpSource.fetchHttp(request);
  };

  return {
    clock,
    httpSource,
    doge,
    sources: () => [...httpSource.sources(), dogeSource],
    fetchHttp,
  };
};
