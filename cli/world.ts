import { type ClockMock, createClockMock } from '../src/integrations/clock/mock.ts';
import { createHttpSourceMock, type HttpSourceMock } from '../src/integrations/http-source/mock.ts';
import type { QueryResult, ResultFormatters } from '../src/query/nouns.ts';

export type StoredResult = {
  readonly result: QueryResult<unknown>;
  readonly formatters?: ResultFormatters;
};

/**
 * The outside world, as the harness plays it: one in-memory mock per external system, each in
 * `src/integrations/<system>/mock.ts`, starting from its fixtures. A mock implements the ports the contexts declare and
 * adds the controls that world commands drive (`clock advance 14d`, `http-source next-malformed-json`). Contexts never
 * see the world; a command hands each verb or query only the ports and payloads it needs.
 */
export type World = {
  readonly clock: ClockMock;
  readonly httpSource: HttpSourceMock;
  lastResult?: StoredResult;
};

export const createWorld = (): World => ({
  clock: createClockMock(),
  httpSource: createHttpSourceMock(),
});
