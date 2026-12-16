# Testing

## Canonical end-to-end

| Script | Purpose |
|--------|---------|
| `test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh` | Exporter onboarding through **payment repatriation and contract closure**, with linked ECX, EUDR, phytosanitary, border crossing, courier, insurance, and module read checks |
| `test/e2e/exporter-individual-application.sh` | Exporter onboarding slice |

The previously referenced `.cursor/verify-system-ready.sh` is not present in
this checkout. Check runtime health with:

```bash
curl -fsS http://localhost:3001/health
curl -sS -o /dev/null -w 'UI HTTP %{http_code}\n' http://localhost:3000/
```

The canonical E2E script also verifies portal-role authentication. It exercises
the principal documented workflows but is not a route-by-route test of every
endpoint, role, or rejection branch.

Prerequisites: `./start-all.sh` or cloud bootstrap; NBE rate seed: `scripts/set-nbe-initial-data.sh`.

Run the canonical E2E only against an isolated local/test environment. It
creates users and business records in the configured database and ledger and
does not clean those records up. Its payment and SWIFT steps exercise the
configured local workflow; they do not prove live provider connectivity or
production readiness.
The run links the released ECX lot and verified EUDR record to its canonical
shipment; EUDR verification updates the shipment's ledger and database mirror.
Phytosanitary, border-crossing, courier, and insurance records use that same
shipment. The insurance claim is filed after delivery and before contract
closure, using only the test policy created by that run. Market, warehouse,
logistics, permit, and compliance checks are read-only.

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

The API Jest suite contains focused unit and route tests; it does not simulate the full business workflow. Run it from `api/` with `npm test -- --runInBand`. The canonical Bash E2E above is the workflow test and must use an isolated test environment.

The former one-step `POST /banking/lc/issue` endpoint now returns `409` because it bypassed checker approval. LC success-path tests must use the request, checker-approval, and `/banking/lc/:lcID/issue` stages; older ad-hoc scripts that post directly to `/banking/lc/issue` are no longer valid success-path tests.

## What “green” means

E2E exit `0` and **no** warning lines: every step printed `✓` or the script exited with `✗ ERROR`. Warnings were removed intentionally so logs are unambiguous.