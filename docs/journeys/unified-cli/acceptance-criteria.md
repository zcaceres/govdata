# unified-cli: Acceptance Criteria

This journey defines the unified flag-only `govdata` CLI for `CLI User` and `AI Agent` actors (with `Maintainer`
verifying the runnable executable live). It starts when an actor invokes `govdata` on the command line to discover
Data Sources, inspect Endpoints, or run read-only Queries and ends when `govdata` writes formatted output, help, or
version text to `stdout` (exit `0`) or writes a redacted plain-text error with recovery guidance to `stderr` (exit
`1`, `2`, or `3`). Currently planned for the harness and runnable `govdata` binary ([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior for `CLI User` and
`AI Agent` actors in Terminology, citing rules in `@` tags rather than restating them or repeating inline `(D#)`
suffixes. Keep internal file paths, code identifiers, test-runner commands, and unverifiable aesthetic prose out of
scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@UC-1`) and the decisions, questions,
and invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios
sharing the same id for distinct cases or refusal reasons.

## Steps

1. **Discover sources and endpoints via help and version:** A CLI User or AI Agent checks the CLI version or inspects
   registered Data Sources and Endpoints using three-level `--help`, bare invocations, and machine-readable
   `--help --json`.
2. **Parse and validate flag-only invocations:** A CLI User or AI Agent supplies parameters strictly as long flags,
   while invalid syntax, short flags, extra positional arguments, conflicting global flags, and unknown or invalid
   parameters are refused locally before any upstream call.
3. **Execute and format single-page queries:** A CLI User or AI Agent runs a single-page read-only Query targeting a
   Data Source or alias and receives JSON, Markdown, CSV, or summary output on `stdout`, with empty-result recovery
   guidance and `--quiet` suppression of advisory hints.
4. **Paginate with opt-in `--all` and `--max-pages`:** A CLI User or AI Agent collects multiple pages on a paginated
   Endpoint up to a bounded page cap while non-paginated Endpoints are refused upfront.
5. **Report errors and run the static `govdata` binary:** When discovery, validation, credential, upstream, transport,
   or internal failures occur, `govdata` emits redacted plain-text errors with typo suggestions, actionable recovery
   hints, and semantic exit codes on `stderr`, and runs directly as the static `govdata` executable.

## 1. Discover sources and endpoints via help and version

```gherkin
@UC-1 @D11
Scenario: Printing the CLI version
  Given the govdata CLI is available
  When a CLI User runs govdata with --version
  Then the package version is printed to stdout, stderr is empty, and the exit code is 0

@UC-2 @D11 @D20 @D33
Scenario: Showing top-level help with --help
  Given one or more Data Sources are registered in the Source Catalog
  When a CLI User runs govdata with --help
  Then human-readable top-level help listing registered Data Sources, aliases, credential requirements, Endpoint counts, and global flags is printed to stdout, stderr is empty, and the exit code is 0

@UC-2 @D11 @D33
Scenario: Showing top-level help when invoked with no arguments
  Given one or more Data Sources are registered in the Source Catalog
  When a CLI User runs bare govdata with no arguments
  Then the same top-level help text is printed to stdout, stderr is empty, and the exit code is 0

@UC-2 @D6 @D11 @D29 @D34 @I1
Scenario: Emitting machine-readable top-level discovery metadata with --help --json
  Given one or more Data Sources are registered in the Source Catalog
  When an AI Agent runs govdata with --help --json
  Then compact JSON containing the CLI name, version, and registered Data Source summaries is printed to stdout, stderr is empty, and the exit code is 0

@UC-3 @D6 @D11 @D20 @D33 @I1
Scenario: Showing source-level help by canonical Data Source name
  Given a Data Source is registered with one or more Endpoints
  When a CLI User runs govdata targeting that Data Source with --help
  Then human-readable source help listing its canonical name, aliases, credential requirement, and Endpoints is printed to stdout, stderr is empty, and the exit code is 0

@UC-3 @D6 @D11 @D20 @D33 @I1
Scenario: Showing source-level help when a Data Source is invoked without an Endpoint
  Given a Data Source is registered with one or more Endpoints
  When a CLI User runs govdata with only that Data Source name or alias
  Then human-readable source help for the canonical Data Source is printed to stdout, stderr is empty, and the exit code is 0

@UC-3 @D6 @D11 @D20 @D29 @D34 @I1
Scenario: Emitting machine-readable source discovery metadata via an alias
  Given a Data Source is registered with an alias and one or more Endpoints
  When an AI Agent runs govdata targeting that alias with --help --json
  Then compact JSON reporting the canonical Data Source name, aliases, credential requirement, and Endpoint summaries is printed to stdout, stderr is empty, and the exit code is 0

@UC-4 @D6 @D11 @D20 @I1
Scenario: Showing endpoint-level help derived from the Endpoint schema
  Given a Data Source exposes an Endpoint with typed parameters, allowed values, bounds, pagination support, and response fields
  When a CLI User runs govdata targeting that Data Source and Endpoint with --help
  Then human-readable endpoint help showing its description, pagination support, schema-derived parameter flags and constraints, and response fields is printed to stdout, stderr is empty, and the exit code is 0

@UC-4 @D6 @D11 @D20 @D29 @D34 @I1
Scenario: Emitting machine-readable endpoint discovery metadata with --help --json
  Given a Data Source exposes an Endpoint with typed parameters, pagination support, and response fields
  When an AI Agent runs govdata targeting that Data Source or alias and Endpoint with --help --json
  Then compact JSON reporting the canonical Data Source name, Endpoint name, description, pagination metadata, schema-derived parameters, and response fields is printed to stdout, stderr is empty, and the exit code is 0
```

## 2. Parse and validate flag-only invocations

```gherkin
@UC-5 @D6 @D11 @D15 @D30 @I1
Scenario: Mapping kebab-case and snake_case long flags to Endpoint parameters
  Given an Endpoint declares multi-word parameters
  When a CLI User passes parameters using --kebab-case or exact --snake_case flags in either space-separated or equals-separated form
  Then each flag resolves to its declared Endpoint parameter and executes the Query

@UC-5 @D6 @D15 @D30
Scenario: Preserving leading-zero string values from CLI flags
  Given an Endpoint declares a string identifier parameter
  When a CLI User passes a leading-zero numeric string flag value
  Then the leading zeros are preserved intact through validation and request construction

@UC-5 @D15 @D30
Scenario: Parsing repeated and comma-separated flags for list parameters
  Given an Endpoint declares a list parameter
  When a CLI User passes repeated or comma-separated list flags (including mixed forms)
  Then all list tokens are parsed into the list parameter with empty-token validation preserved

@UC-5 @D15 @D30
Scenario: Parsing bare flags for boolean parameters
  Given an Endpoint declares a boolean parameter
  When a CLI User passes a bare boolean flag without a value
  Then the bare boolean flag is parsed as true

@UC-6 @D11 @D30 @D35
Scenario: Refusing single-letter short flags locally
  Given a CLI User passes a short flag starting with a single hyphen
  When govdata parses the invocation
  Then the command fails locally before any upstream call with a plain-text error and recovery hint on stderr, empty stdout, and exit code 1

@UC-6 @D11 @D30 @D35
Scenario: Refusing extra positional arguments beyond source and endpoint
  Given a CLI User passes a positional argument after the Data Source and Endpoint
  When govdata parses the invocation
  Then the command fails locally before any upstream call with a plain-text error and recovery hint on stderr, empty stdout, and exit code 1

@UC-6 @D30 @D35
Scenario: Refusing a value-taking flag with a missing value
  Given a CLI User passes a global or parameter flag requiring a value at the end of the argument list
  When govdata parses the invocation
  Then the command fails locally before any upstream call with a plain-text error on stderr, empty stdout, and exit code 1

@UC-6 @D29 @D33 @D35
Scenario: Refusing conflicting --json and non-json --format flags
  Given a CLI User passes both --json and a non-json --format option
  When govdata parses the invocation
  Then the command fails locally before any upstream call with a plain-text error on stderr, empty stdout, and exit code 1

@UC-6 @D31 @D33 @D35
Scenario: Refusing --max-pages when --all is not set
  Given a CLI User passes --max-pages without --all
  When govdata parses the invocation
  Then the command fails locally before any upstream call with a plain-text error on stderr, empty stdout, and exit code 1

@UC-6 @D7 @D11 @D35
Scenario: Refusing an unrecognized --format value
  Given a CLI User passes a --format value outside json, markdown, csv, and summary
  When govdata parses the invocation
  Then the command fails locally before any upstream call with a plain-text error on stderr, empty stdout, and exit code 1

@UC-6 @D11 @D33 @D35
Scenario: Refusing extra arguments or flags alongside --version
  Given a CLI User passes additional arguments or flags alongside --version
  When govdata parses the invocation
  Then the command fails locally before any upstream call with a plain-text error and recovery hint on stderr, empty stdout, and exit code 1

@UC-6 @D11 @D33 @D35
Scenario: Refusing flags other than --json alongside --help
  Given a CLI User passes a query or formatting flag other than --json alongside --help
  When govdata parses the invocation
  Then the command fails locally before any upstream call with a plain-text error and recovery hint on stderr, empty stdout, and exit code 1

@UC-6 @D30 @D35
Scenario: Refusing duplicate value-taking global flags locally
  Given a CLI User repeats a value-taking global flag such as --format or --max-pages
  When govdata parses the invocation
  Then the command fails locally before any upstream call with a plain-text error on stderr, empty stdout, and exit code 1

@UC-6 @D30 @D35
Scenario: Refusing duplicate non-list Endpoint parameter flags locally
  Given an Endpoint declares a non-list parameter
  When a CLI User repeats that parameter flag using the same spelling or mixed kebab-case and snake_case spellings
  Then the command fails locally before any upstream call with a plain-text error on stderr, empty stdout, and exit code 1

@UC-6 @D11 @D30 @D35
Scenario: Refusing Endpoint parameter flags placed before source and endpoint
  Given a CLI User places a non-global parameter flag before the Data Source or Endpoint name
  When govdata parses the invocation
  Then the command fails locally before any upstream call with a plain-text error on stderr, empty stdout, and exit code 1

@UC-7 @D6 @D35 @D36 @I2
Scenario: Refusing an unknown Endpoint parameter flag locally
  Given an Endpoint declares a closed parameter schema
  When a CLI User passes an unrecognized parameter flag
  Then the command fails locally before any upstream call with a plain-text error naming the unknown parameter and a Next step hint on stderr, empty stdout, and exit code 1

@UC-7 @D6 @D15 @D35 @D36
Scenario: Refusing a missing required Endpoint parameter locally
  Given an Endpoint requires a parameter
  When a CLI User invokes that Endpoint without supplying the required parameter flag
  Then the command fails locally before any upstream call with a plain-text error naming the missing parameter and a Next step hint on stderr, empty stdout, and exit code 1
```

## 3. Execute and format single-page queries

```gherkin
@UC-8 @D7 @D11 @D20 @D22 @D29
Scenario: Executing a single-page Query emits compact canonical JSON by default
  Given a registered Data Source Endpoint returns validated records with Page Info and provenance URLs
  When a CLI User runs govdata targeting that Data Source or alias and Endpoint without --format
  Then compact canonical JSON stamped with the canonical Data Source name is printed to stdout, stderr is empty, and the exit code is 0

@UC-8 @D29
Scenario: Executing a Query with --json shorthand emits compact canonical JSON
  Given a registered Data Source Endpoint returns validated records
  When a CLI User runs govdata with --json
  Then compact canonical JSON is printed to stdout, stderr is empty, and the exit code is 0

@UC-9 @D7 @D11 @D19
Scenario: Formatting a Query Result as Markdown via --format markdown
  Given a registered Data Source Endpoint returns records or nested structured data
  When a CLI User runs govdata with --format markdown
  Then Markdown output using tabular column unions or the Endpoint's dedicated structured renderer is printed to stdout, stderr is empty, and the exit code is 0

@UC-9 @D7 @D11 @D19
Scenario: Formatting a Query Result as CSV via --format csv
  Given a registered Data Source Endpoint returns records or nested structured data
  When a CLI User runs govdata with --format csv
  Then RFC 4180 CSV output is printed to stdout, stderr is empty, and the exit code is 0

@UC-9 @D7 @D11 @D19
Scenario: Formatting a Query Result as summary text via --format summary
  Given a registered Data Source Endpoint returns records or nested structured data
  When a CLI User runs govdata with --format summary
  Then a single-line summary is printed to stdout, stderr is empty, and the exit code is 0

@UC-10 @D7 @D19 @D24 @D32 @D36
Scenario: Attaching nextStep to empty JSON Query Result metadata
  Given an Endpoint returns zero records
  When a CLI User runs govdata with JSON output
  Then stdout emits the canonical JSON envelope with empty data and an actionable nextStep hint in meta, stderr is empty, and the exit code is 0

@UC-10 @D19 @D24 @D32 @D36
Scenario: Printing an advisory Next step hint on stderr for empty non-JSON results
  Given an Endpoint returns zero records
  When a CLI User runs govdata with --format markdown, csv, or summary without --quiet
  Then stdout emits the exact empty-result formatted output, stderr prints an advisory Next step hint, and the exit code is 0

@UC-10 @D11 @D32
Scenario: Suppressing advisory stderr hints with --quiet
  Given an Endpoint returns zero records
  When a CLI User runs govdata with --format markdown and --quiet
  Then stdout emits the formatted empty-result output, stderr is empty, and the exit code is 0
```

## 4. Paginate with opt-in `--all` and `--max-pages`

```gherkin
@UC-11 @D5 @D13 @D16 @D31 @I4
Scenario: Collecting multiple pages with --all
  Given a paginated Endpoint spans multiple pages
  When a CLI User runs govdata with --all
  Then all pages up to the cap are collected and rendered in the selected format on stdout with exit code 0

@UC-11 @D5 @D13 @D16 @D31 @I4
Scenario: Bounding --all collection with --max-pages
  Given a paginated Endpoint has more pages than the requested page cap
  When a CLI User runs govdata with --all and --max-pages
  Then collection stops at the cap and emits the collected records marked as truncated with hasMore true and the next continuation preserved on stdout with exit code 0

@UC-11 @D21 @D31 @D35 @D36
Scenario: Refusing --all upfront on a non-paginated Endpoint
  Given an Endpoint does not declare pagination support
  When a CLI User runs govdata targeting that Endpoint with --all
  Then the command fails locally before any upstream call with a plain-text error and recovery hint on stderr, empty stdout, and exit code 1
```

## 5. Report errors and run the static `govdata` binary

```gherkin
@UC-12 @D8 @D24 @D33 @D35 @D36
Scenario: Suggesting a close Data Source name on an unknown source typo
  Given registered Data Sources exist in the Source Catalog
  When a CLI User runs govdata with a misspelled Data Source name
  Then stderr prints the available Data Sources, a Did you mean suggestion, and a Next step hint, stdout is empty, and the exit code is 1

@UC-12 @D8 @D20 @D24 @D33 @D35 @D36
Scenario: Suggesting a close registered alias on a Data Source alias typo
  Given a registered Data Source defines an alias in the Source Catalog
  When a CLI User runs govdata with a misspelled or differently cased alias
  Then stderr prints the available Data Sources, a Did you mean suggestion for the closest matching alias, and a Next step hint, stdout is empty, and the exit code is 1

@UC-12 @D8 @D24 @D33 @D35 @D36
Scenario: Suggesting a close Endpoint name on an unknown endpoint typo
  Given a registered Data Source exposes multiple Endpoints
  When a CLI User runs govdata with that Data Source or alias and a misspelled Endpoint name
  Then stderr prints the available Endpoints for the canonical Data Source, a Did you mean suggestion, and a Next step hint, stdout is empty, and the exit code is 1

@UC-12 @D8 @D24 @D35 @D36 @I3
Scenario: Reporting a missing required credential with exit code 1 and an environment variable hint
  Given a Data Source requires an environment credential that is unset
  When a CLI User runs govdata targeting that Data Source
  Then stderr prints a redacted authentication error and a Next step hint naming the environment variable, stdout is empty, and the exit code is 1

@UC-12 @D8 @D35 @I3
Scenario: Redacting secrets in CLI stderr errors on upstream authentication failure
  Given an authenticated Data Source fails upstream with an error echoing the configured secret
  When a CLI User runs govdata targeting that Data Source
  Then stderr prints the error with the secret completely redacted, stdout is empty, and the exit code is 1

@UC-12 @D8 @D17 @D24 @D35 @D36
Scenario: Exiting with code 2 on an unrecoverable rate limit
  Given an upstream Data Source fails with an unrecoverable rate limit
  When a CLI User runs govdata targeting that Data Source
  Then stderr prints the plain-text rate-limit error and Next step hint, stdout is empty, and the exit code is 2

@UC-12 @D8 @D18 @D24 @D35 @D36
Scenario: Exiting with code 2 on an upstream HTTP or schema error
  Given an upstream Data Source fails with a non-retryable upstream HTTP error or response schema mismatch
  When a CLI User runs govdata targeting that Data Source
  Then stderr prints the plain-text upstream error and Next step hint, stdout is empty, and the exit code is 2

@UC-12 @D8 @D13 @D24 @D35 @D36
Scenario: Exiting with code 2 on a transport timeout
  Given a request to an upstream Data Source times out
  When a CLI User runs govdata targeting that Data Source
  Then stderr prints the plain-text timeout error and Next step hint, stdout is empty, and the exit code is 2

@UC-12 @D8 @D24 @D35 @D36
Scenario: Exiting with code 2 on a transport network failure
  Given a request to an upstream Data Source fails at the network layer
  When a CLI User runs govdata targeting that Data Source
  Then stderr prints the plain-text network error and Next step hint, stdout is empty, and the exit code is 2

@UC-12 @D8 @D35 @I3
Scenario: Exiting with code 3 on an unexpected internal error
  Given an unexpected runtime exception occurs while executing a CLI invocation
  When govdata handles the failure
  Then stderr prints a redacted plain-text internal error, stdout is empty, and the exit code is 3

@UC-13 @D1 @D11 @D34
Scenario: Printing the package version through the runnable govdata executable
  Given the runnable govdata CLI binary is wired to the static Source Catalog
  When a CLI User or AI Agent runs the govdata binary with --version
  Then the package version is printed to stdout, stderr is empty, and the exit code is 0

@UC-13 @D1 @D9 @D34
Scenario: Listing statically registered Data Sources through the runnable govdata executable with --help
  Given the runnable govdata CLI binary is wired to the static Source Catalog
  When a CLI User or AI Agent runs the govdata binary with --help
  Then human-readable help surfacing registered Data Sources including doge is printed to stdout with exit code 0

@UC-13 @D1 @D9 @D34
Scenario: Emitting machine-readable catalog discovery through the runnable govdata executable with --help --json
  Given the runnable govdata CLI binary is wired to the static Source Catalog
  When a CLI User or AI Agent runs the govdata binary with --help --json
  Then compact JSON surfacing registered Data Sources including doge is printed to stdout with exit code 0

@UC-13 @D1 @D4 @D34 @I6
Scenario: Executing a live read-only Query through the runnable govdata executable
  Given a Maintainer invokes the runnable govdata binary against the live DOGE API
  When the Maintainer runs a read-only DOGE query with CLI flags and output formats
  Then the binary prints validated formatted output to stdout and exits 0
```
