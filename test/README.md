# `test/` — automated verification

This directory contains the **primary test tree** for GoCBC. Project-wide testing philosophy and layout: [../docs/testing.md](../docs/testing.md).

## Canonical E2E (use this first)

| Script | What it proves |
|--------|----------------|
| `e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh` | Full spine: individual exporter apply → contract/LC → forex → shipment/docs → customs → shipping → payment **SETTLED**; reject/resubmit paths; strict pass/fail output |
| `e2e/exporter-individual-application.sh` | Public individual apply → applicant docs → ECTA approve |
| `e2e/COMPONENT-HEALTH-CHECK-V2.sh` | Component health (when present in tree) |

Requires API at `http://localhost:3001/api/v1` and `CECBS_E2E_TEST=1` (set in scripts).

## TypeScript workflow tests

`workflows/` — portal-oriented tests using `helpers/api-client` and status validators. They complement but do not replace the bash E2E:

| File | Scope |
|------|--------|
| `01-exporter-workflow.test.ts` | Exporter portal APIs and status checks |
| `02-ecta-workflow.test.ts` | ECTA admin flows |
| `03-banks-workflow.test.ts` | Bank / LC oriented calls |
| `04-nbe-workflow.test.ts` | NBE / forex oriented calls |
| `05-all-portals.test.ts` | Smoke across portal roles |

Run via `run-all-workflows.ts` or your test runner when the stack is up.

## Other folders

| Path | Notes |
|------|--------|
| `integration/` | Endpoint catalog / integration JSON; reference for API surface |
| `unit/` | Unit tests |
| `ui/` | Shell scripts validating portal tabs ([ui/README.md](./ui/README.md)) |
| `scripts/` | **Legacy** API/Fabric probes — kept unchanged; prefer `e2e/` for workflow truth |
| `test-results/` | Generated run summaries (not documentation) |

## Do not use as spec

Removed files (`API-ENDPOINTS-REFERENCE.md`, `TEST-RESULTS-SUMMARY.md`, old `test-results/*.md`) were stale. For API routes see [../docs/api-overview.md](../docs/api-overview.md) and live Swagger.