# doge: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- **DOGE API OpenAPI 3.1 Specification (`0.0.2-beta`):** `https://api.doge.gov/openapi.json` (fetched live on
  2026-12-30 alongside live sample responses from `/savings/grants`, `/savings/contracts`, `/savings/leases`,
  `/payments`, and `/payments/statistics`).
- [Legacy doge-api reference](../../../legacy/packages/doge-api/): Directional reference only (not authoritative;
  superseded where live OpenAPI bounds and real responses differ).

## Shape

`doge` is the first real government Data Source registered statically in `govdata`'s Source Catalog on top of
`src/query`. Callers (`Library Consumer`, `CLI User`, or `AI Agent`) discover `doge` and its five unauthenticated GET
Endpoints (`grants`, `contracts`, `leases`, `payments`, and `statistics`) via `list sources` and `inspect endpoint`,
then execute `query`, `paginate`, and `format` through the exact same pure validation, retry, pagination, provenance,
and formatting core built in `query-core`.

The DOGE integration adapter (`src/integrations/doge/`) owns the pure DOGE `DataSource` definition (OpenAPI-verified
parameter schemas, cross-parameter paired filter validation on `payments`, strict response-envelope Zod schemas with
defensive nullability on beta record fields, normalized `Page Info` extraction, `meta.verifyUrl` and per-row
`verify_url` mapping, and dedicated structured formatters for `statistics`), real-response contract fixtures, a
contract-validating in-memory DOGE mock for offline harness and unit tests, and the ergonomic typed `doge` library
facade (`D12`). A shared real `fetch`-based `FetchHttp` adapter (`src/integrations/http/fetch.ts`) powers both library
callers and the opt-in live verification probe (`D4`, `I6`) used by `Maintainer` during `/dd-verify`.

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). `doge` plugs into the existing `src/query` bounded
context as a static `DataSource` integration without creating cross-context imports.

| Context / Integration | Nouns | Verbs | Queries | Harness commands |
|---|---|---|---|---|
| `src/query` | `Endpoint` (optional pure `validateParams` hook for cross-parameter rules) | `prepareQuery` (runs optional cross-parameter validation before HTTP fetch) | *(unchanged)* | `list-sources`, `inspect-endpoint doge [endpoint]`, `query doge <endpoint> [k=v ...]`, `paginate <all\|pages> doge <endpoint> [--max-pages=<n>] [k=v ...]`, `format <format>` |
| `src/integrations/doge` | `DogeGrant`, `DogeContract`, `DogeLease`, `DogePayment`, `DogeStatistics`, `dogeSource`, typed `DogeClient` facade | `createDoge` / `doge` typed facade methods delegating to `inspectEndpoint`, `executeQuery`, `paginatePages`, `collectPages` | `formatDogeStatisticsMarkdown`, `formatDogeStatisticsCsv`, `formatDogeStatisticsSummary` | *(uses the unified `src/query` domain commands above)* |
| `src/integrations/http` | `FetchHttp` adapter (`createFetchHttp`) | *(port implementation)* | *(none)* | *(used by library callers and the opt-in live probe)* |

## External systems

Every external system this journey interacts with is mocked in its integration module (see `AGENTS.md`), with world
commands to drive normal and failure behavior.

| System | What we need from it | World commands |
|---|---|---|
| clock | Deterministic current time and simulated backoff waits for retries | `clock advance <duration>`, `clock set <time>` |
| doge (DOGE API, `https://api.doge.gov`) | Real-response fixture-backed GET endpoints (`/savings/grants`, `/savings/contracts`, `/savings/leases`, `/payments`, `/payments/statistics`), OpenAPI request/response contract validation, and fault injection | `doge next-status <code> <msg>`, `doge next-429 <secs\|none>`, `doge next-5xx <status> <count>`, `doge next-timeout`, `doge next-network-error <msg>`, `doge next-malformed-json`, `doge next-schema-drift`, `doge next-null-fields`, `doge next-empty-trailing-page` |

## Slices

Each slice delivers one capability wired through every layer (harness commands, verbs, ports, and mocks) with an
executable scenario. The first slice is a minimal end-to-end path a user would recognize; each subsequent slice adds
one capability from unmet criteria or findings from running the journey. Active slices carry a temporary spec while in
progress, and every slice has a scenario in `scenarios/doge/`.

### Done

1. **Savings endpoints and contract fixtures:** Registered `doge` in the Source Catalog with `grants`, `contracts`, and
   `leases`, captured real-response contract fixtures, wired a contract-validating DOGE mock and `doge` world commands
   in the harness, enforced live OpenAPI bounds (`per_page` 1–500, safe integer `page >= 1`, sort enums), mapped
   normalized `Page Info`, attached `meta.verifyUrl` and per-row `verify_url` from valid `grants.link` /
   `contracts.fpds_link`, accepted null beta fields defensively, and verified upstream error, retry, and drift handling.
   Covers DG-1 to DG-7 (for savings endpoints).
   ([runbook](runbook.md), `scenarios/doge/01-savings-endpoints.txt`)
2. **Payments and structured statistics:** Extended `Endpoint` in `src/query` with optional pure cross-parameter
   validation (`validateParams`), registered `doge.payments` (with `filter` enum, paired `filter`/`filter_value` and
   whitespace-only local refusal, and `meta.verifyUrl` without fabricated per-row `verify_url`) and `doge.statistics`
   (upfront pagination refusal per `D21`, nested payload, and dedicated Markdown, CSV, and summary renderers per `D28`),
   and added real-response contract fixtures and mock coverage. Covers DG-1, DG-2, and DG-8 to DG-11.
   ([runbook](runbook.md), `scenarios/doge/02-payments-and-statistics.txt`)
3. **Shared fetch HTTP adapter, typed DOGE facade, and live probe:** Implemented the reusable Node 22+ / Bun
   `createFetchHttp` adapter (`src/integrations/http/fetch.ts` with safe timeout validation and transport error
   mapping), exported the ergonomic typed `doge` library facade (`src/integrations/doge/facade.ts`, `src/index.ts`,
   `src/doge.ts`) with exact validation and pagination parity (`D12`), added DOGE transport fault controls to the mock
   and harness, and shipped the opt-in live probe (`bun run probe:doge`) verified live against `https://api.doge.gov`
   (`D4`, `I6`). Covers DG-12 and DG-13.
   ([runbook](runbook.md), `scenarios/doge/03-facade-http-and-live-probe.txt`)

### Next

*(None — all planned slices for `doge` are `Done`.)*

## Deferred

- Unified `govdata` CLI flag exposure and `govdata-mcp` progressive-discovery tool wiring for `doge` (handled uniformly
  across all registered Data Sources in the planned `unified-cli` and `mcp-server` journeys).
- Shared disk caching for read-only DOGE API responses (handled in the planned `caching` journey per `D23`).
