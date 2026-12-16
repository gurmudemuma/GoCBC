# RBAC role activity matrix

This document defines the professional role segregation model used by the API after strict RBAC hardening.

Sources of truth:

- Role permissions: `api/src/middleware/auth.ts` (`ROLE_PERMISSIONS`)
- Role hierarchy and management rules: `api/src/middleware/rbac.ts`
- User creation role validation: `api/src/routes/users.ts` (`VALID_USER_ROLES`)
- Workflow endpoint guards: `api/src/routes/*.ts`

## Segregation model

The system uses a maker/checker/approver pattern where possible. `ADMIN` remains the super-user and can override route checks through middleware.

| Domain | Operational roles | Segregation pattern |
|---|---|---|
| ECTA | `ECTA_OFFICER`, `ECTA_APPROVER` | Officer handles operational processing; approver performs final approvals and sensitive account actions |
| BANKS | `BANK_MAKER`, `BANK_CHECKER`, `BANK_APPROVER` | Maker initiates, checker verifies/reviews, approver finalizes financial and LC commitments |
| NBE | `NBE_ANALYST`, `NBE_APPROVER` | Analyst monitors/sets rates; approver confirms and allocates |
| CUSTOMS | `CUSTOMS_INSPECTOR`, `CUSTOMS_APPROVER` | Inspector executes inspection flow; approver clears/rejects declarations |
| SHIPPING | `SHIPPING_OPERATOR`, `SHIPPING_APPROVER` | Operator progresses logistics lifecycle; approver supervises sensitive lifecycle decisions |
| ECX | `ECX_OPERATOR`, `ECX_APPROVER` | Operator handles intake/grading; approver executes reject/assign/release |

## Hierarchy and user management

- `ADMIN` can manage all roles and all organizations.
- Portal admin roles can manage users within their organization scope.
- Super-admin-only protections remain enforced for modifying/deleting/suspending portal administrator accounts.
- Role management checks are enforced in `rbac.ts` and user-route policy checks in `users.ts`.

## Portal activity matrix

### ECTA

| Activity group | Role(s) |
|---|---|
| Exporter application review/list/ops | `ECTA_OFFICER`, `ECTA_APPROVER` |
| Exporter application approve | `ECTA_APPROVER` |
| Exporter credential reset | `ECTA_APPROVER` |
| Quality workflow routes | `ECTA_OFFICER`, `ECTA_APPROVER` |
| Certificate/license operational actions | `ECTA_OFFICER`, `ECTA_APPROVER` |

### BANKS

| Activity group | Role(s) |
|---|---|
| Initiate payment flow | `BANK_MAKER` |
| LC approve/reject and document verification | `BANK_CHECKER`, `BANK_APPROVER` |
| LC issue / standby issue / release payment / settlement | `BANK_APPROVER` |
| Read/list LC records and operational portal data | `BANK_MAKER`, `BANK_CHECKER`, `BANK_APPROVER` |
| CAD/consignment/extended banking operations | `BANK_MAKER`, `BANK_CHECKER`, `BANK_APPROVER` (route-dependent) |

### NBE and forex

| Activity group | Role(s) |
|---|---|
| Exchange rate operations and monitoring | `NBE_ANALYST`, `NBE_APPROVER`; legacy `NBE`, `NBE_ADMIN`, and `NBE OFFICER` roles are also accepted |
| Forex confirm | `NBE_APPROVER` |
| Forex allocate | `NBE_APPROVER` or `BANK_CHECKER` / `BANK_APPROVER` (joint control points) |
| Contract-level NBE workflows | `NBE_ANALYST`, `NBE_APPROVER` |

### CUSTOMS

| Activity group | Role(s) |
|---|---|
| Start inspection / complete inspection | `CUSTOMS_INSPECTOR` |
| Reject declaration | `CUSTOMS_APPROVER` |
| Clear declaration | `CUSTOMS_APPROVER` |
| Other legacy customs/admin views | Existing portal customs roles remain where explicitly configured |

### SHIPPING

| Activity group | Role(s) |
|---|---|
| Stage history and lifecycle operations | `SHIPPING_OPERATOR`, `SHIPPING_APPROVER` |
| Shared operational shipping views (with exporter/ECTA where needed) | `SHIPPING_OPERATOR`, `SHIPPING_APPROVER`, plus explicit shared roles by endpoint |

### ECX

| Activity group | Role(s) |
|---|---|
| Lot intake and grading | `ECX_OPERATOR`, `ECX_APPROVER` |
| Lot reject | `ECX_APPROVER` |
| Lot assign/release | `ECX_APPROVER` |

## Action recording and accountability

Every authenticated request carries `req.user` identity from JWT (`username`, `role`, `organization`), and workflow mutations are recorded in audit systems:

1. `audit_trail` (business workflow audit):
   - Captures entity/action/old/new/reason/metadata/IP/timestamp.
   - Captures actor attribution (`performed_by`, `performed_by_org`, `organization`).
   - Attempts Hyperledger write first; persists Postgres cache with blockchain linkage metadata.
2. `user_activity_log` (user-admin operations):
   - Captures creator/updater identity, target user, role, details, IP, user-agent, timestamp.

This provides role-level and user-level non-repudiation for approvals, rejections, and operational transitions.

## Implementation notes

- Legacy aliases (`BANK OFFICER`, `FOREX OFFICER`, `NBE OFFICER`, `*_ADMIN`) are retained for compatibility in permission maps and user role validation, but strict endpoint guards now prioritize segregated operational roles.
- LC and standby-LC issuance require `BANK_APPROVER`; broad `BANKS` and `BANK_ADMIN` roles do not grant issuance access. Existing accounts with those roles need an explicit role review and reassignment where appropriate. The system-wide `ADMIN` role retains its documented break-glass bypass.
- LC issuance requires a recorded checker identity and a different Fabric identity for issuance. The former bank-originated one-step `/api/v1/banking/lc/issue` route and the `CreateAndIssueLC` chaincode entrypoint are disabled; all LCs must follow the checker-approved workflow.
- Test bootstrap has been aligned to provision segregated workflow users by default.
