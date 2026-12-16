# GoCBC — Ethiopian Coffee Export Blockchain System (CECBS)

Multi-organization platform for **exporter onboarding**, **sales contracts**, **letters of credit**, **shipments**, **customs**, **shipping**, **forex**, **SWIFT**, and **payment settlement** on Hyperledger Fabric, with a Next.js portal suite and a TypeScript API.

## Latest Updates — December 14, 2026

### Workflow reliability

- Contract approval retries reconcile a ledger-approved contract when the PostgreSQL status projection is stale.
- LC issuance waits for ECTA document-signature evidence and a committed Fabric signature transaction for each active required contract document.
- ECX lot listings fall back between Fabric and PostgreSQL, report the source, and return an explicit service error when both sources are unavailable.
- Local development uses strict `dev-mirror` workflow and per-user identity gates. The one-time, data-preserving `coffeechannel` Raft migration is documented in [deployment.md](./docs/deployment.md); the local orderers do not model independent production failure domains.

### HttpOnly Cookie Authentication & Security Enhancements

**New Features:**
- ✅ **HttpOnly Cookie Authentication** with refresh token rotation (optional, backward compatible)
- ✅ **Dual Token System**: 15-minute access tokens + 7-day refresh tokens  
- ✅ **Comprehensive Input Validation** across all API routes, services, and UI
- ✅ **Enhanced File Upload Security** with MIME validation and size limits
- ✅ **XSS Prevention** in certificate generation and form inputs

**Key Documentation:**
- 📄 [Cookie Auth Implementation Guide](./docs/COOKIE-AUTH-IMPLEMENTATION.md) - Full configuration guide
- 📄 [Implementation Summary](./docs/COOKIE-AUTH-IMPLEMENTATION-SUMMARY.md) - Quick reference
- 📄 [Validation & Security](./docs/VALIDATION-SECURITY-ENHANCEMENTS.md) - Input validation guide

**Testing:**
- 🧪 `./scripts/testing/test-cookie-auth.sh` - Automated test suite (10 tests)

---

## Documentation

**Start here:** [docs/README.md](./docs/README.md)

| Topic | File |
|-------|------|
| Architecture | [docs/architecture.md](./docs/architecture.md) |
| Workflows | [docs/workflows.md](./docs/workflows.md) |
| Portals & roles | [docs/portals-and-roles.md](./docs/portals-and-roles.md) |
| API map | [docs/api-overview.md](./docs/api-overview.md) |
| Chaincode | [docs/chaincode.md](./docs/chaincode.md) |
| Testing | [docs/testing.md](./docs/testing.md) |
| Development | [docs/development.md](./docs/development.md) |
| Deployment | [docs/deployment.md](./docs/deployment.md) |
| Frontend | [docs/frontend.md](./docs/frontend.md) |
| Repo map | [docs/repository-map.md](./docs/repository-map.md) |
| Extended APIs | [docs/extended-modules.md](./docs/extended-modules.md) |
| Linux / Git Bash | [docs/linux.md](./docs/linux.md) |

## Quick start

```bash
node scripts/run-script.js start-all.sh --mode dev
curl -fsS http://localhost:3001/health
curl -fsS http://localhost:3000/
# Run only against an isolated local/test environment:
bash test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh
```

The startup dispatcher supports Linux/macOS Bash and Windows Git Bash/WSL2.
For PowerShell or other startup options, see [docs/deployment.md](./docs/deployment.md).

- API: `http://localhost:3001` — base `/api/v1`, Swagger `/api-docs`
- UI: `http://localhost:3000`
- Channel: `coffeechannel` — chaincode `coffee` (Go, CCAAS)

## Repository layout

```
api/           REST + WebSocket gateway (Node/TypeScript)
ui/            Next.js portals and public registration
chaincodes/    Fabric chaincode (coffee)
blockchain/    Network crypto and channel config
test/          Canonical E2E and workflow tests (see docs/testing.md)
tests/         Additional ad-hoc verification scripts
scripts/       Operational shell/SQL tools (unchanged; see scripts/README.md)
docs/          Project documentation (this is the only doc tree to maintain)
```

## System status

This repository provides a local/demo workflow, not proof of production readiness
or live external-provider connectivity. The canonical E2E creates persistent
database and ledger records; run it only against an isolated test environment.
See [docs/testing.md](./docs/testing.md) and [docs/deployment.md](./docs/deployment.md)
for test scope and production integration requirements.