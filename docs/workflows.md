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
2. **ECTA approve** — `POST /contracts/:id/approve` creates on-ledger **LC handoff** `LC-<contractId>`.
3. **Contract correction** — ECTA `POST /contracts/:id/reject` with structured feedback; exporter submits **new** contract with `supersedesContractID`.
4. **LC documents** — Upload UCP set to `entityType=CONTRACT` before bank LC approve.

## 3. Banking and forex

1. Bank `GET /banking/lc/:lcId` → `…/approve` → `…/issue` (creates `FOREX_<LC>_REQUEST`).
2. NBE `GET /forex/rates/USD/current` → `POST /forex/allocate` with approval reference.
3. **LC amendment** (secondary LC in E2E): amend only an LC that remains in **ISSUED** — not the payment LC after forex allocation.

## 4. SWIFT (pre-shipment)

1. `POST /swift/messages/mt700` linked to LC → `…/approve` → `…/send` (manual transport mode in dev).
2. Reject workflow uses a **disposable** message id so payment MT103 is unaffected.

## 5. Shipment and documents

1. `POST /shipments` on `coffeechannel`.
2. Upload shipment documents (B/L, invoice, COO, insurance, phyto, packing list).
3. ECTA `POST /documents/:id/verify` (`verified: true|false`); exporter may re-upload after reject.
4. ECTA `POST /documents/:id/sign` (`APPROVE` on B/L); signature verify/history endpoints.

## 6. Quality and customs

1. Quality: `POST /quality/inspections` → perform → approve → `…/issue-permit`.
2. Customs: exporter `POST /customs` → review → complete inspection → calculate duty → clear.
3. Auxiliary shipment/declaration used in E2E only to test **customs reject** without breaking the main shipment.

## 7. Shipping lifecycle (ledger chain)

Shipping org advances the main shipment through nine API steps, including `book-freight`, land transport, port, container, vessel, in transit, destination, `delivery/complete` → status **DELIVERED**.

## 8. Payment settlement (canonical)

1. Exporter `POST /payments/initiate` → id **`PAY-<shipmentId>`** (requires freight booking in PG).
2. Exporter `POST /payments/:id/documents` — payment document bundle.
3. Bank `POST /payments/:id/verify`.
4. Bank `POST /banking/lc/:lcId/reconcile-verified-payment` (LC → UTILIZED).
5. Bank `POST /banking/lc/:lcId/release-payment` (may create/link **MT103**).
6. MT103: `approve` → `send` → `receive` → `process` → `settle`.
7. Bank `POST /payments/:id/settle` with exchange rate, retention, NBE approval ref → status **SETTLED**.

## Deprecated / not in canonical E2E

- `POST /banking/lc/:id/examine-documents` returns **410**; bank reviews payment documents via payment + portal flows.
- Full ECX warehouse, market trading, and post-delivery dispute modules exist in API/chaincode but are outside the canonical export-payment E2E spine.