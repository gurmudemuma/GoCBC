# `tests/` — ad-hoc verification (repository root)

This folder is **separate from** `test/`, which holds the **canonical** E2E script under `test/e2e/`.

## Purpose

Shell and Node scripts here were added for **targeted debugging**: portal tab clicks, customs UI flows, SWIFT build checks, blockchain identity probes, and similar one-off exercises. They assume a running stack (`./start-all.sh`) and correct admin credentials.

## When to use what

| Need | Use |
|------|-----|
| Prove full export → payment SETTLED | `test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh` |
| Prove onboarding only | `test/e2e/exporter-individual-application.sh` |
| Debug one portal or endpoint | Scripts in this `tests/` folder |
| Understand workflows | [../docs/workflows.md](../docs/workflows.md) |

## Conventions

- Many files are `.js` or `.sh` with hard-coded ids from past runs — treat output as diagnostic, not as CI gates.
- Do not add duplicate “completion summary” markdown here; update [../docs/testing.md](../docs/testing.md) if you add a regularly run script worth documenting.