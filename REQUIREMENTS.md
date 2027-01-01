# govdata Requirements

This document captures what is true across all of govdata: terminology, requirements, invariants (`I#`), decisions
(`D#`), and open questions (`U#`). Numbering is shared across all journeys, so each new decision, question, or invariant
takes the next available number regardless of which journey raised it. Everything here describes the current state of
the system; git commit history tracks how rules changed (`git log --grep D7`). Never reuse or renumber an id (when
`/dd-compact` removes resolved tombstones, a `Next ids` floor comment preserves monotonic numbering).

Each journey's user-visible behavior lives in its acceptance criteria, which reference the rules below:

- **query-core:** Library Consumers and callers discover registered Data Sources and Endpoints from the Source Catalog, validate Queries against a single schema, execute read-only HTTP fetches with bounded retries and normalized Page Info, and format canonical Query Results ([acceptance criteria](docs/journeys/query-core/acceptance-criteria.md)).
- **doge:** Users and agents query cancelled grants, contracts, leases, payments, and payment statistics from the DOGE API with real-response contract fixtures and a live verification probe ([acceptance criteria](docs/journeys/doge/acceptance-criteria.md)).
- **unified-cli:** CLI Users and AI Agents discover and invoke any Data Source through one flag-only `govdata` CLI with three-level `--help`, `--help --json`, output formats, opt-in `--all` pagination, aliases, typo suggestions, actionable `nextStep` recovery hints, and semantic exit codes ([acceptance criteria](docs/journeys/unified-cli/acceptance-criteria.md)).
- **mcp-server:** AI Agents discover sources, inspect endpoints, and run bounded read-only queries through `govdata-mcp` progressive-discovery meta-tools with crash-safe errors, actionable `nextStep` recovery hints, and output truncation *(planned)*.
- **caching:** Shared disk caching for read-only upstream API responses across CLI, MCP, and library callers to cut redundant requests and preserve agency rate budgets *(planned)*.
- **cpsc:** Users and agents query consumer product recalls and related penalty records from the CPSC SaferProducts API with structured recall formatting and live verification *(planned)*.
- **federal-register:** Users and agents search Federal Register documents, agencies, public inspection items, and facets with bracket-syntax serialization, URL-length batching, and live verification *(planned)*.
- **bls:** Users and agents query Bureau of Labor Statistics time series, surveys, and popular series with optional `BLS_API_KEY` v1/v2 limits, HTTP-200 error handling, and live verification *(planned)*.
- **dol:** Users and agents discover and query Department of Labor v4 agency datasets using `DOL_API_KEY` header authentication, JSON filter objects, offset pagination, and live verification *(planned)*.
- **naics:** Users, agents, and Maintainers refresh U.S. Census NAICS files into a local Reference Dataset and run hierarchical and full-text lookups through a portable lazy SQLite storage port *(planned)*.
- **usaspending:** Users and agents query curated read-only federal spending, award, agency, and recipient endpoints from USAspending API v2 with nested POST filters, `hasNext` pagination, and live verification *(planned)*.
- **wasm-sandbox:** Sandboxed WASM code-mode execution for safe local transformations, joins, and aggregations over fetched Query Results without host filesystem or network escape *(proposed)*.

## Sources

Links and pointers to the briefs, documents, designs, tickets, code, and people behind these requirements. Re-read any
relevant source before making decisions on a topic it covers.

- **User brief (2026-12-30):** Clean decision-driven rewrite of `govdata` unifying varied government data sources behind a common CLI, MCP, and library form factor, with real-API/dataset verification for poorly documented sources.
- [Legacy reference archive](legacy/): Prior monorepo (`legacy/README.md`, `legacy/CLAUDE.md`, `legacy/CLI-SPEC.md`, `legacy/COMPOSITION.md`, `legacy/TECH-DEBT.md`, `legacy/DATASETS.md`, `legacy/packages/`, `legacy/tests/`) and open PR #5 (`cpsc`). General directional context only—not authoritative for the new design.
- **Official API & dataset documentation (to verify live per journey):**
  - DOGE API: `https://api.doge.gov/openapi.json` (OpenAPI 3.1)
  - U.S. Census NAICS: `https://www.census.gov/naics/` (official downloadable `.xlsx` files)
  - Federal Register API v1: `https://www.federalregister.gov/developers/documentation/api/v1` (OpenAPI JSON: `https://www.federalregister.gov/developers/documentation/api/v1.json`)
  - DOL Open Data API v4: `https://dataportal.dol.gov/user-guide` (`https://apiprod.dol.gov/v4`)
  - USAspending API v2: `https://api.usaspending.gov/`
  - BLS Public Data API v2: `https://www.bls.gov/developers/`
  - CPSC SaferProducts Recalls API: `https://www.saferproducts.gov/` (`https://www.saferproducts.gov/RestWebServices/Recall`)

