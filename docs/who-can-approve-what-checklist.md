# Who can approve what (operations checklist)

Use this page as a quick control-room reference for approval authority by portal.

## Approval authority by portal

| Portal | Can prepare / draft | Can verify / review | Can approve / reject / finalize |
|---|---|---|---|
| ECTA | `ECTA_OFFICER` | `ECTA_OFFICER` | `ECTA_APPROVER` |
| BANKS | `BANK_MAKER` | `BANK_CHECKER` | `BANK_APPROVER` |
| NBE | `NBE_ANALYST` | `NBE_ANALYST` | `NBE_APPROVER` |
| CUSTOMS | `CUSTOMS_INSPECTOR` | `CUSTOMS_INSPECTOR` | `CUSTOMS_APPROVER` |
| SHIPPING | `SHIPPING_OPERATOR` | `SHIPPING_OPERATOR` | `SHIPPING_APPROVER` |
| ECX | `ECX_OPERATOR` | `ECX_OPERATOR` | `ECX_APPROVER` |

## Critical approvals checklist

### ECTA

- Exporter application approval: `ECTA_APPROVER`
- Exporter credential reset: `ECTA_APPROVER`
- Quality approval decision: `ECTA_APPROVER`

### BANKS

- LC approval/rejection: `BANK_CHECKER` or `BANK_APPROVER`
- LC issuance (including standby issue): `BANK_APPROVER`
- Payment release / settlement: `BANK_APPROVER`
- Payment initiation: `BANK_MAKER`

### NBE / forex

- Exchange rate update: `NBE_ANALYST` or `NBE_APPROVER`; legacy `NBE`, `NBE_ADMIN`, and `NBE OFFICER` roles are also accepted
- Forex confirmation: `NBE_APPROVER`
- Forex allocation: `NBE_APPROVER` (and selected bank checker/approver flows where configured)

### CUSTOMS

- Start inspection / complete inspection: `CUSTOMS_INSPECTOR`
- Final clear declaration: `CUSTOMS_APPROVER`
- Final reject declaration: `CUSTOMS_APPROVER`

### SHIPPING

- Lifecycle stage operations: `SHIPPING_OPERATOR` / `SHIPPING_APPROVER`
- Sensitive final lifecycle actions: `SHIPPING_APPROVER`

### ECX

- Intake + grading: `ECX_OPERATOR` / `ECX_APPROVER`
- Reject lot: `ECX_APPROVER`
- Assign/release lot: `ECX_APPROVER`

## Escalation and override

- Cross-portal or blocked exception: escalate to `ADMIN`.
- `ADMIN` is super-user and can override route-level restrictions.

## Audit accountability

Every approval/rejection/finalization must be attributable to:

- user (`performed_by`)
- role (`req.user.role`)
- organization (`performed_by_org` / `organization`)
- timestamp and request metadata

Reference:

- Detailed matrix: [rbac-role-activity-matrix.md](./rbac-role-activity-matrix.md)
