# unified-cli: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy CLI specification](../../../legacy/CLI-SPEC.md): Directional reference for three-level help, long-flag style,
  stream separation, semantic exit codes, and typo suggestions (superseded where `REQUIREMENTS.md` sets different rules
  such as `D1`, `D6`, `D15`, `D29`–`D36`).
- Sibling CLI conventions (`gtasks-mcp` `D29` and `markdownify-mcp` `D58`): Confirmed plain-text redacted `stderr`
  errors with empty `stdout` even in JSON output mode (`D35`).

## Shape

`unified-cli` exposes every statically registered Data Source in `govdata`'s Source Catalog through one uniform
flag-only CLI surface (`src/cli/`) and runnable executable (`src/bin/govdata.ts`), built directly on top of `src/query`
without duplicating parameter schemas, validation, retries, pagination, or output rendering.

A `CLI User` or `AI Agent` invokes `govdata` with `--version`, bare or three-level `--help` / `--help --json`, or
`<source> <endpoint> [--param value ...]` plus global flags (`--format`, `--json`, `--all`, `--max-pages`, `--quiet`).
Pure functions in `src/cli/` parse raw argv tokens without guessing types, resolve `--kebab-case` and `--snake_case`
parameter flags, render schema-derived human and JSON help from `listSources` and `inspectEndpoint`, compute typo
suggestions, build CLI-specific `nextStep` recovery hints, and map normalized `QueryError` kinds to semantic exit codes
(`0`, `1`, `2`, `3`). The thin imperative shell (`runCli`) orchestrates `executeQuery` or `collectPages`, formats
results with `formatResult`, writes clean data/help/version to `stdout` and redacted plain-text errors or advisory
empty-result hints to `stderr`, and catches unexpected throws as exit code `3`.

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). `src/query` remains strictly pure with zero outward
imports; `src/cli` is a delivery surface importing inward from `src/query` and `src/shared`, while `src/catalog.ts` and
`src/bin/govdata.ts` act as the static composition root.

| Context / Surface | Nouns | Verbs | Queries | Harness commands |
|---|---|---|---|---|
| `src/query` | `EndpointInspection` (adds optional `pagination`), `QueryError` & `QueryResultMeta` (adds optional `nextStep`), `ResultFormatters` (adds optional `isEmpty`) | `inspectEndpoint` (surfaces `pagination`) | *(unchanged)* | *(existing `src/query` commands unchanged)* |
| `src/cli` | `CliCommand`, `CliParseError`, `CliOutcome`, `CliExitCode`, `TopHelpJson`, `SourceHelpJson`, `EndpointHelpJson` | `parseCliArgs`, `resolveCliFlags`, `runCli` (shell) | `isEmptyQueryResult`, `mapErrorToExitCode`, `buildCliErrorNextStep`, `buildEmptyResultNextStep`, `formatCliError`, `suggestClosest`, `renderTopHelp`, `renderSourceHelp`, `renderEndpointHelp`, `renderTopHelpJson`, `renderSourceHelpJson`, `renderEndpointHelpJson` | `govdata [args ...]` |
| `src/catalog.ts` & `src/bin/govdata.ts` | `defaultDataSources`, `defaultCatalog` | Runnable `govdata` CLI binary wiring `runCli` to `defaultCatalog`, `createFetchHttp`, and `process.env` | *(none)* | *(verified directly via CLI and runbook)* |

## External systems

Every external system this journey interacts with is mocked in its integration module (see `AGENTS.md`), with world
commands to drive normal and failure behavior.

