import type { Result } from '../shared/types.ts';
import type { HttpRequest, HttpResponse } from './nouns.ts';

export type TransportFailure = {
  readonly reason: 'timeout' | 'network';
  readonly message: string;
};

/** Executes a single read-only HTTP request against an external Data Source. */
export type FetchHttp = (request: HttpRequest) => Promise<Result<HttpResponse, TransportFailure>>;

/** Reads an environment variable by name without reading or writing files on disk. */
export type ReadEnv = (name: string) => string | undefined;

/** Waits for the specified delay in milliseconds before retrying. */
export type Sleep = (ms: number) => Promise<void>;

/** Returns the current deterministic time. */
export type Now = () => Date;