## Terminology

This section defines the domain's ubiquitous language—the concepts that actors and domain rules refer to. Leave out
internal helper names, infrastructure, scheduling, and plain persistence plumbing. Keep each entry to 1–2 plain-English
sentences defining the concept without code identifiers, file paths, or copied refusal checklists (put durable rules in
Requirements or Invariants and leaf details in code and tests). Documents, domain code, and harness commands must use
these exact words; adding or changing a domain term requires user approval and is recorded directly here (no
vocabulary-only `D#` needed). Cite relevant behavioral decisions or invariants when helpful (any legacy vocabulary-only
`D#`s are folded into Terminology during `/dd-compact`). Mark inferred, unconfirmed terms as *(proposed)*. Mark computed
nouns as *(derived)* and explain how they are calculated; derived nouns are never stored.

### Actors

- **CLI User:** A person or shell script invoking `govdata` from the command line to discover endpoints and fetch formatted government data.
- **AI Agent:** An automated client discovering sources and querying government data through `govdata-mcp` or the machine-readable CLI (`--help --json`).
- **Library Consumer:** A TypeScript or JavaScript developer importing `govdata` to query government sources programmatically with typed results and pagination.
- **Maintainer:** A developer who adds or updates data sources, captures real-response contract fixtures, runs live verification probes, or refreshes offline reference datasets.

### Nouns

- **Data Source:** A government API or offline dataset registered statically in `govdata` under a unique kebab-case name, optional aliases, and credential requirements (D9, D10).
- **Endpoint:** One read-only query or lookup capability exposed by a Data Source, defined by a single parameter schema and response contract (D3, D6).
- **Query:** A validated request targeting a specific Data Source and Endpoint with typed parameters and optional pagination or formatting preferences (D6).
- **Query Result:** The canonical response envelope containing the Data Source, Endpoint, typed data payload, and Page Info metadata, renderable as JSON, Markdown, CSV, or summary text (D7).
- **Page Info:** Normalized pagination state attached to a Query Result—indicating whether more results exist, the next continuation value (page, offset, or cursor), and optional upstream totals when reported (D5).
- **Reference Dataset:** An offline-built local dataset (such as U.S. Census NAICS classifications) queried locally without runtime HTTP calls (D10).
- **Source Catalog:** The validated registry of statically registered Data Sources, their unique canonical names and aliases, credential requirements, and Endpoint metadata, from which `list sources` computes the summary view (D6, D9, D20).

### Verbs

- **list sources:** Return the registered Data Sources from the Source Catalog along with their aliases and endpoint counts (D2, D11).
- **inspect endpoint:** Return a Data Source's registered Endpoints, or a single Endpoint's description, parameter schema metadata, and response fields for human or agent discovery (D2, D6, D11).
- **query:** Validate a Query against an Endpoint's schema, execute the read-only fetch against the Data Source, validate the response, and return a Query Result (D3, D6, D7).
- **paginate:** Iterate sequentially across pages of a Query using Page Info up to a bounded cap without yielding empty trailing pages (D5).
- **format:** Render a Query Result as JSON, Markdown, CSV, or summary text using consistent column and escaping rules (D7).
- **refresh reference dataset:** Download official upstream reference files and rebuild a local Reference Dataset for offline querying (D10).

## External Systems

Every external system this project interacts with, including time. Each system gets an in-memory mock in its integration
module (see `AGENTS.md`). When an external system owns a calculation or rule, document it here as that system's
behavior rather than as a `D#`.