| System | What we need from it | World commands |
|---|---|---|
| clock | Deterministic time and retry backoff during CLI query execution | `clock advance <duration>`, `clock set <time>` |
| http-source | Mocked multi-source catalog (aliases, required auth, pagination, sparse/nested/empty responses, and fault injection) | `http-source set-env <key> <val>`, `http-source clear-env <key>`, `http-source next-status <code> <msg>`, `http-source next-429 <secs\|none>`, `http-source next-5xx <status> <count>`, `http-source next-timeout`, `http-source next-network-error <msg>`, `http-source next-malformed-json`, `http-source next-schema-drift`, `http-source next-empty-trailing-page`, `http-source fail-on-call <n> <status> <msg>` |
| doge (DOGE API, `https://api.doge.gov`) | Real registered Data Source exercised through the CLI in offline scenarios and live binary verification | `doge next-status <code> <msg>`, `doge next-429 <secs\|none>`, `doge next-5xx <status> <count>`, `doge next-timeout`, `doge next-network-error <msg>`, `doge next-malformed-json`, `doge next-schema-drift`, `doge next-null-fields`, `doge next-empty-trailing-page` |

## Slices

Each slice delivers one capability wired through every layer (harness commands, verbs, ports, and mocks) with an
executable scenario. The first slice is a minimal end-to-end path a user would recognize; each subsequent slice adds
one capability from unmet criteria or findings from running the journey. Active slices carry a temporary spec while in
progress, and every slice has a scenario in `scenarios/unified-cli/`.

### Done

1. **Discovery, help, and version:** Implemented pure CLI argument parsing (`parseCliArgs`), `EndpointInspection.pagination`,
   progressive three-level human `--help` and machine-readable `--help --json` (including alias resolution), bare
   `govdata` / `govdata <source>` help, `--version`, bounded Levenshtein `"Did you mean?"` typo suggestions (matching
   canonical names and registered aliases), redacted plain-text `stderr` formatting with `Next step:` hints,
   unexpected-error exit code `3`, and the `govdata` harness command. Covers UC-1 to UC-4, UC-6 (syntax refusals), and
   UC-12 (discovery errors and exit 3).
   ([runbook](runbook.md), `scenarios/unified-cli/01-discovery-and-help.txt`)
2. **Flag-only query execution, formatting, and error recovery:** Added optional `nextStep` on `QueryError` and
   `QueryResultMeta` plus `ResultFormatters.isEmpty` (wired on `doge.statistics`), implemented schema-driven
   `resolveCliFlags` (`--kebab-case`/`--snake_case`, `--flag=value`, leading-zero preservation, bare booleans, mixed
   repeated + comma-separated list splitting, and strict unknown/duplicate/pre-positional flag refusals),
   `isEmptyQueryResult`, `mapErrorToExitCode`, and `buildCliErrorNextStep`, and wired single-page `runCli` execution
   with `--format json|markdown|csv|summary`, `--json`, `--quiet`, empty-result `meta.nextStep` / advisory `stderr`,
   secret redaction (`I3`), and semantic exit codes `0`/`1`/`2`/`3`. Covers UC-5 to UC-10 and UC-12.
   ([runbook](runbook.md), `scenarios/unified-cli/02-query-and-formatting.txt`)
3. **Opt-in pagination and runnable `govdata` executable:** Wired `--all` and `--max-pages <n>` through `collectPages`
   in `runCli` (supporting bounded collection with truncation metadata without fabricated totals per `I4`, empty
   trailing and first pages, mid-stream failure exit code `2`, and upfront non-paginated refusal exit code `1` per
   `D21`), added static catalog composition (`src/catalog.ts`) and the runnable `govdata` CLI binary
   (`src/bin/govdata.ts`, `package.json` `bin` and `govdata` script), verified offline on Node 22 and Bun and live
   against `https://api.doge.gov`. Covers UC-11 and UC-13.
   ([runbook](runbook.md), `scenarios/unified-cli/03-pagination-and-bin.txt`)

### Next

*(None — all planned slices for `unified-cli` are `Done`.)*

## Deferred

- Universal client-side `--fields` column projection and global `--limit` row capping across Data Sources (waits on
  `U9`).
- Single-letter short flags, interactive prompts, shell completions, and man pages (out of scope per `D3`, `D11`,
  `D30`).
