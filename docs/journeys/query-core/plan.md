# query-core: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy govdata-core reference](../../../legacy/packages/govdata-core/src/): Directional reference for prior plugin,
  HTTP, pagination, error, and formatting abstractions (not authoritative).

## Shape

A caller (`Library Consumer`, `CLI User`, or `AI Agent`) interacts with `govdata`'s core query layer through statically
registered Data Sources in the Source Catalog. Callers first `list sources` or `inspect endpoint` (by canonical name or
alias) using metadata derived directly from each Endpoint's validation schema. When a caller submits a `Query`, the
pure core validates all parameters strictly (preserving raw leading-zero strings and rejecting unknown or disallowed
empty-string inputs), checks credential requirements, delegates HTTP execution to the `http-source` port (handling
bounded retries, `Retry-After` ceilings, timeouts, and secret redaction), validates the upstream response against the
Endpoint's response schema, and returns a canonical `Query Result` with normalized `Page Info` that callers can
`paginate` or `format` as JSON, Markdown, CSV, or summary text.

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). Stored nouns map to types in each context's nouns
module, verbs map to functions in its verbs module, derived nouns map to functions in its queries module, and each verb
or query gets a matching harness command.

| Context | Nouns | Verbs | Queries | Harness commands |
|---|---|---|---|---|
| `src/query` | `DataSource`, `Endpoint`, `Query`, `QueryResult`, `PageInfo`, `SourceCatalog` | `inspectEndpoint`, `executeQuery` (`query`), `paginatePages` / `collectPages` (`paginate`) | `listSources`, `formatResult` | `list-sources`, `inspect-endpoint <source> [endpoint]`, `query <source> <endpoint> [k=v ...]`, `paginate <all\|pages> <source> <endpoint> [--max-pages=<n>] [k=v ...]`, `format <format>` |

Note: Pure core step helpers in `src/query/verbs.ts` (`buildCatalog`, `prepareQuery`, `planRetry`, `completeQuery`,
`validateMaxPages`, `advancePagination`) back the imperative shell (`src/query/executor.ts` for library callers,
including `mapTransportFailure`, and `cli/commands/query.ts` for the harness) wired with the `http-source`, `env`,
`clock`, and `sleep` ports.

## External systems

Every external system this journey interacts with is mocked in its integration module (see `AGENTS.md`), with world
commands to drive normal and failure behavior.

| System | What we need from it | World commands |
|---|---|---|
| clock | Deterministic current time and simulated backoff waits | `clock advance <duration>`, `clock set <time>` |
| http-source | Fixture-backed HTTP Data Source responses, pagination modes, auth checks, and failure injection | `http-source next-malformed-json`, `http-source next-schema-drift`, `http-source next-status <status> <message>`, `http-source inject-collision <alias>`, `http-source set-env <key> <value>`, `http-source clear-env <key>`, `http-source next-429 <retry-after\|none> [daily]`, `http-source next-5xx <status> <count>`, `http-source next-timeout`, `http-source next-network-error <message>`, `http-source next-empty-trailing-page`, `http-source fail-on-call <n> <status> <message>` |

## Slices

Each slice delivers one capability wired through every layer (harness commands, verbs, ports, and mocks) with an
executable scenario. The first slice is a minimal end-to-end path a user would recognize; each subsequent slice adds
one capability from unmet criteria or findings from running the journey. Active slices carry a temporary spec while in
progress, and every slice has a scenario in `scenarios/query-core/`.

### Done

1. **Catalog discovery and basic query:** Static Source Catalog registration with alias resolution and collision
   rejection, `list sources`, `inspect endpoint`, strict single-schema `Query` validation (leading zeros preserved,
   unknown parameters including prototype keys and empty strings rejected), fixture-backed fetch with upstream
   schema-drift detection, and canonical JSON `Query Result`. Covers QC-1 to QC-6 and QC-9.
   ([runbook](runbook.md), `scenarios/query-core/01-catalog-and-query.txt`)
2. **Errors, redacted credentials, and bounded retries:** Required and optional env-var credentials (rejecting blank
   or whitespace-only values), mandatory raw and URL-encoded secret redaction across every error category, 30-second
   timeout and network transport errors, bounded `1s → 2s → 4s` retries on HTTP 429 and transient 5xx, 60-second
   `Retry-After` ceiling (strict integer seconds and IMF-fixdate HTTP-date parsing), and immediate daily-quota failure
   preserving `retryAfterMs`. Covers QC-7, QC-8, and QC-10.
   ([runbook](runbook.md), `scenarios/query-core/02-errors-auth-and-retries.txt`)
3. **Normalized pagination:** Page-based, offset-based, `hasNext`-based, and cursor-based `Page Info` without
   fabricated totals, upfront refusal of non-paginated Endpoints (`D21`), safe-integer `maxPages` validation, empty
   trailing-page stop-before-yield, lazy `.pages()` iteration, and bounded `.all()` collection with `truncated: true`,
   preserved continuation cursor, and mid-stream error propagation. Covers QC-11 and QC-12.
   ([runbook](runbook.md), `scenarios/query-core/03-normalized-pagination.txt`)
4. **Output formatters:** `format` rendering canonical JSON, Markdown (full column union, backslash-parity pipe and
   newline escaping), RFC 4180 CSV, summary text, empty-result (`[]`, `{}`, `null`) and null-cell rendering, and
   dedicated structured renderers for nested or non-tabular results without `[object Object]`. Covers QC-13 and QC-14.
   ([runbook](runbook.md), `scenarios/query-core/04-output-formatters.txt`)
5. **Provenance URLs (`verify_url`):** Optional per-row `verify_url` preservation across JSON, Markdown, and CSV,
   optional query-level `meta.verifyUrl` forwarded via `ResponseContext` and preserved across pagination, and strict
   omission of malformed, non-HTTP(S), control-char, credential-bearing, or secret-bearing links alongside hardened
   multi-encoding secret redaction (`I3`, `D22`). Covers QC-15.
   ([runbook](runbook.md), `scenarios/query-core/05-provenance-urls.txt`)

### Next

*(None — all planned slices for `query-core` are `Done`.)*

## Deferred

None within `query-core` itself; real government API adapters (`doge`, `cpsc`, `federal-register`, `bls`, `dol`,
`usaspending`), the unified CLI entrypoint (`unified-cli`), the MCP server (`mcp-server`), and the local SQLite
Reference Dataset adapter (`naics`) are tracked as separate planned journeys in `REQUIREMENTS.md`.
