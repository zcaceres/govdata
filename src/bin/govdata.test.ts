import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { defaultCatalog, defaultDataSources } from '../catalog.ts';
import { listSources } from '../query/queries.ts';
import { readPackageVersion } from './govdata.ts';

const execFileAsync = promisify(execFile);
const binPath = fileURLToPath(new URL('./govdata.ts', import.meta.url));

type BinResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

const runGovdataBin = async (args: readonly string[]): Promise<BinResult> => {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', binPath, ...args],
      { encoding: 'utf8' },
    );
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'number' ? error.code : 1;
    const stdout =
      typeof error === 'object' && error !== null && 'stdout' in error && typeof error.stdout === 'string'
        ? error.stdout
        : '';
    const stderr =
      typeof error === 'object' && error !== null && 'stderr' in error && typeof error.stderr === 'string'
        ? error.stderr
        : '';
    return { exitCode: code, stdout, stderr };
  }
};

describe('defaultCatalog and runnable govdata executable (UC-13, D1, D9, D20, D34)', () => {
  it('registers doge statically in defaultCatalog without collisions', () => {
    expect(defaultDataSources.length).toBeGreaterThanOrEqual(1);
    const summaries = listSources(defaultCatalog);
    const doge = summaries.find((s) => s.name === 'doge');
    expect(doge).toEqual({
      name: 'doge',
      aliases: [],
      auth: { kind: 'none' },
      endpointCount: 5,
    });
  });

  it('reads package SemVer version cleanly without casts', () => {
    expect(readPackageVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('executes --version, --help --json, and endpoint --help offline with exit 0', async () => {
    const ver = await runGovdataBin(['--version']);
    expect(ver.exitCode).toBe(0);
    expect(ver.stderr).toBe('');
    expect(ver.stdout.trim()).toBe(readPackageVersion());

    const topJson = await runGovdataBin(['--help', '--json']);
    expect(topJson.exitCode).toBe(0);
    expect(topJson.stderr).toBe('');
    const parsedTop = JSON.parse(topJson.stdout);
    expect(parsedTop.name).toBe('govdata');
    expect(parsedTop.version).toBe(readPackageVersion());
    expect(parsedTop.sources.some((s: { name: string }) => s.name === 'doge')).toBe(true);

    const epHelp = await runGovdataBin(['doge', 'grants', '--help']);
    expect(epHelp.exitCode).toBe(0);
    expect(epHelp.stderr).toBe('');
    expect(epHelp.stdout).toContain('Usage: govdata doge grants [--param value ...]');
    expect(epHelp.stdout).toContain('Pagination: page (via --page)');
  });

  it('writes typo suggestions and upfront non-paginated refusals to stderr with exit 1 and empty stdout', async () => {
    const typo = await runGovdataBin(['dog']);
    expect(typo.exitCode).toBe(1);
    expect(typo.stdout).toBe('');
    expect(typo.stderr).toContain('Error: unknown data source "dog".');
    expect(typo.stderr).toContain('Did you mean "doge"?');
    expect(typo.stderr).toContain("Next step: Run 'govdata --help' to list available data sources.");

    const nonPaged = await runGovdataBin(['doge', 'statistics', '--all']);
    expect(nonPaged.exitCode).toBe(1);
    expect(nonPaged.stdout).toBe('');
    expect(nonPaged.stderr).toContain('Error: endpoint "doge.statistics" does not support pagination');
  });
});
