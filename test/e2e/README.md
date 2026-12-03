# End-to-end tests (`test/e2e/`)

## Canonical script

**`COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh`** — single strict pass/fail run from portal auth through payment **SETTLED**. Stage outline matches [../../docs/workflows.md](../../docs/workflows.md).

```bash
./start-all.sh
bash .cursor/verify-system-ready.sh
bash test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh
```

## Focused scripts

| Script | Scope |
|--------|--------|
| `exporter-individual-application.sh` | Public individual apply, applicant docs, ECTA approve |

## Environment

- `API_BASE=http://localhost:3001/api/v1`
- `CECBS_E2E_TEST=1` (exported by scripts)
- NBE USD rate: `scripts/set-nbe-initial-data.sh` (bootstrap)

No warning lines are emitted on success; any failure exits with `✗ ERROR`.