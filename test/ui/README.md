# `test/ui/` — portal tab validation

Shell scripts that log in as each organization’s admin and **HTTP-check** portal tab endpoints against the API. They validate that configured tabs return expected shapes, not full business workflows.

## Scripts

| Script | Role |
|--------|------|
| `PORTAL-TAB-DATA-VALIDATION.sh` | Tab endpoint checks per portal |
| `RUN-PORTAL-VALIDATION.sh` | Wrapper to run validation suite |

## Scope

- **In scope:** authenticated GET/POST smoke against routes referenced by UI tabs.
- **Out of scope:** Ledger state machines, payment SETTLED, LC/forex ordering — use `../e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh`.

## Prerequisites

- API `http://localhost:3001/api/v1`
- Seed users (e.g. `ecta_admin`, `bank_admin`, …) from your environment bootstrap

See [../../docs/portals-and-roles.md](../../docs/portals-and-roles.md) for portal ↔ role mapping.