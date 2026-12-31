# Runbook: query-core

This runbook covers manual checks that require a person (visual inspection, a browser, a real sandbox, or a judgment
call). Everything that can be automated belongs in the scenarios listed below. Write each check as a short, natural
sentence stating what to do and what to observe (`action → expected result`), citing the
[acceptance criteria](acceptance-criteria.md) and any `D#`, `U#`, or `I#` ids in brackets.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

All external systems are mocked in memory starting from their fixtures; run `reset` to restore them.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/query-core/01-catalog-and-query.txt` | Catalog discovery, alias resolution, collision refusal, strict query validation, leading-zero preservation, upstream schema-drift detection, and canonical JSON Query Result [QC-1, QC-2, QC-3, QC-4, QC-5, QC-6, QC-9] |
| `scenarios/query-core/02-errors-auth-and-retries.txt` | Missing credential refusal, secret redaction on upstream 401/403, bounded 429/5xx retries with deterministic backoff, 60s Retry-After ceiling, daily quota immediate fail, and timeout/network transport errors [QC-7, QC-8, QC-10] |
| `scenarios/query-core/03-normalized-pagination.txt` | Normalized Page Info across page/offset/hasNext sources without fabricated totals, lazy page iteration, empty trailing-page stop, max-pages truncation & resumption, and mid-stream error propagation [QC-11, QC-12] |
| `scenarios/query-core/04-output-formatters.txt` | JSON, Markdown (full column union, pipe/newline escaping), CSV (RFC 4180 quoting), summary text, empty-result consistency, and dedicated structured renderers for nested payloads [QC-13, QC-14] |
| `scenarios/query-core/05-provenance-urls.txt` | Optional per-row `verify_url` preservation across JSON, Markdown, and CSV, query-level `meta.verifyUrl` attachment, and omission when no verifiable upstream link exists [QC-15] |

```bash
bun run harness run scenarios/query-core
```

## By hand

`query-core` is fully exercised by unit tests, property tests, and offline harness scenarios (`I6`). Live API
verification probes begin in the `doge` journey and subsequent real Data Source journeys (`D4`).
