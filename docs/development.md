# Development

## Prerequisites

- Docker (Fabric compose, chaincode CCAAS)
- Node.js 20+ (`api/`, `ui/`)
- Go (chaincode builds; bootstrap scripts install toolchain when needed)

**Linux and Windows:** primary automation is bash (`start-all.sh`). See [linux.md](./linux.md) for distro notes, `GO_CBC_ROOT`, and Windows `.bat` wrappers.

## Start / stop

```bash
./start-all.sh    # Fabric, deploy coffee, Postgres, API :3001, UI :3000
./stop-all.sh
```

Cloud agents: `.cursor/cloud-agent-bootstrap.sh` and `bash .cursor/verify-system-ready.sh`.

## Environment

- `api/.env` from `api/.env.example`
- `ui/.env` from `ui/.env.example`
- `CECBS_E2E_TEST=1` for automated test runs (auth rate limits)

## Code layout conventions

- API routes: one file per domain under `api/src/routes/`, mounted in `server.ts`
- UI portals: `ui/src/components/portals/` + `ui/src/pages/portals/`
- Chaincode changes require redeploy (see `scripts/` approve/commit helpers)

## Operational scripts

The `scripts/` directory contains many one-off shell and SQL utilities (deploy, diagnose, seed). **Script contents are unchanged** by the documentation refresh; only `scripts/README.md` indexes them. Do not treat old filenames as workflow truth — prefer `docs/workflows.md` and `test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh`.

## Contributing documentation

Edit files under `docs/` only. Do not add duplicate “COMPLETE” or session summary markdown at repo root. API behavior: update `docs/workflows.md` when the canonical E2E script changes.

See also [deployment.md](./deployment.md), [frontend.md](./frontend.md), [repository-map.md](./repository-map.md), and [extended-modules.md](./extended-modules.md).