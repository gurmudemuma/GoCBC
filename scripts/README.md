# `scripts/` — operational utilities

This directory contains **shell, SQL, and Node helpers** for deployment, chaincode lifecycle, database backfill, diagnostics, and local seeding. **Script bodies are not part of the documentation refresh** and are not rewritten here.

For what the product does and in what order, use:

- [../docs/workflows.md](../docs/workflows.md) — business workflow spine
- [../test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh](../test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh) — executable proof

## Common categories (informal)

| Area | Examples in `scripts/` |
|------|-------------------------|
| Fabric / chaincode | approve, commit, package, deploy helpers |
| Database | migrations support, backfills, NBE initial data (`set-nbe-initial-data.sh`) |
| Diagnostics | API/blockchain health probes |
| Seeding / fixes | one-off data repair (use with caution in shared envs) |

Run from repository root unless a script states otherwise. Prefer idempotent/bootstrap scripts referenced in [../docs/development.md](../docs/development.md) before ad-hoc fix scripts.