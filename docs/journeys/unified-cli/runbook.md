# Runbook: unified-cli

This runbook covers manual checks that require a person (running the compiled/executable CLI binary against the live
network, inspecting terminal rendering, or checking process exit codes directly). Everything that can be automated
offline belongs in the scenarios listed below. Write each check as a short, natural sentence stating what to do and
what to observe (`action → expected result`), citing the [acceptance criteria](acceptance-criteria.md) and any `D#`,
`U#`, or `I#` ids in brackets.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

All external systems are mocked in memory starting from their fixtures; run `reset` to restore them.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/unified-cli/01-discovery-and-help.txt` | CLI `--version`, bare and three-level `--help` / `--help --json`, alias resolution, typo suggestions with `Next step:` hints, and discovery syntax error refusals [UC-1, UC-2, UC-3, UC-4, UC-6, UC-12] |
| `scenarios/unified-cli/02-query-and-formatting.txt` | Flag-only single-page query execution (`--kebab-case`/`--snake_case`, `--flag=value`, leading zeros, repeated lists, bare booleans), `--format json\|markdown\|csv\|summary` and `--json`, empty-result `nextStep` and `--quiet`, secret redaction, and semantic exit codes `0`/`1`/`2` [UC-5, UC-6, UC-7, UC-8, UC-9, UC-10, UC-12] |
| `scenarios/unified-cli/03-pagination-and-bin.txt` | Opt-in `--all` / `--max-pages <n>` bounded pagination across page and offset Endpoints, truncation metadata without fabricated totals, empty trailing and first pages, mid-stream failure exit `2`, and upfront non-paginated refusal exit `1` [UC-10, UC-11, UC-12] |

```bash
bun run harness run scenarios/unified-cli
```

## By hand

### 1. Runnable `govdata` executable

- [ ] Run `bun run govdata -- --version` → prints the package SemVer version on `stdout` and exits `0`. [UC-1, UC-13, D11]
- [ ] Run `bun run govdata -- --help --json` → prints valid single-line JSON listing `doge` on `stdout` and exits `0`. [UC-2, UC-13, D34]
- [ ] Run `bun run govdata -- doge grants --per-page 2 --format markdown` against live `https://api.doge.gov` → prints a Markdown table of two cancelled grants with `verify_url` on `stdout` and exits `0`. [UC-9, UC-13, D4, I6]
- [ ] Run `bun run govdata -- doge grants --per-page 2 --all --max-pages 2 --format summary` against live `https://api.doge.gov` → prints a truncated 4-result summary on `stdout` and exits `0`. [UC-11, UC-13, D31]
- [ ] Run `bun run govdata -- dog` → prints available Data Sources, `Did you mean "doge"?`, and a `Next step:` hint on `stderr`, prints nothing on `stdout`, and exits `1`. [UC-12, UC-13, D33, D35]