| System | What we need from it | Source |
|---|---|---|
| Clock | Deterministic current time for retry backoff, timestamps, and date-window validation | |
| DOGE API | Unauthenticated REST GET data for cancelled grants, contracts, leases, payments, and payment statistics (`https://api.doge.gov`, OpenAPI 3.1) | D10 |
| Federal Register API v1 | Unauthenticated REST GET access to documents, agencies, public inspection items, and facets (`https://www.federalregister.gov/api/v1`, OpenAPI JSON) | D10 |
| CPSC SaferProducts API | Unauthenticated REST GET access to consumer product recalls and related civil/criminal penalty records (`https://www.saferproducts.gov`) | D10 |
| BLS Public Data API v2 | Public labor statistics time series, surveys, and popular series (`https://api.bls.gov/publicAPI/v2`); optional `BLS_API_KEY` unlocks v2 limits (500 req/day vs 25/day, 50 series vs 25, 20 yrs vs 10) | D8, D10 |
| DOL Open Data API v4 | Department of Labor multi-agency dataset queries and metadata (`https://apiprod.dol.gov/v4`); requires `DOL_API_KEY` in `X-API-KEY` header (anonymous `/datasets` catalog) | D8, D10 |
| USAspending API v2 | Unauthenticated REST GET/POST read-only access to curated federal spending, awards, agencies, recipients, and reference endpoints (`https://api.usaspending.gov`) | D3, D10 |
| U.S. Census NAICS Downloads | Official downloadable NAICS `.xlsx` structure, index, and cross-reference files (`https://www.census.gov/naics/`) used offline to build the local Reference Dataset | D10 |

## Functional Requirements

### Unified surfaces and discovery

- Expose all Data Sources through three unified surfaces—one CLI (`govdata`), one MCP server (`govdata-mcp`), and one TypeScript library offering both a generic `govdata.query(...)` client and ergonomic per-source typed facades built on the same Endpoint definitions (D1, D12).
- Construct the Source Catalog from statically registered Data Sources and derive discovery metadata from their single Endpoint parameter schemas so `list sources`, `inspect endpoint`, and runtime validation always agree (D6, D9, D20, I1).
- Expose `govdata-mcp` through a fixed set of progressive-discovery meta-tools (`list sources`, `inspect endpoint`, and `query`) rather than registering one flat tool per Endpoint (D2).
- Restrict all surfaces to read-only queries, offline Reference Dataset lookups, and metadata discovery (D3).

### Input parsing and validation

- Preserve raw CLI flag strings until parsed against the Endpoint's parameter schema so codes with leading zeros remain intact (D6).
- Reject unknown parameters on CLI, MCP, and library surfaces rather than silently ignoring them (D6, I2).

### Query execution, pagination, and formatting

- Return one canonical Query Result envelope (`source`, `endpoint`, `data`, `meta`) across CLI, MCP, and library surfaces, supporting JSON, Markdown, CSV, and summary output via `format` (D7).
- Attach provenance URLs where the upstream Data Source provides them—per-row `verify_url` for official filing or record permalinks plus optional query-level `verifyUrl` on Query Result metadata—omitting them rather than fabricating links when unavailable (D22).
- Compute tabular Markdown and CSV headers from the union of keys across all rows, escape formatting characters, and provide dedicated structured renderers for nested or non-tabular responses (D7).
- Expose normalized Page Info (`hasMore`, next continuation token/page/offset, and optional `totalCount` or `totalPages` only when reported by the upstream Data Source) along with bounded async `paginate` helpers in the library that refuse non-paginated Endpoints upfront (D5, D13, D21, I4).
- Attach optional actionable `nextStep` recovery hints to normalized errors and empty-result responses so both CLI Users and AI Agents can recover without guessing (D24).

### Unified CLI contract

- Accept uniform flag-only arguments (`govdata <source> <endpoint> [--param value ...]`) with no positional arguments beyond source and endpoint (D11).
- Provide three-level `--help` (top, source, endpoint) alongside machine-readable `--help --json`, `--format json|markdown|csv|summary`, `--quiet`, `--version`, source aliases, and typo suggestions (D11).
- Exit with semantic status codes: `0` for success or help/version, `1` for user validation or missing credential configuration, `2` for upstream API, rate-limit, or network failure, and `3` for unexpected internal errors (D8).

### Data sources and offline reference data

- Support seven Data Sources in the initial rebuild: DOGE API, Federal Register API v1, CPSC SaferProducts API, BLS Public Data API v2, DOL Open Data API v4, curated read-only USAspending API v2 endpoints, and the U.S. Census NAICS Reference Dataset (D10, U2, U3, U4).
- Support `refresh reference dataset` to build local Reference Dataset storage from official upstream files, and query local storage lazily through a portable storage port (D10, D14, U4).

## Non-Functional Requirements

