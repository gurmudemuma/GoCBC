# GoCBC (CECBS) documentation

GoCBC is the **Ethiopian Coffee Export Consortium Blockchain System (CECBS)**: a multi-organization platform for registering exporters, recording sales contracts and letters of credit on Hyperledger Fabric, managing shipments through customs and shipping, and settling export payments with NBE forex rules and SWIFT messaging.

This folder is the **canonical project documentation**. Historical status reports and duplicate guides were removed; use these files and the living code (`api/`, `ui/`, `chaincodes/coffee/`, `test/e2e/`).

| Document | Contents |
|----------|----------|
| [architecture.md](./architecture.md) | Runtime stack, repos, Fabric channel, data stores |
| [workflows.md](./workflows.md) | Export-to-payment lifecycle and rejection/resubmit paths |
| [portals-and-roles.md](./portals-and-roles.md) | UI portals, JWT roles, applicants |
| [api-overview.md](./api-overview.md) | `/api/v1` route map and integration pattern |
| [chaincode.md](./chaincode.md) | `coffee` chaincode domains on `coffeechannel` |
| [testing.md](./testing.md) | How to run and what each test tree covers |
| [development.md](./development.md) | Local setup, env, operational scripts |

**Quick start**

```bash
./start-all.sh
bash .cursor/verify-system-ready.sh
bash test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh
```

**Related (not replaced here)**

- Interactive API: `http://localhost:3001/api-docs` (Swagger)
- Nginx deployment notes: `nginx-configs/README.md`
- Shell automation: `scripts/` (binaries unchanged; see `scripts/README.md` for index only)