# Banks Portal — Current LC Workflow Verification

Use this checklist for the active LC-backed shipment path. Navigate by the portal tab labels below; numeric tab indexes in older scripts are obsolete.

Canonical reference: [LC Shipment Payment Workflow](../Docs/CANONICAL-LC-PAYMENT-WORKFLOW.md).

## Prerequisites

- The shipment is `DELIVERED` and the exporter has submitted active documents to its canonical `PAY-<shipmentID>` payment.
- The linked LC and forex allocation are present on the ledger.
- For a real SWIFT send/receipt, the bank's Alliance Cloud connection is configured. Manual/mock mode must remain labeled as simulated.

## Bank portal

1. **Document Examination:** open the exporter submission on `PAY-<shipmentID>`, inspect its linked files, and approve or reject with comments. Confirm the review history remains visible.
2. **Payment Release:** release the same verified payment against its utilized LC. Confirm the payment ID is unchanged and the linked MT103 is present.
3. **SWIFT Messages:** approve the MT103, send it through the configured transport, record the correlated buyer-bank response, then move the MT103 through processing and settlement. A simulated response must be clearly identified as simulated.
4. After the linked MT103 reaches `SETTLED`, go to **Payment Operations → Payment Methods → Payment Records**, open the same `PAY-<shipmentID>` with **View Details**, then choose **Settle Payment**. Confirm the payment and linked LC settle in the same ledger action, and that completed rows remain visible in release history. **LC Settlements** is read-only status; it has no settlement action.

## NBE and ECTA portals

5. **NBE → Payment Release:** confirm the bank settlement, record proceeds release, convert retention, and record payment-level forex repatriation against the same payment ID. **Forex Allocation Repatriation** is a separate allocation-level compliance record and does not replace this payment action.
6. **ECTA → Post-Delivery Audits:** confirm the bank settlement and NBE payment repatriation are shown; complete the final audit, then close the contract. Exporter and Shipping views display this status but do not create settlement actions.

## Retired-path checks

These shipment-level mutations must return HTTP 410 with `LEGACY_WORKFLOW_PATH_RETIRED` and must not change ledger state:

- `POST /post-delivery/:shipmentID/payment`
- `POST /post-delivery/:shipmentID/forex`
- `POST /post-delivery/:shipmentID/lc-settlement`
- `GET /post-delivery/dashboard`

There must be no **Record Payment**, **Record Forex**, or **Record LC Settlement** form in the shipment post-delivery panel. Use only the owning portal actions above.
