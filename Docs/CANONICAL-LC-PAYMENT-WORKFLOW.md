# Canonical LC Shipment Payment Workflow

This is the active workflow for an LC-backed shipment, from forex allocation through ECTA final audit. The ledger payment `PAY-<shipmentID>` is the single payment record used by the exporter, bank, SWIFT, NBE, and ECTA steps.

## Route through the portals

| Order | Owner and portal | Required action | Canonical route / result |
|---|---|---|---|
| 1 | NBE, Forex Monitoring; then Banks, Forex Allocations | NBE confirms the allocation under the active exchange rate and retention policy. The bank allocates the approved amount to the LC. | `POST /nbe/forex/:forexID/approve`; `POST /forex/allocate`. LC reaches `FOREX_ALLOCATED`. |
| 2 | Exporter, Shipments and Customs | Register the shipment, complete inspection/customs/shipping, and reach `DELIVERED`. | Shipment lifecycle routes. Payment initiation is unavailable before delivery. |
| 3 | Exporter, LC & Payments | Initiate the shipment payment and submit active document IDs linked to that shipment and LC. | `POST /payments/initiate` creates `PAY-<shipmentID>`; `POST /payments/:paymentID/documents` submits files. |
| 4 | Banks, Document Examination | Review the submitted files on that exact payment. Reject with discrepancies or verify the complete set. | `POST /payments/:paymentID/verify` or `/payments/:paymentID/documents/reject`. A verified LC payment advances the LC to `UTILIZED`. |
| 5 | Banks, Payment Release | Release the same canonical verified payment against its `UTILIZED` LC. This creates/links its MT103; it does not create a second payment. | `POST /banking/lc/:lcID/release-payment`, with the exact `paymentID`, amount, and currency. |
| 6 | Banks, SWIFT Messages | Approve and send the linked MT103 using the configured transport. Record the correlated buyer-bank response, then process and settle the MT103. | `POST /swift/messages/:messageID/approve`, `/send`, `/receive-from-alliance-cloud` for a real correlated network response, or `/simulate-buyer-bank-response` for an explicitly labeled mock response; then `/process` and `/settle`. |
| 7 | Banks, Payment Operations → Payment Methods → Payment Records | After the linked MT103 is `SETTLED`, open the same `PAY-<shipmentID>` payment and choose **View Details → Settle Payment**. The action validates amount, currency, LC, forex terms, and bank evidence, then settles the payment and linked LC atomically. | `POST /payments/:paymentID/settle`. There is no LC-only settlement button. The **LC Settlements** tab is a read-only shipment and permit status view. |
| 8 | NBE, Payment Release | Confirm the bank-settled payment. Record non-retained proceeds release and convert the retention under the approved policy. Once both are recorded, record payment-level forex repatriation from bank evidence. | `PUT /payments/:paymentID/confirm` with `NBE_APPROVAL`; `POST /payments/:paymentID/release`; `POST /payments/:paymentID/convert-retention`; `POST /payments/:paymentID/forex-repatriation`. |
| 9 | ECTA, Post-Delivery Audits | Review the completed payment, linked LC settlement, and NBE payment-level repatriation. Record the final audit, then close the contract after a passing audit. | `POST /post-delivery/:shipmentID/ecta-audit`; then `POST /post-delivery/:shipmentID/close-contract`. |

The ECTA audit panel reads payment, linked LC, and repatriation status from the ledger-backed post-delivery status. It offers only ECTA audit and contract closure. Payment, LC settlement, and forex actions belong in the bank and NBE tabs above.

## Keep allocation repatriation distinct

NBE's **Forex Allocation Repatriation** tab records allocation-level compliance evidence. It is a different ledger record from the payment-level repatriation in **Payment Release**. For the LC shipment payment and ECTA audit, complete the payment-level NBE actions in step 8; allocation-level history does not substitute for them.

## Retired paths

The following old paths are retained only to give stale clients a clear HTTP 410 response. They do not write payment or workflow state:

- `POST /post-delivery/:shipmentID/payment` — use the canonical payment and bank settlement in steps 3–7.
- `POST /post-delivery/:shipmentID/forex` — use the NBE payment actions in step 8.
- `POST /post-delivery/:shipmentID/lc-settlement` — the linked LC settles atomically with the canonical bank payment settlement in step 7.
- `GET /post-delivery/dashboard` — use each shipment's read-only `GET /post-delivery/:shipmentID/status` and the owning portal queues.
- Bank payment document submission/review aliases and payment-level SWIFT shortcuts — use the exporter document submission, bank review, and shared SWIFT message lifecycle above.

Old implementation and test reports under `Docs/POST-DELIVERY-*` and `test/moved-from-root/` are historical. The portal inventory and this document describe the current workflow.
