# Portals and roles

## UI entry points

| Portal | Route | Primary org | Typical duties |
|--------|-------|-------------|----------------|
| ECTA | `/portals/ecta` | ECTA | Exporter licences, contracts, quality, export permits |
| ECX | `/portals/ecx` | ECX | Warehouse / market (when enabled) |
| Exporter | `/portals/exporter` | Exporter MSP | Contracts, shipments, payments, documents |
| Banks | `/portals/banks` | Banks | LC, payment verify/release, SWIFT, document examination |
| NBE | `/portals/nbe` | NBE | Forex allocation, rates, compliance, SWIFT monitoring |
| Customs | `/portals/customs` | Customs | Declarations, duty, clearance |
| Shipping | `/portals/shipping` | Shipping | Freight booking through delivery |

Public (no portal shell): **exporter registration** (`register-exporter`), **application status**, **resubmit** after rejection.

## JWT roles (API)

Defined in `api/src/middleware/auth.ts` (`ROLE_PERMISSIONS`). Common roles:

- `ADMIN`, `ECTA`, `ECTA_ADMIN`, `BANKS`, `BANK_ADMIN`, `NBE`, `NBE_ADMIN`, `CUSTOMS`, `CUSTOMS_ADMIN`, `SHIPPING`, `SHIPPING_ADMIN`, `EXPORTER`, `APPLICANT`, `ECX`, …
- Segregated operational roles: `ECTA_OFFICER`, `ECTA_APPROVER`, `BANK_MAKER`, `BANK_CHECKER`, `BANK_APPROVER`, `NBE_ANALYST`, `NBE_APPROVER`, `CUSTOMS_INSPECTOR`, `CUSTOMS_APPROVER`, `SHIPPING_OPERATOR`, `SHIPPING_APPROVER`, `ECX_OPERATOR`, `ECX_APPROVER`.
- See [rbac-role-activity-matrix.md](./rbac-role-activity-matrix.md) for strict activity ownership and hierarchy.

`APPLICANT` tokens carry numeric `applicationId`; routes accepting `APP-…` ids map applicants via server-side lookup (`exporters.ts`).

## Applicants vs exporters

| Stage | Role | Access |
|-------|------|--------|
| Before ECTA approve | `APPLICANT` | Own application, upload application docs, resubmit if rejected |
| After approve | `EXPORTER` | Full exporter portal; `exporterId` on token |

## Service charges

Some actions (e.g. LC amendment) may require a paid **service charge invoice** when enabled in `service_charge_catalog` (`api/src/services/serviceChargeService.ts`). E2E sets `CECBS_E2E_TEST=1` for relaxed login limits; charges depend on catalog configuration.