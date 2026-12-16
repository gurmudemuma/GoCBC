# GoCBC (CECBS) documentation

GoCBC is the **Ethiopian Coffee Export Consortium Blockchain System (CECBS)**: a multi-organization platform for registering exporters, recording sales contracts and letters of credit on Hyperledger Fabric, managing shipments through customs and shipping, and settling export payments with NBE forex rules and SWIFT messaging.

This folder is the **canonical project documentation**. Historical status reports and duplicate guides were removed; use these files and the living code (`api/`, `ui/`, `chaincodes/coffee/`, `test/e2e/`).

| Document | Contents |
|----------|----------|
| [architecture.md](./architecture.md) | Runtime stack, repos, Fabric channel, data stores |
| [workflows.md](./workflows.md) | Export-to-payment lifecycle and rejection/resubmit paths |
| [portals-and-roles.md](./portals-and-roles.md) | UI portals, JWT roles, applicants |
| [rbac-role-activity-matrix.md](./rbac-role-activity-matrix.md) | Segregated maker/checker/approver role model and activity ownership |
| [who-can-approve-what-checklist.md](./who-can-approve-what-checklist.md) | One-page operations checklist for approval authority |
| [api-overview.md](./api-overview.md) | `/api/v1` route map and integration pattern |
| [chaincode.md](./chaincode.md) | `coffee` chaincode domains on `coffeechannel` |
| [testing.md](./testing.md) | How to run and what each test tree covers |
| [development.md](./development.md) | Local setup, env, operational scripts |
| [deployment.md](./deployment.md) | Nginx, Fabric compose, production deploy |
| [frontend.md](./frontend.md) | Next.js portals and public applicant pages |
| [repository-map.md](./repository-map.md) | Top-level directory index |
| [extended-modules.md](./extended-modules.md) | ECX, SWIFT, post-delivery, NBE extras |
| [linux.md](./linux.md) | Linux/Git Bash setup, portable paths, Windows parity |

**Quick start**

```bash
./start-all.sh
# Confirm the API and UI respond:
curl -fsS http://localhost:3001/health
curl -fsS http://localhost:3000/
# Run only against an isolated local/test environment:
bash test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh
```

**Related**

- Interactive API: `http://localhost:3001/api-docs` (Swagger)
- Nginx config files: `nginx-configs/` (see [deployment.md](./deployment.md))
- Shell automation: `scripts/` (see `scripts/README.md` for index only)