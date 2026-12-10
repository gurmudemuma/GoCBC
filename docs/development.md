# Development

## Prerequisites

- Docker (Fabric compose, chaincode CCAAS)
- Node.js 20+ (`api/`, `ui/`)
- Go (chaincode builds; bootstrap scripts install toolchain when needed)

**Linux and macOS:** primary automation is Bash (`start-all.sh`); macOS users need Bash 4+ because several operational scripts use Bash 4 features. **Windows:** use Git Bash or WSL2 for Bash scripts, or launch them from PowerShell through the dispatcher. See [linux.md](./linux.md) for setup details.

On first startup, `start-all.sh` creates local Fabric identities only when
the corresponding Compose ledger containers and volumes do not exist. If
keys are missing for an existing ledger, it stops rather than replacing those
identities; restore their matching backup or explicitly reset the development
network yourself. It also creates the ignored local API Fabric connection
file from [api/.env.blockchain.fixed.example](../api/.env.blockchain.fixed.example)
and prepares local CCAAS TLS material.

Before updating an existing checkout to a revision that removes the previously
tracked generated identities, back up `blockchain/organizations/` outside the
repository and restore it after the update. Existing ledger volumes require
their original matching identity material; the startup guard will refuse to
replace missing identities when it detects those volumes.

## Start / stop

```bash
node scripts/run-script.js start-all.sh    # Fabric, coffee chaincode, API :3001, UI :3000
node scripts/run-script.js stop-all.sh
```

The dispatcher resolves scripts from the checkout, selects Bash/PowerShell on the host, and uses Git Bash or WSL2 for Bash scripts on Windows. Bash launches receive `GO_CBC_ROOT` and the shared portability helpers. From native PowerShell:

```powershell
.\scripts\run-script.ps1 start-all.sh
.\scripts\run-script.ps1 deploy-chaincode.sh --help
```

If PowerShell's execution policy blocks the wrapper, use `node scripts/run-script.js <script> [arguments...]` from PowerShell. On Windows Command Prompt, use `scripts\run-script.bat <script> [arguments...]`. Legacy `.bat` files remain Windows-specific; on Linux/macOS the dispatcher runs a same-name `.sh` or `.ps1` counterpart when present and reports an error when none exists. Script-specific prerequisites (Docker, Go, Node.js, and any service dependencies) still apply.

This dispatcher does not emulate host services: nginx/systemd/apt maintenance scripts remain Linux-specific, and scripts that require a service or platform tool must be run only where that prerequisite exists.

## Environment

- `api/.env` from `api/.env.example`
- `ui/.env` from `ui/.env.example`
- `CECBS_E2E_TEST=1` for automated test runs (auth rate limits)

For production-parity local runs, use dev mirror mode in `api/.env`:
- `CECBS_DEPLOYMENT_PROFILE=dev-mirror`
- `FABRIC_REQUIRED=true`
- `SKIP_SERVICE_CHARGES=false`
- `CBE_BIRR_MOCK_ENABLED=false`
- `SWIFT_MOCK_SEND_ENABLED=false`
- `SWIFT_SIMULATION_ENABLED=false`

## Code layout conventions

- API routes: one file per domain under `api/src/routes/`, mounted in `server.ts`
- UI portals: `ui/src/components/portals/` + `ui/src/pages/portals/`
- Chaincode changes require redeploy (see `scripts/` approve/commit helpers)

## Operational scripts

The `scripts/` directory contains one-off shell and SQL utilities (deploy, diagnose, seed). Do not treat old filenames as workflow truth — prefer `docs/workflows.md` and the maintained E2E scripts under `test/e2e/`.

## Contributing documentation

Edit files under `docs/` only. Do not add duplicate “COMPLETE” or session summary markdown at repo root. API behavior: update `docs/workflows.md` when the canonical E2E script changes.

See also [deployment.md](./deployment.md), [frontend.md](./frontend.md), [repository-map.md](./repository-map.md), and [extended-modules.md](./extended-modules.md).