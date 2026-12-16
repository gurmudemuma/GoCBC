# `scripts/` — operational utilities

This directory contains **shell, SQL, and Node helpers** for deployment, chaincode lifecycle, database backfill, diagnostics, and local seeding.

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

Use `node scripts/run-script.js <script> [arguments...]` to dispatch Bash and PowerShell scripts consistently across platforms. On Windows, `scripts\run-script.ps1` and `scripts\run-script.bat` are convenience wrappers. The dispatcher supplies the repository root and portable shell helpers; it requires Bash 4+, Node.js, and the script's own runtime dependencies.

Some utilities intentionally target a specific host (for example nginx/systemd deployment on Linux). Prefer idempotent/bootstrap scripts referenced in [../docs/development.md](../docs/development.md) before ad-hoc fix scripts.

## NBE initial data

`set-nbe-initial-data.sh` requires current, approved USD buying and selling rates in `NBE_USD_BUYING_RATE` and `NBE_USD_SELLING_RATE`. It prompts for the NBE account interactively; non-interactive runs must provide `NBE_USERNAME` and `NBE_PASSWORD` from the deployment secret store. The script has no built-in login or rate defaults and does not apply data when required inputs are missing.
