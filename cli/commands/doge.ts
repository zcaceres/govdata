import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

export const dogeCommand: Command = {
  kind: 'world',
  usage:
    'doge next-status <code> <msg> | next-429 <secs|none> | next-5xx <status> <count> | next-timeout | next-network-error <msg> | next-malformed-json | next-schema-drift | next-null-fields | next-empty-trailing-page',
  summary: 'control mock DOGE API responses, beta null fields, and fault injection',
  run: async ([sub, ...rest], world) => {
    switch (sub) {
      case 'next-status': {
        const [statusRaw, ...messageParts] = rest;
        const status = Number(statusRaw);
        const message = messageParts.join(' ');
        if (
          statusRaw === undefined ||
          !/^\d+$/.test(statusRaw) ||
          !Number.isInteger(status) ||
          status < 100 ||
          status > 599 ||
          message === ''
        ) {
          return err('usage: doge next-status <100-599> <message>');
        }
        world.doge.nextStatus(status, message);
        return ok([`next doge response will fail with HTTP ${status}`]);
      }
      case 'next-429': {
        const [retryAfterRaw, ...extra] = rest;
        if (retryAfterRaw === undefined || extra.length > 0) {
          return err('usage: doge next-429 <seconds|none>');
        }
        if (retryAfterRaw === 'none') {
          world.doge.next429(undefined);
          return ok(['queued doge HTTP 429 (Retry-After: none)']);
        }
        const seconds = Number(retryAfterRaw);
        if (!/^\d+$/.test(retryAfterRaw) || !Number.isSafeInteger(seconds) || seconds < 0) {
          return err(`invalid Retry-After seconds: "${retryAfterRaw}"`);
        }
        world.doge.next429(seconds);
        return ok([`queued doge HTTP 429 (Retry-After: ${seconds})`]);
      }
      case 'next-5xx': {
        const [statusRaw, countRaw, ...extra] = rest;
        const status = Number(statusRaw);
        const count = Number(countRaw);
        if (
          statusRaw === undefined ||
          countRaw === undefined ||
          extra.length > 0 ||
          !/^\d+$/.test(statusRaw) ||
          !/^\d+$/.test(countRaw) ||
          !Number.isInteger(status) ||
          status < 500 ||
          status > 599 ||
          !Number.isInteger(count) ||
          count < 1
        ) {
          return err('usage: doge next-5xx <500-599> <count>');
        }
        world.doge.next5xx(status, count);
        return ok([`queued ${count} doge HTTP ${status} responses`]);
      }
      case 'next-timeout':
        if (rest.length > 0) return err('usage: doge next-timeout');
        world.doge.nextTimeout();
        return ok(['queued doge timeout failure']);
      case 'next-network-error': {
        const message = rest.join(' ');
        if (message === '') return err('usage: doge next-network-error <message>');
        world.doge.nextNetworkError(message);
        return ok(['queued doge network failure']);
      }
      case 'next-malformed-json':
        if (rest.length > 0) return err('usage: doge next-malformed-json');
        world.doge.nextMalformedJson();
        return ok(['next doge response will return malformed JSON']);
      case 'next-schema-drift':
        if (rest.length > 0) return err('usage: doge next-schema-drift');
        world.doge.nextSchemaDrift();
        return ok(['next doge response will violate the doge response schema']);
      case 'next-null-fields':
        if (rest.length > 0) return err('usage: doge next-null-fields');
        world.doge.nextNullFields();
        return ok(['next doge response will include null beta record fields']);
      case 'next-empty-trailing-page':
        if (rest.length > 0) return err('usage: doge next-empty-trailing-page');
        world.doge.nextEmptyTrailingPage();
        return ok(['next doge paginated sequence will include an empty trailing page']);
      default:
        return err(`usage: ${dogeCommand.usage}`);
    }
  },
};
