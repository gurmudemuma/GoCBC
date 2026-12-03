# API overview

Base URL: `http://localhost:3001/api/v1` (see `api/src/server.ts`).

Swagger UI: `http://localhost:3001/api-docs`.

## Integration pattern

1. `POST /auth/login` (or applicant login) → Bearer token.
2. Mutating operations **invoke chaincode first** (or race with timeout) then persist to PostgreSQL where applicable.
3. Document uploads: **hash on ledger**, file in IPFS/local storage, row in `documents`.

## Route prefixes (mounted under `/api/v1`)

| Prefix | Domain |
|--------|--------|
| `/auth` | Login, refresh, applicant auth |
| `/exporters`, `/applications` | Onboarding, applications, licences |
| `/contracts` | Sales contracts, approve/reject |
| `/banking` | LC approve/issue/amend, release, reconcile |
| `/forex`, `/nbe`, `/exchange-rates`, `/retention`, `/repatriation` | Forex and NBE policy |
| `/shipments` | Shipment CRUD and status |
| `/shipping` | Freight book → delivery chain |
| `/customs` | Declarations and clearance |
| `/quality`, `/quality-inspections` | Inspections and permits |
| `/documents` | Upload, verify, sign, signatures |
| `/payments` | Canonical `PAY-<shipment>` lifecycle |
| `/swift` | MT700/MT103 and message state machine |
| `/land-transport`, `/bordercrossing` | Logistics extensions |
| `/permits`, `/phytosanitary`, `/certificates`, `/insurance` | Certificates and insurance |
| `/ecx`, `/warehouse`, `/market` | ECX features |
| `/portals` | Aggregated dashboard payloads |
| `/service-charges` | Fee catalog and invoices |
| `/users`, `/crypto-users` | User administration |
| `/audit`, `/traceability`, `/analytics`, `/stats`, `/monitoring` | Reporting and ops |
| `/notifications`, `/search`, `/status` | Cross-cutting |
| `/post-delivery`, `/eudr`, `/courier`, `/compliance`, `/inspection` | Extended workflows |

Auth: most routes use `authMiddleware`; some exporter-application routes are public by design (apply, check-by-email).

## Health

- `GET /health` — process health (used by readiness scripts).

## WebSocket

SWIFT and notification streams are configured in the API env (`NEXT_PUBLIC_SWIFT_WS_URL` in UI). See `api/.env.example`.