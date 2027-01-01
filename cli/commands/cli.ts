import { runCli } from '../../src/cli/runner.ts';
import { formatQueryError } from '../../src/query/nouns.ts';
import { buildCatalog } from '../../src/query/verbs.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const formatStreamLines = (prefix: 'stdout' | 'stderr', text: string): readonly string[] => {
  if (text === '') return [];
  const trimmedTrailing = text.endsWith('\n') ? text.slice(0, -1) : text;
  return trimmedTrailing.split('\n').map((line) => (line === '' ? `${prefix}:` : `${prefix}: ${line}`));
};

export const govdataCommand: Command = {
  kind: 'domain',
  usage: 'govdata [args ...]',
  summary: 'run the unified govdata CLI against the harness Source Catalog',
  run: async (args, world) => {
    const catalog = buildCatalog(world.sources());
    if (!catalog.ok) return err(formatQueryError(catalog.error));

    const outcome = await runCli(args, catalog.value, {
      version: '0.0.0',
      fetchHttp: world.fetchHttp,
      readEnv: world.httpSource.readEnv,
      now: world.clock.now,
      sleep: async (ms) => {
        world.clock.advance({ ms });
      },
    });
    return ok([
      `exit: ${outcome.exitCode}`,
      ...formatStreamLines('stdout', outcome.stdout),
      ...formatStreamLines('stderr', outcome.stderr),
    ]);
  },
};
