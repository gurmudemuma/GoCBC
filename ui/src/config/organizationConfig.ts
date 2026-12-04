// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Organisation + role configuration for the admin console.
//
// This module was missing from the repository (never committed), even
// though `src/components/admin/UserManagement.tsx` imports
// `getRolesByOrganization` and `ADMIN_CONFIG` from it — so the
// frontend could not compile. It is reconstructed from how that file
// uses it and from the API's 8 RBAC roles (see
// `api/src/middleware/auth.ts` ROLE_PERMISSIONS):
//
//   - `ADMIN_CONFIG.organizations`: the 7 consortium organisations,
//     each with the `value` stored in the database, a display `label`
//     and a `color` for the UI dots.
//   - `ADMIN_CONFIG.allRoles`: every assignable role as
//     `{ value, label }` — the 8 portal roles plus the per-organisation
//     job titles the admin console lists.
//   - `getRolesByOrganization(org)`: the roles that may be created
//     inside one organisation (its portal-admin role + its job
//     titles). Organisation keys are normalised (case-insensitive,
//     `MSP` suffix stripped) so `ECTA`, `ECTAMSP` and `ecta` all work.

export interface OrganizationOption {
  value: string;
  label: string;
  color: string;
}

export interface RoleOption {
  value: string;
  label: string;
}

export const ORGANIZATIONS: OrganizationOption[] = [
  { value: 'ECTA', label: 'Ethiopian Coffee & Tea Authority', color: '#1976d2' },
  { value: 'ECX', label: 'Ethiopian Commodity Exchange', color: '#2e7d32' },
  { value: 'NBE', label: 'National Bank of Ethiopia', color: '#ed6c02' },
  { value: 'BANKS', label: 'Commercial Banks', color: '#9c27b0' },
  { value: 'CUSTOMS', label: 'Ethiopian Customs Commission', color: '#d32f2f' },
  { value: 'SHIPPING', label: 'Shipping Lines', color: '#0288d1' },
  { value: 'EXPORTER', label: 'Coffee Exporters', color: '#5d4037' },
];

const ROLES_BY_ORGANIZATION: Record<string, RoleOption[]> = {
  ECTA: [
    { value: 'ECTA_APPROVER', label: 'ECTA Portal Administrator' },
    { value: 'ECTA_OFFICER', label: 'ECTA Officer' },
  ],
  ECX: [
    { value: 'ECX_APPROVER', label: 'ECX Portal Administrator' },
    { value: 'ECX_OPERATOR', label: 'ECX Operator' },
  ],
  NBE: [
    { value: 'NBE_APPROVER', label: 'NBE Portal Administrator' },
    { value: 'NBE_ANALYST', label: 'NBE Analyst' },
    { value: 'NBE OFFICER', label: 'NBE Officer' },
  ],
  BANKS: [
    { value: 'BANK_APPROVER', label: 'Banks Portal Administrator' },
    { value: 'BANK_MAKER', label: 'Bank Maker' },
    { value: 'BANK_CHECKER', label: 'Bank Checker' },
    { value: 'BANK OFFICER', label: 'Bank Officer' },
    { value: 'FOREX OFFICER', label: 'Forex Officer' },
  ],
  CUSTOMS: [
    { value: 'CUSTOMS_APPROVER', label: 'Customs Portal Administrator' },
    { value: 'CUSTOMS_INSPECTOR', label: 'Customs Inspector' },
  ],
  SHIPPING: [
    { value: 'SHIPPING_APPROVER', label: 'Shipping Portal Administrator' },
    { value: 'SHIPPING_OPERATOR', label: 'Shipping Operator' },
  ],
  EXPORTER: [
    { value: 'EXPORTER', label: 'Exporter' },
  ],
};

export const ALL_ROLES: RoleOption[] = [
  { value: 'ADMIN', label: 'Super Administrator' },
  ...Object.values(ROLES_BY_ORGANIZATION).flat(),
];

export const ADMIN_CONFIG = {
  organizations: ORGANIZATIONS,
  allRoles: ALL_ROLES,
};

export function normalizeOrganizationKey(org: string | undefined | null): string {
  if (!org) return '';
  return org.toUpperCase().replace(/MSP$/, '');
}

export function getRolesByOrganization(org: string | undefined | null): RoleOption[] {
  return ROLES_BY_ORGANIZATION[normalizeOrganizationKey(org)] ?? [];
}

export function getOrganizationLabel(org: string | undefined | null): string {
  const found = ORGANIZATIONS.find(
    (o) => o.value === normalizeOrganizationKey(org)
  );
  return found?.label ?? org ?? '';
}

export default ADMIN_CONFIG;
