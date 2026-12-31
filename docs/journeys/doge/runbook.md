# Runbook: doge

This runbook covers manual checks that require a person (live external API verification, visual inspection, or a
judgment call). Everything that can be automated offline belongs in the scenarios listed below. Write each check as a
short, natural sentence stating what to do and what to observe (`action → expected result`), citing the
[acceptance criteria](acceptance-criteria.md) and any `D#`, `U#`, or `I#` ids in brackets.

## Before you start

```bash
bun install
bun run harness        # interactive; type help
```

All external systems are mocked in memory starting from real-response contract fixtures; run `reset` to restore them.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/doge/01-savings-endpoints.txt` | DOGE Source Catalog discovery, Endpoint inspection, `grants`/`contracts`/`leases` queries, sorting, OpenAPI bounds validation, normalized pagination, `meta.verifyUrl` and per-row `verify_url` mapping, defensive null beta fields, and upstream error/retry/drift handling [DG-1, DG-2, DG-3, DG-4, DG-5, DG-6, DG-7] |
| `scenarios/doge/02-payments-and-statistics.txt` | Complete 5-endpoint DOGE discovery, `payments` querying/pagination with paired `filter`/`filter_value` validation, `statistics` nested counts with upfront pagination refusal, and dedicated Markdown/CSV/summary structured formatters [DG-1, DG-2, DG-6, DG-8, DG-9, DG-10, DG-11] |
| `scenarios/doge/03-facade-http-and-live-probe.txt` | DOGE transport timeout and network failure mapping, pagination transport error propagation, and full five-endpoint recovery [DG-12, DG-13] |

```bash
bun run harness run scenarios/doge
```

## By hand

- [ ] Run `bun run probe:doge` against `https://api.doge.gov` → all five Endpoints (`grants`, `contracts`, `leases`,
      `payments`, and `statistics`) plus bounded pagination succeed and pass schema validation with no unexpected
      structural drift [DG-13, D4, I6].
- [ ] Compare `https://api.doge.gov/openapi.json` against the registered DOGE Endpoint parameter bounds and response
      fields → no newly added required parameters, broken enum values, or removed fields exist [DG-2, D4, D25].
