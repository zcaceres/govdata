import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

export const httpSourceCommand: Command = {
  kind: 'world',
  usage:
    'http-source set-env <key> <val> | clear-env <key> | next-malformed-json | next-schema-drift | next-status <code> <msg> | next-429 <secs|none> [daily] | next-5xx <status> <count> | next-timeout | next-network-error <msg> | next-empty-trailing-page | fail-on-call <n> <status> <msg> | inject-collision <alias>',
  summary: 'control mock HTTP Data Source environment, responses, retries, and faults',
  run: async ([sub, ...rest], world) => {
    switch (sub) {
      case 'set-env': {
        const [key, ...valueParts] = rest;
        const value = valueParts.join(' ');
        if (key === undefined || key === '' || value === '') {
          return err('usage: http-source set-env <key> <value>');
        }
        world.httpSource.setEnv(key, value);
        return ok([`env ${key} set`]);
      }
      case 'clear-env': {
        const [key] = rest;
        if (key === undefined || key === '') {
          return err('usage: http-source clear-env <key>');
        }
        world.httpSource.clearEnv(key);
        return ok([`env ${key} cleared`]);
      }
      case 'next-malformed-json':
        world.httpSource.nextMalformedJson();
        return ok(['next http-source response will return malformed JSON']);
      case 'next-schema-drift':
        world.httpSource.nextSchemaDrift();
        return ok(['next http-source response will violate the endpoint schema']);
      case 'next-status': {
        const [statusRaw, ...messageParts] = rest;
        const status = Number(statusRaw);
        if (statusRaw === undefined || !Number.isInteger(status) || status < 100 || status > 599) {
          return err(`invalid HTTP status: "${statusRaw ?? ''}"`);
        }
        const message = messageParts.join(' ');
        world.httpSource.nextStatus(status, message);
        return ok([`next http-source response will fail with HTTP ${status}`]);
      }
      case 'next-429': {
        const [retryAfterRaw, mode] = rest;
        if (retryAfterRaw === undefined) {
          return err('usage: http-source next-429 <seconds|none> [daily]');
        }
        const daily = mode === 'daily';
        if (mode !== undefined && !daily) {
          return err('usage: http-source next-429 <seconds|none> [daily]');
        }
        if (retryAfterRaw === 'none') {
          world.httpSource.next429(undefined, daily);
          return ok([daily ? 'queued HTTP 429 (daily quota exhausted)' : 'queued HTTP 429 (Retry-After: none)']);
        }
        const seconds = Number(retryAfterRaw);
        if (!/^\d+$/.test(retryAfterRaw) || !Number.isInteger(seconds) || seconds < 0) {
          return err(`invalid Retry-After seconds: "${retryAfterRaw}"`);
        }
        world.httpSource.next429(seconds, daily);
        return ok([daily ? 'queued HTTP 429 (daily quota exhausted)' : `queued HTTP 429 (Retry-After: ${seconds})`]);
      }
      case 'next-5xx': {
        const [statusRaw, countRaw] = rest;
        const status = Number(statusRaw);
        const count = Number(countRaw);
        if (
          statusRaw === undefined ||
          countRaw === undefined ||
          !Number.isInteger(status) ||
          status < 500 ||
          status > 599 ||
          !Number.isInteger(count) ||
          count < 1
        ) {
          return err('usage: http-source next-5xx <500-599> <count>');
        }
        world.httpSource.next5xx(status, count);
        return ok([`queued ${count} HTTP ${status} responses`]);
      }
      case 'next-timeout':
        world.httpSource.nextTimeout();
        return ok(['queued timeout failure']);
      case 'next-network-error': {
        const message = rest.join(' ');
        if (message === '') return err('usage: http-source next-network-error <message>');
        world.httpSource.nextNetworkError(message);
        return ok(['queued network failure']);
      }
      case 'next-empty-trailing-page':
        world.httpSource.nextEmptyTrailingPage();
        return ok(['next paginated sequence will include an empty trailing page']);
      case 'fail-on-call': {
        const [callRaw, statusRaw, ...messageParts] = rest;
        const callNumber = Number(callRaw);
        const status = Number(statusRaw);
        const message = messageParts.join(' ');
        if (
          callRaw === undefined ||
          statusRaw === undefined ||
          !/^\d+$/.test(callRaw) ||
          !Number.isInteger(callNumber) ||
          callNumber < 1 ||
          !Number.isInteger(status) ||
          status < 100 ||
          status > 599 ||
          message === ''
        ) {
          return err('usage: http-source fail-on-call <n> <status> <message>');
        }
        world.httpSource.failOnCall(callNumber, status, message);
        return ok([`call ${callNumber} will fail with HTTP ${status}`]);
      }
      case 'inject-collision': {
        const [alias] = rest;
        if (alias === undefined || alias === '') {
          return err('usage: http-source inject-collision <alias>');
        }
        world.httpSource.injectCollision(alias);
        return ok([`next catalog build will collide on "${alias}"`]);
      }
      default:
        return err(`usage: ${httpSourceCommand.usage}`);
    }
  },
};
