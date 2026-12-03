# TypeScript workflow tests (`test/workflows/`)

HTTP integration tests that drive portal-oriented API clients in `../helpers/`. They require a running API and seeded users (e.g. `exporter_test`, `ecta_admin`).

| File | Role |
|------|------|
| `01-exporter-workflow.test.ts` | Exporter portal |
| `02-ecta-workflow.test.ts` | ECTA portal |
| `03-banks-workflow.test.ts` | Banks portal |
| `04-nbe-workflow.test.ts` | NBE portal |
| `05-all-portals.test.ts` | Customs, shipping, ECX smoke |

**Orchestrator:** `../run-all-workflows.ts`

**Authoritative E2E:** `../e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh` — use for release gates and workflow documentation updates.