- **Runtime and packaging:** Ship as a single TypeScript package targeting Node 22+ and Bun with static source registration so optional single-file binary compilation remains viable, and avoid Bun-only runtime locks for local Reference Dataset storage (D9, D14).
- **Reliability and safety bounds:** Enforce a 30-second per-request HTTP timeout, up to 3 exponential-backoff retries on HTTP 429 and transient 5xx responses respecting `Retry-After`, a caller-overridable `.all()` pagination cap defaulting to 100 pages, shared disk caching for read-only upstream responses in the `caching` journey, and an MCP output-size truncation guardrail with narrow/paginate guidance (D8, D13, D23, U1, U5).
- **Security and privacy:** Read API keys exclusively from environment variables, never write credentials to disk, and redact secrets from every error message, stdout/stderr stream, and log (D3, D8, I3).
- **Process resilience:** Classify all failures into normalized error categories (`ValidationError`, `AuthenticationError`, `RateLimitError`, `UpstreamError`, `TransportError`) and ensure MCP tool invocations never crash the server process on errors (D8, I5).
- **Verification and contract fidelity:** Keep all unit tests and harness scenarios fast, offline, and deterministic against in-memory mocks, while requiring every Data Source integration to capture real upstream responses before finalizing schemas, validate mocks against those schemas, and ship an opt-in live verification probe run during `/dd-verify` (D4, I6).

## Invariants

Conditions that must always hold regardless of how the system is used, the order of events, or what external systems
send.

**Status:** *Decided* invariants follow from a decision or requirement (listed in the Source column) or were confirmed
directly by the user. *Proposed* invariants were inferred during implementation and still need confirmation.
*Placeholder* invariants describe a temporary rule standing in for an undecided question and will change once that
question is resolved.

| # | Invariant | Source | Status |
|---|---|---|---|
| I1 | Discovery metadata and runtime parameter validation are derived from the same single schema per Endpoint, so documented and validated parameters never diverge. | D6 | Decided |
| I2 | Unknown parameters are rejected on every surface (CLI, MCP, and library) and are never silently ignored. | D6 | Decided |
| I3 | Credentials and API keys are never written to disk by `govdata` and never appear unredacted in error messages, stdout, stderr, or logs. | D3, D8 | Decided |
| I4 | Page Info never reports fabricated totals; `totalCount` and `totalPages` are present only when reported by the upstream Data Source. | D5 | Decided |
| I5 | MCP tool invocations never crash the server process on validation, authentication, rate-limit, upstream, or transport errors; every failure returns a structured MCP error response. | D2, D8 | Decided |
| I6 | Automated unit tests and harness scenarios run deterministically offline against in-memory mocks, while every Data Source maintains real-response contract fixtures and an opt-in live verification probe. | D4 | Decided |

## Not Yet in Scope

- **Standalone per-source CLI and MCP binaries:** Excluded to avoid duplicated boilerplate and behavioral drift across sources (D1); users access all sources through the unified CLI, MCP server, and library.
- **Write/mutation endpoints and async bulk-export jobs:** Endpoints that trigger server-side jobs or mutate remote state (such as USAspending bulk-download generation) are excluded while the system stays strictly read-only (D3); they may be revisited as a separate operation model later.
- **Interactive config-file writers and prompts:** Commands that create or edit local files such as `.env` (like legacy DOL setup) are excluded from the read-only, non-interactive interface (D3).
- **Additional government datasets beyond the initial seven:** Candidate sources cataloged in `legacy/DATASETS.md` (such as SEC EDGAR, FRED, Treasury Fiscal Data, Congress.gov, Census Bureau APIs, EPA, FDA, FEMA, CFPB, FDIC, USPTO) are not scheduled yet until the clean foundation and initial seven sources are established (D10, U10).
- **Dynamic third-party plugin loading:** Runtime plugin discovery from external packages or config files is excluded in favor of static source registration (D9).

## Decision Log

### D1. Unified delivery surfaces only

- **Decided (2026-12-30):** Provide three unified surfaces—one CLI (`govdata`), one MCP server (`govdata-mcp`), and one typed TypeScript library (with optional per-source subpath exports)—instead of shipping separate standalone CLI and MCP binaries per data source. Consolidating entrypoints prevents duplicated boilerplate and drift in help, flags, formatting, and error behavior.

### D2. Progressive discovery MCP tool surface

- **Decided (2026-12-30):** Expose a small, fixed set of progressive-discovery meta-tools on `govdata-mcp` (discovering sources, listing and inspecting endpoints, and executing queries) rather than registering one flat MCP tool per endpoint. This keeps agent context windows bounded regardless of how many government data sources and endpoints are added.

### D3. Read-only query and discovery scope

- **Decided (2026-12-30):** Restrict all `govdata` operations to read-only data queries, offline reference lookups, and metadata discovery. Write/mutation endpoints, async bulk-export jobs, and interactive config-file writers are explicitly out of scope for now so every surface maintains a predictable, side-effect-free contract.

### D4. Real-response contract fixtures and opt-in live verification probes

