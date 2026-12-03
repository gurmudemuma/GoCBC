# Architecture

## Purpose

CECBS coordinates Ethiopian coffee export among **ECTA**, **banks**, **NBE**, **customs**, **shipping**, **ECX**, and **exporters**. Business rules and state transitions for high-value workflows are enforced on a **Hyperledger Fabric** ledger; the API mirrors ledger state in **PostgreSQL** for queries, portals, and document metadata; **IPFS** stores encrypted document bytes referenced by hash on-chain.

## Logical layers

```
┌─────────────────────────────────────────────────────────────┐
│  ui/  Next.js (port 3000) — role portals + public apply     │
└───────────────────────────┬─────────────────────────────────┘
                            │ HTTPS / WS  →  /api/v1
┌───────────────────────────▼─────────────────────────────────┐
│  api/  Node.js + TypeScript (port 3001)                      │
│  Auth (JWT), validation, Fabric gateway, PG, IPFS            │
└───────┬─────────────────────┬─────────────────────────────┘
        │ invoke/query         │ SQL + object storage
┌───────▼──────────┐    ┌──────▼──────┐
│ Fabric           │    │ PostgreSQL   │
│ channel:         │    │ (cecbs)      │
│ coffeechannel    │    └──────────────┘
│ chaincode: coffee│    ┌──────────────┐
│ (CCAAS, Go)      │    │ IPFS (Kubo)  │
└──────────────────┘    └──────────────┘
```

## Blockchain network

| Item | Value |
|------|--------|
| Fabric | 2.5.x (see `docker-compose-fabric.yml`) |
| Channel | `coffeechannel` |
| Chaincode | `coffee` — single Go contract (`chaincodes/coffee/`), deployed CCAAS |
| Peers | Six organizations: ECTA, ECX, Banks, NBE, Customs, Shipping |
| State DB | CouchDB per peer (composite indexes under chaincode `META-INF/`) |

The API `FabricService` submits transactions as the authenticated user’s MSP where required; reads may use configured org credentials.

## Application components

| Path | Role |
|------|------|
| `api/src/server.ts` | Express app, route mounting, Swagger, WebSocket (e.g. SWIFT) |
| `api/src/routes/*` | REST handlers per domain (contracts, banking, payments, …) |
| `api/src/services/*` | Fabric, database, email, notifications, approval rules |
| `ui/src/pages/portals/*` | One Next.js portal per stakeholder org |
| `blockchain/` | Crypto material, `configtx`, connection profiles |
| `docker-compose-fabric.yml` | Orderer, peers, CouchDB, chaincode service, API/UI containers |

## Data model split

- **Ledger**: contracts, LC status, shipment status machine, payments (`PAY-<shipmentId>`), forex requests/allocation, customs events, SWIFT message lifecycle, document hashes.
- **PostgreSQL**: users, exporter applications, document rows (paths, types, entity links), service charge invoices, audit-friendly caches, portal dashboard aggregates.
- **IPFS**: file content; API registers **SHA-256** on Fabric via document routes.

## Canonical identifiers (E2E-aligned)

| Entity | Pattern |
|--------|---------|
| Exporter application | `APP-<timestamp>-<suffix>` |
| Exporter id | `EXP…` (assigned at ECTA approve) |
| Contract | Client-supplied or server-generated id |
| LC | `LC-<contractId>` from contract approval handoff |
| Forex request | `FOREX_<LC>_REQUEST` after LC issue |
| Shipment payment | `PAY-<shipmentId>` |

## Security

- JWT auth with role permissions (`api/src/middleware/auth.ts`).
- **Applicants** use temporary credentials (`POST /auth/applicant/login`) scoped to one application.
- Document upload enforces entity ownership for exporters/applicants.
- Production secrets via `api/.env` (see `api/.env.example`); never commit real credentials.