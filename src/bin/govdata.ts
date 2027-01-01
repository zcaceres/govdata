#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { defaultCatalog, defaultDataSources } from '../catalog.ts';
import { formatCliError } from '../cli/queries.ts';
import { runCli } from '../cli/runner.ts';
import { createFetchHttp } from '../integrations/http/fetch.ts';

const packageJsonSchema = z.object({
  version: z.string().min(1),
});

/** Reads and validates the package SemVer version from package.json without casts. */
export const readPackageVersion = (packageJsonUrl: URL = new URL('../../package.json', import.meta.url)): string => {
  const raw = readFileSync(packageJsonUrl, 'utf8');
  const parsed = packageJsonSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error('invalid package.json version');
  }
  return parsed.data.version;
};

const collectConfiguredEnvSecrets = (): readonly string[] => {
  const secrets: string[] = [];
  for (const source of defaultDataSources) {
    if (source.auth.kind === 'none') continue;
    const raw = process.env[source.auth.envVar];
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed === '') continue;
    secrets.push(trimmed);
    if (raw !== trimmed) secrets.push(raw);
  }
  return secrets;
};

const isMainModule = (): boolean => {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(entry) === fileURLToPath(import.meta.url);
  }
};

const main = async (): Promise<void> => {
  const version = readPackageVersion();
  const outcome = await runCli(process.argv.slice(2), defaultCatalog, {
    version,
    secrets: collectConfiguredEnvSecrets(),
    fetchHttp: createFetchHttp(),
    readEnv: (key) => process.env[key],
  });
  if (outcome.stdout.length > 0) {
    process.stdout.write(outcome.stdout);
  }
  if (outcome.stderr.length > 0) {
    process.stderr.write(outcome.stderr);
  }
  process.exitCode = outcome.exitCode;
};

if (isMainModule()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(formatCliError(`internal error: ${message}`, { secrets: collectConfiguredEnvSecrets() }));
    process.exitCode = 3;
  });
}
