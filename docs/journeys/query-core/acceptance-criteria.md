# query-core: Acceptance Criteria

This journey defines the shared query, discovery, validation, pagination, retry, and formatting foundation for
`Library Consumer`, `CLI User`, and `AI Agent` callers (with `Maintainer` registering Data Sources). It starts when a
caller discovers registered sources or submits a Query and ends when they receive a validated, optionally paginated and
formatted Query Result or a normalized error. Currently planned for the harness ([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior for callers in Terminology,
citing rules in `@` tags rather than restating them or repeating inline `(D#)` suffixes. Keep internal file paths, code
identifiers, test-runner commands, and unverifiable aesthetic prose out of scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@QC-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Discover sources:** A caller lists registered Data Sources from the Source Catalog, including aliases, credential
   requirements, and Endpoint counts.
2. **Inspect an endpoint:** A caller inspects a Data Source's Endpoints or a single Endpoint's schema-derived
   parameters, types, allowed values, and response fields.
3. **Validate and execute a query:** A caller submits a Query, which is strictly validated against the Endpoint's schema
   and executed read-only with bounded retries, timeout, credential checks, and response validation to return a
   canonical Query Result.
4. **Paginate across pages:** A caller iterates pages of a paginated Query using normalized Page Info without
   fabricating totals, stopping cleanly on empty pages, when no further pages exist, or at the page cap.
5. **Format a query result:** A caller formats a Query Result as JSON, Markdown, CSV, or summary text using complete
   column unions, proper escaping, and dedicated structured renderers for non-tabular data.

## 1. Discover sources

```gherkin
@QC-1 @D9 @D20
Scenario: Listing registered Data Sources from the Source Catalog
  Given one or more Data Sources are registered statically in the Source Catalog
  When a caller lists sources
  Then every registered Data Source is returned with its canonical name, aliases, credential requirement, and Endpoint count

@QC-2 @D20
Scenario: Refusing catalog construction when two Data Sources share a canonical name
  Given two Data Source definitions use the same canonical name
  When the Source Catalog is constructed
  Then catalog construction is refused with a duplicate-name conflict

@QC-2 @D20
Scenario: Refusing catalog construction when a Data Source alias collides with an existing name or alias
  Given a Data Source defines an alias that matches another Data Source's canonical name or alias
  When the Source Catalog is constructed
  Then catalog construction is refused with an alias collision conflict
```

## 2. Inspect an endpoint

```gherkin
@QC-3 @D6 @D20 @I1
Scenario: Listing a Data Source's Endpoints by canonical name
  Given a Data Source is registered with one or more Endpoints
  When a caller inspects the Data Source by its canonical name
  Then every Endpoint of that Data Source is returned with its name and description

@QC-3 @D6 @D20 @I1
Scenario: Listing a Data Source's Endpoints by alias
  Given a Data Source is registered with an alias
  When a caller inspects the Data Source using that alias
  Then the Data Source resolves to its canonical name and returns its Endpoints

@QC-3 @D6 @D20 @I1
Scenario: Inspecting a single Endpoint's schema-derived metadata
  Given a Data Source exposes an Endpoint with typed parameters, allowed values, and response fields
  When a caller inspects that Endpoint
  Then the returned parameter names, types, required flags, allowed values, and response fields match the Endpoint's validation schema exactly

@QC-4 @D6 @D20
Scenario: Refusing inspection of an unknown Data Source
  Given a caller requests a Data Source name that matches no registered canonical name or alias
  When the caller inspects that Data Source
  Then inspection is refused with a validation error naming the unknown Data Source

@QC-4 @D6 @D20
Scenario: Refusing inspection of an unknown Endpoint
  Given a registered Data Source does not define the requested Endpoint
  When a caller inspects that Endpoint on the Data Source
  Then inspection is refused with a validation error naming the unknown Endpoint
```

## 3. Validate and execute a query

```gherkin
@QC-5 @D6 @D7 @D12 @D15 @D20 @I1
Scenario: Executing a valid Query with raw string inputs preserves leading-zero codes
  Given a registered Data Source Endpoint accepts a string identifier parameter and a numeric limit parameter
  When a caller executes a Query with a leading-zero string identifier and a numeric string limit
  Then the string identifier keeps its leading zeros intact, the limit is parsed as a finite number, and a canonical Query Result is returned with the canonical Data Source name, Endpoint name, validated data, and Page Info

@QC-5 @D6 @D7 @D20
Scenario: Executing a valid Query using a Data Source alias stamps the canonical name
  Given a Data Source is registered with an alias
  When a caller executes a valid Query targeting that alias
  Then the Query executes against the resolved Data Source and the returned Query Result reports the canonical Data Source name

@QC-5 @D6 @D15
Scenario: Executing a valid Query with boolean and list parameters from raw strings
  Given an Endpoint declares a boolean parameter and a list parameter
  When a caller executes a Query supplying exact boolean text and comma-separated or repeated list values
  Then the parameters are parsed into their declared boolean and list types and the Query succeeds

@QC-6 @D6 @I2
Scenario: Refusing a Query with an unknown parameter
  Given an Endpoint declares a closed set of parameters
  When a caller executes a Query containing an unrecognized parameter name
  Then the Query is refused with a validation error naming the unknown parameter before any upstream call is made

@QC-6 @D6
Scenario: Refusing a Query missing a required parameter
  Given an Endpoint requires a parameter
  When a caller executes a Query omitting that parameter
  Then the Query is refused with a validation error naming the missing required parameter before any upstream call is made

@QC-6 @D15
Scenario: Refusing an empty string parameter value by default
  Given an Endpoint declares a string parameter that does not explicitly allow empty strings
  When a caller executes a Query supplying an empty string for that parameter
  Then the Query is refused with a validation error before any upstream call is made

@QC-6 @D15
Scenario: Refusing a non-numeric string for a numeric parameter
  Given an Endpoint declares a numeric parameter
  When a caller executes a Query supplying non-numeric text for that parameter
  Then the Query is refused with a validation error before any upstream call is made

@QC-6 @D15
Scenario: Refusing an invalid boolean string for a boolean parameter
  Given an Endpoint declares a boolean parameter
  When a caller executes a Query supplying text other than true or false
  Then the Query is refused with a validation error before any upstream call is made

@QC-7 @D8 @I3
Scenario: Refusing a Query when a required credential is missing
  Given a Data Source requires an environment credential that is unset
  When a caller executes a Query against that Data Source
  Then the Query is refused with an authentication error naming the required environment variable without calling the upstream service

@QC-7 @D8 @I3
Scenario: Redacting credentials when an authenticated upstream call fails
  Given a Data Source uses a secret credential from the environment and the upstream service rejects the request with an error echoing the secret
  When a caller executes a Query against that Data Source
  Then the Query fails with an authentication error whose message and metadata redact the secret completely

@QC-8 @D8 @D13 @D17
Scenario: Retrying transient rate limits and succeeding on a subsequent attempt
  Given an upstream Data Source responds with HTTP 429 and a short Retry-After within the ceiling before succeeding
  When a caller executes a Query
  Then the system waits for the bounded Retry-After interval and returns the canonical Query Result on the retry

@QC-8 @D8 @D13 @D17
Scenario: Retrying transient server errors with exponential backoff
  Given an upstream Data Source responds with transient HTTP 5xx errors without Retry-After before succeeding within the retry limit
  When a caller executes a Query
  Then the system retries using deterministic exponential backoff and returns the canonical Query Result

@QC-8 @D8 @D13 @D17
Scenario: Failing with a rate-limit error after exhausting retries
  Given an upstream Data Source responds with HTTP 429 on every attempt past the retry limit
  When a caller executes a Query
  Then the Query fails with a rate-limit error after the bounded number of retries

@QC-8 @D17
Scenario: Failing immediately when Retry-After exceeds the ceiling
  Given an upstream Data Source responds with HTTP 429 and a Retry-After duration above the ceiling
  When a caller executes a Query
  Then the Query fails immediately with a rate-limit error preserving the retry-after duration without sleeping

@QC-8 @D17
Scenario: Failing immediately on daily quota exhaustion
  Given an upstream Data Source reports that the daily request quota is exhausted
  When a caller executes a Query
  Then the Query fails immediately with a rate-limit error without retrying

@QC-9 @D18
Scenario: Failing with an upstream error when the response is malformed JSON
  Given an upstream Data Source returns HTTP 200 with malformed JSON
  When a caller executes a Query
  Then the Query fails with an upstream error rather than a user validation error

@QC-9 @D18
Scenario: Failing with an upstream error when the response violates the Endpoint schema
  Given an upstream Data Source returns HTTP 200 with JSON that does not match the Endpoint's response schema
  When a caller executes a Query
  Then the Query fails with an upstream error describing the schema mismatch rather than returning unvalidated data

@QC-9 @D8
Scenario: Failing with an upstream error on non-retryable upstream client errors
  Given an upstream Data Source returns HTTP 400 or HTTP 404
  When a caller executes a Query
  Then the Query fails immediately with an upstream error carrying the upstream status and message without retrying

@QC-10 @D8 @D13
Scenario: Failing with a transport error when a request times out
  Given an upstream Data Source does not respond within the request timeout
  When a caller executes a Query
  Then the Query fails with a transport error indicating a timeout

@QC-10 @D8
Scenario: Failing with a transport error on network failure
  Given the upstream connection fails at the network layer
  When a caller executes a Query
  Then the Query fails with a transport error
```

## 4. Paginate across pages

```gherkin
@QC-11 @D5 @I4
Scenario: Normalizing Page Info for a page-based Data Source that reports totals
  Given a page-based Data Source returns a page of records along with total count and total pages
  When a caller executes a paginated Query
  Then Page Info reports whether more pages exist, the next page continuation value, and the upstream total count and total pages

@QC-11 @D5 @I4
Scenario: Normalizing Page Info for an offset-based Data Source without upstream totals
  Given an offset-based Data Source returns a full page of records without reporting a total count
  When a caller executes a paginated Query
  Then Page Info reports whether more pages exist and the next offset without fabricating a total count or total pages

@QC-11 @D5 @I4
Scenario: Normalizing Page Info for a continuation-flag Data Source without upstream totals
  Given a Data Source returns a page of records with a has-more flag and no total count
  When a caller executes a paginated Query
  Then Page Info reports whether more pages exist and the next continuation value without fabricating a total count or total pages

@QC-12 @D5 @D16
Scenario: Iterating and collecting multiple pages until exhaustion
  Given a paginated Data Source spans multiple non-empty pages ending with no further pages
  When a caller paginates through all pages
  Then every page is visited in order and all records are returned with hasMore set to false

@QC-12 @D5 @D16
Scenario: Stopping before yielding an empty trailing page
  Given a paginated Data Source indicates another page exists but that next page returns zero records
  When a caller paginates through the Query
  Then pagination stops without yielding an empty trailing page

@QC-12 @D5 @D13 @D16
Scenario: Bounding collection at the page cap with truncation metadata
  Given a paginated Data Source has more pages than the configured page cap
  When a caller collects all pages with pagination
  Then collection stops at the page cap and returns the collected records marked as truncated with hasMore still true and the next continuation value preserved

@QC-12 @D5 @D16
Scenario: Propagating an error when a subsequent page fails
  Given the first page of a paginated Query succeeds and the second page fails with an upstream or rate-limit error
  When a caller iterates pages lazily
  Then the first page is yielded before the normalized error is returned

@QC-12 @D5 @D16
Scenario: Returning the normalized error when full collection fails mid-stream
  Given the first page of a paginated Query succeeds and a later page fails
  When a caller collects all pages
  Then collection fails with that normalized error rather than silently returning partial data

@QC-12 @D21
Scenario: Refusing pagination on an Endpoint that does not declare pagination support
  Given a registered Data Source Endpoint does not declare pagination support
  When a caller paginates through that Endpoint
  Then pagination is refused with a validation error before any upstream call is made
```

## 5. Format a query result

```gherkin
@QC-13 @D7
Scenario: Formatting a Query Result as JSON preserves the canonical envelope
  Given a Query Result containing records and Page Info
  When a caller formats the Query Result as JSON
  Then the output contains the canonical source, endpoint, data, and meta envelope

@QC-13 @D7 @D19
Scenario: Formatting a tabular Query Result as Markdown uses the full column union and escapes special characters
  Given a Query Result whose rows have sparse keys, null values, pipes, and newlines
  When a caller formats the Query Result as Markdown
  Then the table includes every column appearing in any row, renders null or missing cells as empty, and escapes pipes and newlines

@QC-13 @D7 @D19
Scenario: Formatting a tabular Query Result as CSV uses the full column union and RFC 4180 quoting
  Given a Query Result whose rows have sparse keys, null values, commas, quotes, and newlines
  When a caller formats the Query Result as CSV
  Then the CSV includes every column appearing in any row, renders null or missing cells as empty, and quotes special values per RFC 4180

@QC-13 @D7 @D19
Scenario: Formatting a Query Result as summary text
  Given a Query Result containing records and optional upstream totals
  When a caller formats the Query Result as summary text
  Then the output is a concise single-line summary reporting the source, endpoint, returned record count, and total count when available

@QC-14 @D7 @D19
Scenario: Formatting an empty Query Result consistently across formats
  Given a Query Result with zero records
  When a caller formats the Query Result as JSON, Markdown, CSV, and summary text
  Then JSON preserves the canonical envelope with empty data, Markdown prints a clear empty-result message, CSV returns an empty string, and summary reports zero results

@QC-14 @D7
Scenario: Formatting a nested or non-tabular Query Result uses a dedicated structured renderer
  Given an Endpoint whose response payload is nested or non-tabular and defines a dedicated structured renderer
  When a caller formats its Query Result as Markdown or summary text
  Then the dedicated structured renderer produces readable output without generic object stringification

@QC-15 @D7 @D22
Scenario: Preserving per-row provenance URLs in a Query Result
  Given an Endpoint attaches an official verify_url to each returned record
  When a caller executes a Query and formats the Query Result
  Then each returned record preserves its verify_url across JSON, Markdown, and CSV output

@QC-15 @D7 @D22
Scenario: Attaching an optional query-level provenance URL to Query Result metadata
  Given an Endpoint provides a verifiable upstream query URL for a Query Result
  When a caller executes a Query against that Endpoint
  Then the Query Result metadata includes that provenance URL alongside Page Info

@QC-15 @D7 @D22
Scenario: Omitting provenance URLs when an Endpoint has no verifiable upstream link
  Given an Endpoint does not provide a verifiable upstream record or query URL
  When a caller executes a Query against that Endpoint
  Then the Query Result omits provenance URLs rather than fabricating a link
```
