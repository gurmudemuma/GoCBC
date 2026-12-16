# Workflows

This page describes **implemented** end-to-end paths validated by `test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh`. For HTTP details see [api-overview.md](./api-overview.md).

## 1. Exporter onboarding (individual self-service)

1. **Public apply** — `POST /exporters/exporter-applications` (no auth); `exporterType`: `private` | `company` | `individual` with capital minimums enforced server-side.
2. **Status** — `GET /exporters/exporter-applications/check/:email` (public, status fields only).
3. **Applicant** — One-time credentials in apply response; `POST /auth/applicant/login`.
4. **Documents** — `POST /documents/upload` with `entityType=EXPORTER_APPLICATION` and numeric application id.
5. **ECTA approve** — `POST /exporters/exporter-applications/:id/approve` → exporter id, licence, exporter portal user.
6. **Reject / resubmit** — ECTA `…/reject`; applicant `…/resubmit` (JWT must match `APP-…` id); re-upload; approve again.

## 2. Sales contract and LC birth

1. **Register contract** — `POST /contracts` (exporter or ECTA).
2. **ECTA approve** — `POST /contracts/:id/approve` commits approval and creates on-ledger **LC handoff** `LC-<contractId>`. Approval retries reconcile the PostgreSQL projection and retry signing documents added after the initial approval.
3. **Contract correction** — ECTA `POST /contracts/:id/reject` with structured feedback; exporter submits **new** contract with `supersedesContractID`.
4. **LC documents** — Upload the UCP set to `entityType=CONTRACT` before bank LC approval. LC issuance remains blocked until every active required contract document has ECTA detached-signature evidence and a committed Fabric signature transaction.

## 3. Banking and forex

1. Bank `GET /banking/lc/:lcId` → `…/approve` → `…/issue` (creates `FOREX_<LC>_REQUEST`).
2. NBE `GET /forex/rates/USD/current` → `POST /forex/allocate` with approval reference.
3. **LC amendment** (secondary LC in E2E): amend only an LC that remains in **ISSUED** — not the payment LC after forex allocation.

## 4. SWIFT (pre-shipment)

1. `POST /swift/messages/mt700` linked to LC → `…/approve` → `…/send` (manual transport mode in dev).
2. Reject workflow uses a **disposable** message id so payment MT103 is unaffected.

## 5. Shipment and documents

1. `POST /shipments` on `coffeechannel`.
2. The canonical contract requires EUDR; shipment creation starts with EUDR compliance false.
3. ECTA submits and verifies plot evidence for that shipment; verification updates the ledger shipment and PostgreSQL mirror before customs.
4. Upload shipment documents (B/L, invoice, COO, insurance, phyto, packing list).
5. ECTA `POST /documents/:id/verify` (`verified: true|false`); exporter may re-upload after reject.
6. ECTA `POST /documents/:id/sign` (`APPROVE` on B/L); signature verify/history endpoints.

## 6. Quality and customs

1. Quality: `POST /quality/inspections` → perform → approve → `…/issue-permit`.
2. Customs: exporter submits the same shipment; the ledger derives EUDR state from the shipment and refuses a mismatch or missing required verification → review → complete inspection → calculate duty → clear.
3. Auxiliary shipment/declaration used in E2E only to test **customs reject** without breaking the main shipment.

## 7. Shipping lifecycle (ledger chain)

Border crossing can begin only after its linked customs declaration is CLEARED and the shipment is `CUSTOMS_CLEARED`. Shipping org then advances the main shipment through nine API steps, including `book-freight`, land transport, port, container, vessel, in transit, destination, `delivery/complete` → status **DELIVERED**.
The insurance policy is registered against this shipment before transport; its
claim is filed after delivery and before the final payment audit and contract closure.

## 8. Payment settlement and post-delivery closure (canonical)

1. Exporter `POST /payments/initiate` → id **`PAY-<shipmentId>`** (requires freight booking in PG).
2. Exporter `POST /payments/:id/documents` — payment document bundle.
3. Bank `POST /payments/:id/verify`.
4. Bank `POST /banking/lc/:lcId/reconcile-verified-payment` (LC → UTILIZED).
5. Bank `POST /banking/lc/:lcId/release-payment` (may create/link **MT103**).
6. MT103: `approve` → `send` → `receive` → `process` → `settle`.
7. Bank `POST /payments/:id/settle` with exchange rate, retention, NBE approval ref → status **SETTLED**.
8. NBE `PUT /payments/:id/confirm` → `POST /payments/:id/release` → `POST /payments/:id/convert-retention` → `POST /payments/:id/forex-repatriation`.
9. ECTA verifies the post-delivery payment, LC, and repatriation milestones, records a passing final audit, then closes the contract with `POST /post-delivery/:shipmentId/close-contract`.

## 9. Additional modules connected by the canonical E2E

The canonical script assigns a released ECX lot to the shipment; verifies the
shipment's EUDR record before customs; issues a phytosanitary certificate;
completes border crossing against that shipment's cleared customs declaration
and courier receipt for the same shipment; and
registers and claims the shipment's insurance policy after delivery but before
final closure. It performs read-only smoke checks for market, warehouse, land
transport, permits, and compliance lists. Coverage is representative, not
every route or role combination.

## Deprecated / not exhaustively tested

- `POST /banking/lc/:id/examine-documents` returns **410**; bank reviews payment documents via payment + portal flows.
- Admin/operations functions and alternate payment branches are not exhaustively covered by the canonical E2E.