- **Decided (2026-12-30):** Every data-source integration must fetch real responses from its live API or dataset before finalizing schemas, validate its in-memory mock against those contracts, and ship an opt-in live verification probe run during `/dd-verify`. Routine unit tests and harness scenarios run exclusively against in-memory mocks so they stay fast, offline, and deterministic.

### D5. Normalized pagination contract

- **Decided (2026-12-30):** Represent pagination uniformly across all sources with a normalized paging model (`hasMore`, a next-page/offset/cursor continuation value, and optional `totalCount` or `totalPages` included only when the upstream reports them). Never fabricate total counts or page totals, and provide bounded async page iteration in the library across page-based, offset-based, and `hasNext`-based sources.

### D6. Single-source schema-driven validation and discovery

- **Decided (2026-12-30):** Keep raw CLI flag strings intact until parsed against each endpoint's declared parameter schema so values like leading-zero codes are preserved, and strictly reject unknown parameters across CLI, MCP, and library surfaces. Derive CLI help and MCP endpoint descriptions from that exact same schema so discovery metadata and runtime validation cannot drift.

### D7. Canonical result envelope and output renderers

- **Decided (2026-12-30):** Return one canonical result envelope (`source`, `endpoint`, `data`, `meta`) across CLI, MCP, and library surfaces, paired with JSON, Markdown, CSV, and concise summary renderers. Tabular renderers compute the union of columns across all rows and escape formatting characters, while nested or non-tabular endpoints provide dedicated structured renderers instead of generic stringification.

### D8. Normalized errors, redacted env-var credentials, and bounded retries

- **Decided (2026-12-30):** Map all failures into uniform error categories (validation, authentication, rate-limit, upstream API, and transport) with semantic CLI exit codes (`0` success, `1` user or configuration error, `2` upstream or network error, `3` internal error). Load API keys solely from environment variables, redact credentials from every error message and log, and apply bounded exponential-backoff retries on HTTP 429 and transient 5xx responses while respecting `Retry-After`.

### D9. Single TypeScript package with static source registration

- **Decided (2026-12-30):** Build `govdata` as a single TypeScript package (with optional per-source subpath exports) targeting Node 22+ and Bun rather than a multi-package workspace monorepo. Register all Data Sources statically in code so optional single-file binary compilation remains feasible without dynamic plugin loading.

### D10. Initial seven-source rebuild scope

- **Decided (2026-12-30):** Include all seven government data sources from the legacy repo and PR #5 in the rebuild scope: DOGE API, Federal Register API v1, CPSC SaferProducts Recalls API, BLS Public Data API v2, DOL Open Data API v4, USAspending API v2 (curated read-only endpoints), and U.S. Census NAICS (offline-built local Reference Dataset). Other candidate datasets remain out of scope until explicitly planned.

### D11. Agent-friendly unified CLI contract

- **Decided (2026-12-30):** Expose all Data Sources through one uniform flag-only CLI (`govdata <source> <endpoint> [--param value ...]`) with no positional arguments beyond source and endpoint. Support three-level `--help` (top, source, endpoint) alongside machine-readable `--help --json`, `--format json|markdown|csv|summary`, `--quiet`, `--version`, source aliases, and typo suggestions.

### D12. Dual-layer typed TypeScript library API

- **Decided (2026-12-30):** Provide both a unified typed client (`govdata.query(source, endpoint, params)`) for generic callers and ergonomic per-source typed facades built directly on the same Endpoint definitions and schemas. Sharing one underlying definition ensures the unified client, per-source facades, CLI, and MCP server behave identically.

### D13. System-wide safety bounds and MCP output guardrail

- **Decided (2026-12-30):** Enforce a 30-second per-request HTTP timeout, up to 3 exponential-backoff retries on HTTP 429 and transient 5xx responses, a caller-overridable `.all()` pagination cap defaulting to 100 pages, and an MCP output-size guardrail that truncates oversized tool responses with guidance to narrow filters or paginate.

### D14. Portable lazy storage port for Reference Datasets

- **Decided (2026-12-30):** Abstract offline Reference Dataset queries (such as NAICS) behind a read-only storage port backed by a runtime-portable SQLite adapter compatible with both Node 22+ and Bun rather than hardcoding `bun:sqlite`. Open local database files lazily on first query rather than eagerly at module import time.

### D15. Strict empty-string and schema-typed raw input parsing

