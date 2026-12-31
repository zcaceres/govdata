# doge: Acceptance Criteria

This journey defines discovery, querying, pagination, structured formatting, typed library access, and live API
verification for the unauthenticated DOGE API (`https://api.doge.gov`) for `Library Consumer`, `CLI User`, `AI Agent`,
and `Maintainer` actors. It starts when a caller discovers `doge` in the Source Catalog or submits a Query and ends
when they receive a validated, optionally paginated and formatted Query Result or a normalized error. Currently planned
for the harness and typed library ([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior in Terminology, citing rules
in `@` tags rather than restating them or repeating inline `(D#)` suffixes. Keep internal file paths, code identifiers,
test-runner commands, and unverifiable aesthetic prose out of scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@DG-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Discover DOGE endpoints:** A caller lists `doge` in the Source Catalog and inspects its five Endpoints (`grants`,
   `contracts`, `leases`, `payments`, and `statistics`), their schema-derived parameters, and response fields.
2. **Query and paginate cancelled savings:** A caller queries or paginates `grants`, `contracts`, or `leases` with
   validated sorting and page bounds, receiving canonical Query Results with normalized Page Info, provenance URLs,
   defensive handling of null beta fields, and normalized error handling.
3. **Query filtered payments:** A caller queries or paginates `payments` using an allowed filter field paired with a
   filter value, refusing invalid filter fields or unmatched pairs locally before calling upstream.
4. **Inspect and format payment statistics:** A caller queries `statistics` (refusing pagination upfront) and formats
   its nested agency, request-date, and organization counts using dedicated Markdown, CSV, and summary renderers.
5. **Call via typed library facade and verify live:** A Library Consumer calls DOGE Endpoints and pagination helpers
   through the typed library facade over real HTTP, and a Maintainer verifies all five Endpoints against the live DOGE
   API.

## 1. Discover DOGE endpoints

```gherkin
@DG-1 @D9 @D25
Scenario: Discovering doge in the Source Catalog
  Given the doge Data Source is registered statically in the Source Catalog
  When a caller lists sources
  Then doge is listed with no aliases, no credential requirement, and its registered Endpoint count

@DG-2 @D6 @D25 @I1
Scenario: Listing all DOGE Endpoints
  Given the doge Data Source is registered in the Source Catalog
  When a caller inspects the doge Data Source
  Then its registered Endpoints are returned with their canonical names and descriptions

@DG-2 @D6 @D25 @I1
Scenario: Inspecting a DOGE Endpoint's schema-derived parameters and response fields
  Given the doge Data Source exposes an Endpoint with typed parameters and response fields
  When a caller inspects that DOGE Endpoint
  Then the returned parameter names, types, allowed values, bounds, and response fields match its validation schema exactly
```

## 2. Query and paginate cancelled savings

```gherkin
@DG-3 @D6 @D7 @D25 @D27
Scenario: Querying cancelled grants attaches query and per-row provenance URLs
  Given the DOGE API returns cancelled grants where some rows include an official USAspending link and others have a null link
  When a caller executes a valid grants Query with sorting and page parameters
  Then a canonical Query Result is returned with canonical source doge, normalized Page Info totals, the public request URL as query-level provenance, original link fields preserved, and per-row verify_url present only on rows with a valid HTTP or HTTPS link

@DG-3 @D6 @D7 @D25 @D27
Scenario: Querying cancelled contracts attaches per-row provenance URLs only for non-empty FPDS links
  Given the DOGE API returns cancelled contracts where one row has an official FPDS link and another has an empty string link
  When a caller executes a valid contracts Query
  Then a canonical Query Result is returned with original fpds_link fields preserved, query-level provenance attached, and per-row verify_url present only on rows with a non-empty valid HTTP or HTTPS fpds_link

@DG-3 @D6 @D7 @D25 @D27
Scenario: Querying cancelled leases attaches query-level provenance without fabricating row links
  Given the DOGE API returns cancelled lease records with no upstream record link field
  When a caller executes a valid leases Query
  Then a canonical Query Result is returned with normalized Page Info totals and query-level provenance while omitting per-row verify_url

@DG-4 @D6 @D15 @D25
Scenario: Refusing a savings Query when per_page exceeds the DOGE maximum
  Given a caller supplies a per_page value above the maximum allowed by the DOGE API
  When the caller executes a grants, contracts, or leases Query
  Then the Query is refused with a validation error before any upstream call is made

@DG-4 @D6 @D15 @D25
Scenario: Refusing a savings Query when page or per_page is below one
  Given a caller supplies a page or per_page value below one
  When the caller executes a grants, contracts, or leases Query
  Then the Query is refused with a validation error before any upstream call is made

@DG-4 @D6 @D25
Scenario: Refusing a savings Query with an unsupported sort_by or sort_order value
  Given a caller supplies a sort_by or sort_order value outside the allowed options
  When the caller executes a grants, contracts, or leases Query
  Then the Query is refused with a validation error before any upstream call is made

@DG-4 @D6 @I2
Scenario: Refusing a savings Query containing an unknown parameter
  Given a caller supplies a parameter name not declared by the Endpoint
  When the caller executes a grants, contracts, or leases Query
  Then the Query is refused with a validation error naming the unknown parameter before any upstream call is made

@DG-5 @D5 @D16 @D25 @I4
Scenario: Paginating cancelled savings across multiple pages using upstream totals
  Given a DOGE savings Endpoint spans multiple pages reported by upstream pagination metadata
  When a caller paginates through all pages
  Then every page is fetched in sequence, all records are returned in order, and Page Info reports hasMore as false with the upstream totals

@DG-5 @D5 @D16 @D25
Scenario: Returning zero records with hasMore false when querying an out-of-range page
  Given a caller requests a page beyond the last page of a DOGE savings Endpoint and the API returns an empty array
  When the caller executes that Query
  Then the Query Result returns zero records with hasMore set to false

@DG-5 @D5 @D16 @D25
Scenario: Stopping pagination without yielding an empty trailing page
  Given a DOGE savings Endpoint indicates another page exists but that next page returns an empty array
  When a caller paginates through that Endpoint
  Then pagination stops without yielding an empty trailing page

@DG-6 @D26
Scenario: Accepting null values defensively in beta DOGE record fields
  Given the DOGE API returns a valid response envelope containing records with null values in individual data fields
  When a caller executes a Query against that DOGE Endpoint
  Then the Query succeeds and preserves the null values in the canonical Query Result

@DG-7 @D8 @D25
Scenario: Classifying a DOGE HTTP 400 validation error envelope as an upstream error
  Given the DOGE API responds with HTTP 400 and an error message envelope
  When a caller executes a DOGE Query
  Then the Query fails immediately with an upstream error carrying the upstream message without retrying

@DG-7 @D8 @D13 @D17
Scenario: Retrying transient DOGE rate limits and succeeding
  Given the DOGE API responds with HTTP 429 within the retry ceiling before succeeding
  When a caller executes a DOGE Query
  Then the request is retried with bounded backoff and returns the canonical Query Result

@DG-7 @D8 @D13 @D17
Scenario: Retrying transient DOGE server errors and succeeding
  Given the DOGE API responds with a transient HTTP 5xx error before succeeding within the retry limit
  When a caller executes a DOGE Query
  Then the request is retried with bounded backoff and returns the canonical Query Result

@DG-7 @D18 @D26
Scenario: Failing with an upstream error on malformed JSON
  Given the DOGE API responds with HTTP 200 containing malformed JSON
  When a caller executes a DOGE Query
  Then the Query fails with an upstream error rather than returning unvalidated data

@DG-7 @D18 @D26
Scenario: Failing with an upstream error on envelope schema drift
  Given the DOGE API responds with HTTP 200 containing a payload that violates the DOGE response envelope
  When a caller executes a DOGE Query
  Then the Query fails with an upstream error rather than returning unvalidated data
```

## 3. Query filtered payments

```gherkin
@DG-8 @D6 @D7 @D25 @D27
Scenario: Querying payments with a valid filter and filter_value
  Given the DOGE API returns matching federal payment records including negative refund amounts and multiline justifications
  When a caller executes a payments Query with an allowed filter field and a filter_value
  Then a canonical Query Result is returned with normalized Page Info, query-level provenance, and no fabricated per-row verify_url

@DG-9 @D6 @D25
Scenario: Refusing a payments Query with an unsupported filter field
  Given a caller supplies a filter value outside agency_name, date, and org_name
  When the caller executes a payments Query
  Then the Query is refused with a validation error before any upstream call is made

@DG-9 @D6 @D25
Scenario: Refusing a payments Query when filter is supplied without filter_value
  Given a caller supplies filter without filter_value
  When the caller executes a payments Query
  Then the Query is refused with a validation error before any upstream call is made

@DG-9 @D6 @D25
Scenario: Refusing a payments Query when filter_value is supplied without filter
  Given a caller supplies filter_value without filter
  When the caller executes a payments Query
  Then the Query is refused with a validation error before any upstream call is made

@DG-9 @D6 @D25
Scenario: Refusing a payments Query when filter_value contains only whitespace
  Given a caller supplies filter with a whitespace-only filter_value
  When the caller executes a payments Query
  Then the Query is refused with a validation error before any upstream call is made
```

## 4. Inspect and format payment statistics

```gherkin
@DG-10 @D7 @D25 @D27
Scenario: Querying payment statistics returns nested counts and query-level provenance
  Given the DOGE API returns agency, request-date, and organization count arrays without pagination metadata
  When a caller executes a statistics Query
  Then a canonical Query Result is returned with all three count collections, hasMore set to false, and query-level provenance

@DG-10 @D21 @D25
Scenario: Refusing pagination on payment statistics upfront
  Given the statistics Endpoint does not declare pagination support
  When a caller paginates the statistics Endpoint
  Then pagination is refused with a validation error before any upstream call is made

@DG-11 @D7 @D28
Scenario: Formatting payment statistics as Markdown renders three headed tables
  Given a Query Result from doge statistics
  When a caller formats the Query Result as Markdown
  Then the output renders three separate headed tables for Agencies, Request Dates, and Organizations without generic object stringification

@DG-11 @D7 @D28
Scenario: Formatting payment statistics as CSV renders flat categorized rows
  Given a Query Result from doge statistics
  When a caller formats the Query Result as CSV
  Then the output renders flat category, name, and count rows with RFC 4180 quoting

@DG-11 @D7 @D28
Scenario: Formatting payment statistics as summary text reports section counts
  Given a Query Result from doge statistics
  When a caller formats the Query Result as summary text
  Then the output reports the counts of agencies, dates, and organizations in one concise summary line
```

## 5. Call via typed library facade and verify live

```gherkin
@DG-12 @D12 @D25
Scenario: Querying DOGE through the typed library facade matches the unified client
  Given a Library Consumer uses the typed doge library facade built on the registered DOGE Data Source
  When the Library Consumer executes a Query against a DOGE Endpoint
  Then parameter validation and the canonical Query Result envelope match the unified client identically

@DG-12 @D12 @D25
Scenario: Paginating DOGE through the typed library facade matches the unified client
  Given a Library Consumer uses the typed doge library facade built on the registered DOGE Data Source
  When the Library Consumer paginates a DOGE savings or payments Endpoint
  Then page iteration, collection bounds, and normalized Page Info match the unified client identically

@DG-13 @D8 @D13
Scenario: Mapping real HTTP timeouts to normalized transport errors
  Given a caller queries the DOGE API over the real HTTP adapter and the request exceeds the timeout
  When the Query executes
  Then the Query fails with a normalized transport error indicating a timeout

@DG-13 @D8
Scenario: Mapping real HTTP network failures to normalized transport errors
  Given a caller queries the DOGE API over the real HTTP adapter and the request fails at the network layer
  When the Query executes
  Then the Query fails with a normalized transport error indicating a network failure

@DG-13 @D4 @I6
Scenario: Verifying all five DOGE Endpoints against the live API
  Given a Maintainer invokes the opt-in live verification check against the live DOGE API
  When all five DOGE Endpoints are queried live
  Then every Endpoint returns a valid Query Result matching its response schema
```
