# Repository map

Top-level layout of GoCBC (CECBS). Canonical docs live in `docs/`; this file is the directory index.

```
/workspace (repo root)
├── api/                 Node/TypeScript REST API + Fabric gateway
├── ui/                  Next.js portals and public pages
├── chaincodes/coffee/   Go chaincode (CCAAS)
├── blockchain/          Fabric crypto, channel config, profiles
├── config/              Shared app/org configuration
├── builders/            External chaincode builder assets
├── docker-compose-fabric.yml
├── start-all.sh         One-shot local stack
├── scripts/             Ops, Fabric, DB, data seed (see scripts/README.md)
├── test/                E2E, integration, workflows (see docs/testing.md)
├── tests/               Additional automated tests
├── docs/                Canonical documentation (you are here)
├── nginx-configs/       Production nginx conf + deploy script
├── .cursor/             Agent verify scripts (e.g. verify-system-ready.sh)
├── kubo/                IPFS (Kubo) reference or local binary layout
├── deploy-to-coffeex-cbe.sh
└── README.md            Project entry → docs/
```

## `api/`

| Subpath | Purpose |
|---------|---------|
| `src/server.ts` | Express bootstrap, route mounts, Swagger |
| `src/routes/` | Domain REST handlers |
| `src/services/` | Fabric, DB, email, approvals |
| `src/middleware/` | JWT auth, audit |
| `migrations/` | PostgreSQL schema |
| `public/samples/` | Sample markdown files for UI download |

## `ui/`

See `docs/frontend.md`. Source under `ui/src/pages` and `ui/src/components`.

## `chaincodes/coffee/`

Single Go contract for `coffeechannel`; domains match `docs/chaincode.md`.

## `blockchain/` + Fabric

Artifacts and scripts to run peers/orderer; not application business logic.

## `test/`

| Subpath | Purpose |
|---------|---------|
| `e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh` | Canonical full workflow (export → payment SETTLED) |
| `e2e/exporter-individual-application.sh` | Public apply smoke |
| `workflows/` | TypeScript workflow tests |
| `integration/`, `scripts/` | Older/smoke scripts (comments point to docs/workflows.md) |

## `archive/`

Historical deploy logs and backups only — not documentation. Do not add new docs here.

## Ignored / ephemeral (typical)

`node_modules/`, Fabric channel block churn, `.last_deployed`, local `go.sum` experiments — avoid committing unless intentional.