- **Decided (2026-12-30):** Reject empty string values (`""`) with `ValidationError` unless an Endpoint explicitly permits empty strings on that parameter. Parse raw string inputs (such as CLI flags) strictly according to the parameter's declared schema type—finite numbers for numeric fields, exact `"true"` or `"false"` for booleans, and repeated values or comma-separated tokens for list fields—without guessing types or stripping leading zeros from string parameters.

### D16. Bounded pagination truncation and error propagation

- **Decided (2026-12-30):** When `.all()` reaches `maxPages` while `hasMore` is still true, return the collected records with `meta.truncated: true`, `hasMore: true`, and the next continuation value preserved so callers can resume. Stop pagination before yielding empty trailing pages; if a subsequent page fails, `.all()` returns that normalized error while `.pages()` yields earlier successful pages before failing.

### D17. Retry-After ceiling and deterministic exponential backoff

- **Decided (2026-12-30):** Retry HTTP 429 and transient 5xx (`500`, `502`, `503`, `504`) up to 3 times using `1s → 2s → 4s` exponential backoff when no `Retry-After` header is present. Respect `Retry-After` up to a 60-second ceiling; if `Retry-After` exceeds 60 seconds or the upstream signals daily quota exhaustion, fail immediately with `RateLimitError` (including `retryAfterMs` when known) instead of sleeping.

### D18. Upstream schema-drift classification

- **Decided (2026-12-30):** When an upstream Data Source returns HTTP 200 with malformed JSON or a payload that violates the Endpoint's response schema, fail loudly with `UpstreamError` describing the mismatch. Never pass unvalidated data to callers and never misclassify upstream schema drift as a user `ValidationError`.

### D19. Empty-result, null-cell, and escaping formatting rules

- **Decided (2026-12-30):** Empty result sets render as the canonical JSON envelope (`data: []`), `No results found.` in Markdown, an empty string in CSV, and `<source>.<endpoint>: 0 results` in summary text. Render null or missing tabular cell values as empty strings rather than literal `"null"`, escape pipe and newline characters in Markdown tables, and use RFC 4180 double-quote escaping in CSV.

### D20. Catalog-level alias resolution and uniqueness

- **Decided (2026-12-30):** Resolve Data Source aliases inside the Source Catalog so CLI, MCP, and library surfaces handle aliases identically. Reject duplicate or colliding Data Source names and aliases at catalog construction time, and always stamp the canonical Data Source name on every `Query Result`.

### D21. Refuse pagination on non-paginated Endpoints upfront

- **Decided (2026-12-30):** When a caller invokes `paginate` on an Endpoint that does not declare pagination support, refuse immediately with `ValidationError` before executing any upstream HTTP call. Refusing upfront prevents unnecessary upstream requests and avoids misclassifying non-array single-record responses as upstream errors.

### D22. Optional provenance URLs (`verify_url`) for traceability

- **Decided (2026-12-30):** Attach provenance URLs wherever an upstream Data Source provides a verifiable official link—per-row `verify_url` when an Endpoint returns records with official filing, release, or detail permalinks, and optional query-level `verifyUrl` on `Query Result` metadata (`meta`) when a verifiable read-only upstream query URL applies. Omit provenance URLs rather than fabricating broken or unauthenticated links when none exists.

### D23. Shared disk caching for read-only upstream responses

- **Decided (2026-12-30):** Provide a shared disk caching layer for read-only upstream API responses across CLI, MCP, and library callers in a dedicated `caching` journey. Sharing a local cache reduces redundant network calls and preserves agency rate budgets without introducing third-party proxy dependencies; cache key rules, TTLs, and invalidation will be settled when designing the `caching` journey.

### D24. Actionable `nextStep` recovery hints on errors and empty results

