# Extended modules

Beyond the core export–LC–shipment–payment path (`docs/workflows.md`), the API exposes additional domains. They share the same pattern: **JWT role** → route handler → **chaincode and/or PostgreSQL** → optional **IPFS** for documents.

## ECX warehouse and market

- Routes: `/ecx`, `/warehouse`, `/market`
- UI: ECX portal sections for warehouse receipts and market analytics
- Chaincode: warehouse/market-related txns in `chaincodes/coffee/` (see chaincode file groups in `docs/chaincode.md`)

## Post-delivery workflow

- Prefix: `/post-delivery`
- UI: `PostDeliveryWorkflowPanel` and bank/NBE follow-up screens
- **Note:** legacy shipment-level payment/forex mutations that bypass `PAY-<shipmentId>` return **HTTP 410**; use canonical payment and banking routes

## EUDR compliance

- Prefix: `/eudr`
- Traceability linkage for EU deforestation regulation fields on shipments/contracts

## Courier

- Prefix: `/courier`
- Physical document courier tracking between organizations

## Repatriation and retention (NBE)

- Prefixes: `/repatriation`, `/retention`, `/nbe`, `/compliance`
- NBE 40% retention and export proceeds repatriation rules

## Service charges

- Prefix: `/service-charges`
- Fee catalog, invoices, reconciliation (often bank/exporter facing)
- CBE Birr USSD push simulation is enabled by default outside production (`CBE_BIRR_MOCK_ENABLED=false` disables it). It follows push → accept/decline → simulated PIN verification → payment submission → staff reconciliation. The mock never requests/stores an actual PIN, connects to CBE Birr, or marks an invoice paid automatically.
- Mobile banking is a separate phone-prompt simulation enabled outside strict production mode. Confirmed mock payments are submitted for staff reconciliation; the flow does not connect to a bank or move money.

## SWIFT

- Prefix: `/swift`
- MT700 (LC advice), MT103 (payment), approval/send lifecycle
- Env: mock vs live transport (see `api/.env.example`, e.g. `SWIFT_MOCK_SEND_ENABLED`)
- WebSocket notifications for portal message state

## Land transport and border

- `/land-transport`, `/bordercrossing`, `/inspection` (pre-shipment SGS/Intertek style)

## Insurance, phytosanitary, permits

- `/insurance`, `/phytosanitary`, `/permits` — certificates and pre-export compliance

## Admin and ops

- `/monitoring`, `/cache`, `/blockchain-sync`, `/audit`, `/analytics`, `/stats`
- Restricted to admin or org-specific roles per `docs/portals-and-roles.md`

## Canonical E2E coverage

`test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh` exercises:

- ECX lot intake → grading → contract assignment → release, then links the released lot to the E2E shipment.
- EUDR evidence submission and ECTA verification.
- Phytosanitary certificate request → inspection → issuance.
- Customs border crossing from inspection through final clearance.
- Courier dispatch → tracking update → buyer receipt.
- A uniquely named insurance policy through registration, read, and a test claim.
- Read-only market, warehouse, land-transport, permit, and compliance endpoints.

These are local ledger/database workflow checks, not proof of live bank,
SWIFT, courier, or government-service connectivity. The suite does not attempt
to cover every route, permission combination, or alternate business branch;
remaining route-specific and admin/operations checks should be run separately.

## Deprecated / removed routes

- `POST /banking/lc/:id/examine-documents` → **410** (use current document upload/verify flows on `/documents` and banking LC routes)

For exhaustive path lists, use Swagger (`/api-docs`) or `docs/api-overview.md`.