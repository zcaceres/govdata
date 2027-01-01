import type { Command } from '../command.ts';
import { govdataCommand } from './cli.ts';
import { clock } from './clock.ts';
import { dogeCommand } from './doge.ts';
import { httpSourceCommand } from './http-source.ts';
import { formatCommand, inspectEndpointCommand, listSourcesCommand, paginateCommand, queryCommand } from './query.ts';

/**
 * Every harness command, by the name you type. Each context's domain commands live in `./<context>.ts`, and each
 * external system's world commands in `./<system>.ts`. `help` and `reset` belong to the session.
 */
export const commands: Readonly<Record<string, Command>> = {
  'list-sources': listSourcesCommand,
  'inspect-endpoint': inspectEndpointCommand,
  query: queryCommand,
  paginate: paginateCommand,
  format: formatCommand,
  govdata: govdataCommand,
  clock,
  'http-source': httpSourceCommand,
  doge: dogeCommand,
};