- **Decided (2026-12-30):** Support optional `nextStep` recovery hints on normalized `QueryError` objects and empty-result responses so CLI Users and AI Agents get concrete recovery guidance (such as inspecting an endpoint's schema, setting a missing credential environment variable, or widening/narrowing filters). Implement recovery hint generation and rendering across the `unified-cli` and `mcp-server` journeys (or a shared error-recovery capability) while keeping the core error contract consistent across surfaces.

### D25. DOGE API endpoint surface and paired payment filter validation

- **Decided (2026-12-31):** Register `doge` (with no aliases) as an unauthenticated Data Source exposing five read-only endpoints—`grants` (`/savings/grants`), `contracts` (`/savings/contracts`), `leases` (`/savings/leases`), `payments` (`/payments`), and `statistics` (`/payments/statistics`)—enforcing live OpenAPI parameter bounds (`page` integer `>= 1`, `per_page` integer `1`–`500`, and `payments.filter` in `agency_name`, `date`, or `org_name`). Reject unmatched `filter` or `filter_value` parameters and whitespace-only `filter_value` values locally with `ValidationError` so partial or blank filters are never sent to the upstream API.

### D26. Defensive record-field nullability for DOGE beta responses

- **Decided (2026-12-30):** Validate DOGE response envelopes strictly (`success: true`, expected result arrays or statistics sections, and numeric `meta` totals on paginated endpoints) so structural drift fails loudly with `UpstreamError` (`D18`). Allow `null` defensively on individual data-record fields so dirty records from the beta API do not break entire pages.

### D27. DOGE provenance URL mapping

- **Decided (2026-12-30):** Attach the public DOGE GET request URL as `meta.verifyUrl` on every DOGE `Query Result` (`D22`). Keep original upstream fields (`link`, `fpds_link`) intact and attach optional per-row `verify_url` alongside them only when `grants.link` or `contracts.fpds_link` is a non-empty, valid HTTP(S) URL; omit per-row `verify_url` on `leases`, `payments`, `statistics`, and rows whose upstream link is null, empty, or invalid rather than fabricating links.

### D28. Structured formatting for DOGE payment statistics

- **Decided (2026-12-30):** Format `doge.statistics` using a dedicated structured renderer (`D7`) that produces three headed Markdown tables (`Agencies`, `Request Dates`, and `Organizations`), flat `category,name,count` rows in CSV, and `doge.statistics: <n> agencies, <m> dates, <k> organizations` in summary text.

### D29. Default compact JSON output and `--json` shorthand

- **Decided (2026-12-31):** Default `govdata` query output to compact JSON (`--format json`) regardless of whether stdout is a terminal or pipe so humans, scripts, and AI Agents receive predictable output. Treat `--json` as shorthand for `--format json` on queries and as the machine-readable discovery flag when paired with `--help` (`--help --json`).

### D30. Long-flag syntax, placement, duplicates, and kebab/snake parameter mapping

- **Decided (2026-12-31):** Accept long flags only (no single-letter short flags) in both `--flag value` and `--flag=value` forms, resolving both `--kebab-case` and exact `snake_case` flag spellings to the Endpoint's declared parameter names. Require Endpoint parameter flags to appear after `<source> <endpoint>` (refusing non-global flags before `<source> <endpoint>` with exit code `1`) while allowing known global flags anywhere in the invocation. Support repeated flags and comma-separated tokens (including mixed forms) for list parameters and bare `--flag` (parsed as `"true"`) for boolean parameters, preserving raw flag strings until schema-typed validation (`D6`, `D15`) and rejecting extra positional arguments beyond `<source>` and `<endpoint>`. Refuse duplicate value-taking global flags (`--format`, `--max-pages`) and duplicate non-list Endpoint parameter flags (including mixed kebab/snake spellings and repeated boolean parameters) locally with exit code `1`, while allowing idempotent repeated global boolean flags (`--quiet`, `--json`, `--all`, `--help`, `--version`).

### D31. Single-page default with opt-in `--all` pagination

- **Decided (2026-12-31):** Keep single-page queries as the default on CLI and MCP surfaces rather than auto-paginating implicitly. Expose opt-in full pagination on the CLI via `--all` with an optional `--max-pages <n>` cap defaulting to 100 pages (`D13`), refusing pagination upfront on non-paginated Endpoints (`D21`).

### D32. Empty-result `nextStep` hints and `--quiet` behavior

- **Decided (2026-12-31):** Attach optional `nextStep` recovery hints on normalized `QueryError` objects and on empty-result `Query Result` metadata (`meta.nextStep`) so JSON and agent callers receive recovery guidance directly (`D24`). Keep empty-result stdout output unchanged for Markdown, CSV, and summary (`D19`), printing non-JSON empty-result `nextStep` hints as advisory lines on stderr instead, and use `--quiet` to suppress advisory stderr hints while preserving stdout data and fatal errors on stderr.

### D33. Missing subcommands, help/version flags, typo suggestions, and conflicting CLI flags

- **Decided (2026-12-31):** Treat bare `govdata` as top-level help (exit `0`) and `govdata <source>` without an endpoint or flags as source-level help (exit `0`) when `<source>` resolves in the Source Catalog. Require `--version` to be invoked alone and allow only `--json` alongside `--help`, refusing any other flags or arguments with exit code `1`. Refuse unknown sources or endpoints with exit code `1`, available choices, and a fuzzy `"Did you mean ...?"` suggestion when a close match exists (matching unknown Data Sources against both canonical names and registered aliases and suggesting the closest matching identifier), and refuse conflicting global flags (`--json` paired with a non-`json` `--format`, or `--max-pages` without `--all`) with exit code `1`.

### D34. Progressive `--help --json` metadata and static `govdata` executable

- **Decided (2026-12-31):** Emit progressive, schema-derived JSON discovery metadata for `--help --json` at all three levels: top level (`name`, `version`, `sources`), source level (`source`, `aliases`, `auth`, `endpoints`), and endpoint level (`source`, `endpoint`, `description`, `pagination`, `params`, `responseFields`), all derived from the single Source Catalog (`D6`, `I1`). Ship a runnable `govdata` CLI binary entrypoint wired directly to the statically registered Data Sources (`D1`, `D9`), starting with `doge` and automatically surfacing each newly registered Data Source.

### D35. Plain-text redacted CLI errors on `stderr`

- **Decided (2026-12-31):** Write all CLI errors as redacted plain text to `stderr` with empty `stdout`, even when `--format json` or `--json` is active, keeping `stdout` strictly for query output, `--help`, and `--version` (`I3`). Include available choices, a `"Did you mean ...?"` suggestion when applicable (`D33`), and an actionable `Next step:` line when a recovery hint applies (`D24`), exiting with semantic codes `1` (validation or authentication), `2` (upstream, rate-limit, or transport), or `3` (unexpected internal error) (`D8`).

### D36. Shared `nextStep` fields with surface-specific recovery phrasing

- **Decided (2026-12-31):** Carry optional `nextStep` fields on `QueryError` and `QueryResultMeta` in the shared query contract (`D24`, `D32`), while generating surface-specific recovery phrasing at each delivery surface. CLI hints suggest concrete `govdata` invocations or environment variable fixes, allowing `mcp-server` to attach MCP-specific recovery hints on the same fields later.

## Undecided Questions

| # | Question | Meanwhile |
|---|---|---|
| U1 | What exact size limit and truncation notice format should the `mcp-server` output-size guardrail enforce? (For `mcp-server` journey.) | 50 KB character cap with row-count summary and a hint to narrow filters or paginate. |
| U2 | Which read-only endpoints should be included in the curated USAspending API v2 surface (legacy had 159 endpoints including 13 async downloads)? (For `usaspending` journey.) | Start with high-value read-only search, award detail, agency overview, and recipient lookup endpoints. |
| U3 | Should DOL Open Data API v4 expose dynamic catalog-driven dataset queries, statically typed schemas for core agencies (OSHA, MSHA, WHD), or both? (For `dol` journey.) | Support anonymous `/datasets` catalog discovery plus curated typed schemas for core agencies. |
| U4 | Which NAICS vintage years (`2022` only vs. `2022`/`2017`/`2012`) should be supported, and should built SQLite files be generated on demand rather than committed to git? (For `naics` journey.) | Default to 2022 NAICS generated on demand via `refresh reference dataset`. |
| U5 | Should `govdata` add proactive client-side token-bucket rate limiting per Data Source in addition to reactive HTTP 429/5xx retries (`D17`)? | Rely on reactive bounded retries with `Retry-After` (`D17`). |
| U7 | Should `govdata` standardize cross-source date/unit normalization and semantic data-trap guards (such as quarterly vs. YTD disambiguation, restated filings, XBRL tag renames, and variable-code lookups) as a shared core contract or handle them per Data Source adapter? | Handle upstream data quirks per Data Source adapter and verify against live upstream responses (`D4`). |
| U8 | Should `govdata-mcp` and `inspect endpoint` add keyword search across all Endpoints, a short MCP handshake guide, and run-verified example inputs in Endpoint descriptions (`D2`, `D6`)? | Use `list sources`, `inspect endpoint` (parameter schema and response fields), and `query` (`D2`, `D6`). |
| U9 | Should the unified CLI (`D11`) support universal client-side `--fields` column projection and a global `--limit` flag across all Data Sources? | Support `--format json\|markdown\|csv\|summary` and endpoint-declared limit parameters (`D11`). |
| U10 | Should v1 stay with the seven legacy sources (`D10`) or pivot/expand v1 toward flagship economic and legislative APIs (FRED, Census Bureau, SEC EDGAR, Congress.gov)? | Keep the initial seven sources in `D10` and leave FRED, Census APIs, SEC EDGAR, and Congress.gov under *Not Yet in Scope*. |

### Resolved questions

One-line pointers so older references to a `U#` still resolve to the decision that answered it.

| # | Resolved by |
|---|---|
| U6 | D31 |
