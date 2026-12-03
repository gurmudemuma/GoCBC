# Testing

## Canonical end-to-end

| Script | Purpose |
|--------|---------|
| `test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh` | Full export → **payment SETTLED**; strict pass/fail only |
| `test/e2e/exporter-individual-application.sh` | Exporter onboarding slice |
| `.cursor/verify-system-ready.sh` | Postgres, Fabric, IPFS, admin login |

Prerequisites: `./start-all.sh` or cloud bootstrap; NBE rate seed: `scripts/set-nbe-initial-data.sh`.

```bash
export CECBS_E2E_TEST=1   # set by E2E scripts; higher API login limits
bash test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh
```

## `test/` tree

| Area | Description |
|------|-------------|
| `test/e2e/` | Bash HTTP workflows against running API |
| `test/workflows/` | TypeScript portal workflow tests (see file headers) |
| `test/integration/` | API catalog / integration fixtures |
| `test/unit/` | Unit tests where present |
| `test/ui/` | Portal tab validation shell scripts |
| `test/scripts/` | **Legacy workflow probes** — kept as-is; prefer `test/e2e/` for truth |

Generated run logs under `test/test-results/` are not documentation; safe to delete locally.

## `tests/` (repository root)

Ad-hoc Node/shell checks (portal buttons, SWIFT build, customs JS). Use when debugging a specific portal; they do not replace the canonical E2E script.

## API tests

`api/tests/` — Node workflow scripts invoked manually or from CI where configured.

## What “green” means

E2E exit `0` and **no** warning lines: every step printed `✓` or the script exited with `✗ ERROR`. Warnings were removed intentionally so logs are unambiguous.