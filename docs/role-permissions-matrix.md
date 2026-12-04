# Role Permissions Matrix

## Overview
This document defines the role-based access control (RBAC) model implemented across all GoCBC portals with proper maker-checker segregation of duties.

## Role Hierarchy

### Portal Administrator Roles
All roles ending with `_APPROVER` suffix are portal administrators with full supervisory access to their respective organizations:
- `BANK_APPROVER` - Banks Portal Administrator
- `NBE_APPROVER` - NBE Portal Administrator  
- `ECTA_APPROVER` - ECTA Portal Administrator
- `ECX_APPROVER` - ECX Portal Administrator
- `CUSTOMS_APPROVER` - Customs Portal Administrator
- `SHIPPING_APPROVER` - Shipping Portal Administrator

**Key Privileges:**
- Can create and manage users within their organization
- Full access to all tabs and features in their portal
- Can approve/reject critical operations
- Access to Settings → User Management menu

---

## Banks Portal - Maker-Checker Model

### Trade Finance Best Practices
The Banks portal implements a **maker-checker segregation of duties** model to ensure proper controls:

| Role | Description | Tab Access |
|------|-------------|------------|
| **BANK_APPROVER** | Portal Administrator | ✅ All tabs (full supervisory access) |
| **BANK_MAKER** | Initiates transactions | • Payment Methods (create LCs)<br>• LC Discrepancies |
| **BANK_CHECKER** | Verifies documents | • Document Examination (verify docs)<br>• LC Discrepancies |
| **BANK OFFICER** | Operations | • Payment Release<br>• LC Settlements<br>• SWIFT Messages<br>• Analytics |
| **FOREX OFFICER** | Forex specialist | • Forex Allocations<br>• LC Settlements |

### Tab Structure

#### 1. Payment Operations
- **Payment Methods** → BANK_MAKER initiates LC applications
- **Document Examination** → BANK_CHECKER verifies submitted documents
- **Payment Release** → BANK OFFICER releases approved payments
- **LC Discrepancies** → Both BANK_MAKER and BANK_CHECKER handle discrepancies

#### 2. Forex & Settlements
- **Forex Allocations** → FOREX OFFICER manages forex
- **LC Settlements** → Both BANK OFFICER and FOREX OFFICER settle transactions

#### 3. Communication & Issues
- **SWIFT Messages** → BANK OFFICER handles SWIFT communication

#### 4. Service Charges
- **Service Charges** → BANK_APPROVER and BANK_ADMIN only

#### 5. Analytics
- **Analytics** → BANK OFFICER and BANK_APPROVER view reports

---

## NBE Portal

### Role Structure

| Role | Description | Tab Access |
|------|-------------|------------|
| **NBE_APPROVER** | Portal Administrator | ✅ All tabs |
| **NBE OFFICER** | Operations officer | • Forex Monitoring<br>• LC Monitoring<br>• Exchange Rates<br>• SWIFT Monitoring<br>• Forex Allocation Repatriation<br>• Policy & Compliance<br>• Payment Release<br>• Analytics |
| **NBE_ANALYST** | Data analyst | • Analytics |

### Tab Structure
1. **Forex Monitoring** - Monitor forex transactions
2. **LC Monitoring** - Monitor letter of credit operations
3. **Exchange Rates** - Manage exchange rates
4. **SWIFT Monitoring** - Monitor SWIFT messages
5. **Forex Allocation Repatriation** - Track repatriation
6. **Policy & Compliance** - Regulatory compliance
7. **Analytics** - Reports and dashboards
8. **Payment Release** - Approve payment releases

---

## ECTA Portal

### Role Structure

| Role | Description | Tab Access |
|------|-------------|------------|
| **ECTA_APPROVER** | Portal Administrator | ✅ All tabs |
| **ECTA_OFFICER** | Operations officer | • Pending Applications<br>• Approved Exporters<br>• Sales Contracts<br>• Quality Control<br>• License Renewals<br>• Analytics<br>• Pre-shipment Inspection<br>• Post-Delivery Audits<br>• Phytosanitary Certificates |

### Tab Structure
1. **Pending Applications** - Review exporter applications
2. **Approved Exporters** - Manage approved exporters
3. **Sales Contracts** - Review coffee sales contracts
4. **Quality Control** - Quality inspection and grading
5. **License Renewals** - Process license renewals
6. **Analytics** - Reports and dashboards
7. **Pre-shipment Inspection** - Pre-export inspection
8. **Post-Delivery Audits** - Post-delivery verification
9. **Phytosanitary Certificates** - Issue certificates
10. **Service Charges** - ECTA_APPROVER only

---

## ECX Portal

### Role Structure

| Role | Description | Tab Access |
|------|-------------|------------|
| **ECX_APPROVER** | Portal Administrator | ✅ All tabs |
| **ECX_OPERATOR** | Exchange operator | • Coffee Lots<br>• Market Prices<br>• Grading Standards |

### Tab Structure
1. **Coffee Lots** - Manage coffee lots
2. **Market Prices** - View and update market prices
3. **Grading Standards** - Coffee grading standards
4. **Service Charges** - ECX_APPROVER only

---

## Customs Portal

### Role Structure

| Role | Description | Tab Access |
|------|-------------|------------|
| **CUSTOMS_APPROVER** | Portal Administrator | ✅ All tabs |
| **CUSTOMS_INSPECTOR** | Customs inspector | • Submitted<br>• Inspecting<br>• Under Review<br>• Cleared<br>• Rejected<br>• Border Crossing |

### Tab Structure
1. **Submitted** - Shipments submitted for clearance
2. **Inspecting** - Shipments under inspection
3. **Under Review** - Shipments under review
4. **Cleared** - Cleared shipments
5. **Rejected** - Rejected shipments
6. **Border Crossing** - Border crossing management

---

## Shipping Portal

### Role Structure

| Role | Description | Tab Access |
|------|-------------|------------|
| **SHIPPING_APPROVER** | Portal Administrator | ✅ All tabs |
| **SHIPPING_OPERATOR** | Shipping operator | • All shipping operations |

---

## User Management Permissions

### Who Can Create Users?
All `_APPROVER` roles can create users within their organization through **Settings → User Management**:

**API Endpoints with User Management Access:**
- POST `/api/users` - Create user
- GET `/api/users` - List users
- PUT `/api/users/:id` - Update user
- DELETE `/api/users/:id` - Delete user
- PATCH `/api/users/:id/status` - Update user status
- GET `/api/users/:id/permissions` - Get user permissions
- PUT `/api/users/:id/permissions` - Update user permissions

**Validation Rules:**
1. Portal admins can only create users within their own organization
2. Portal admins cannot create ADMIN (super admin) users
3. Portal admins cannot modify ADMIN users
4. Users must have valid roles from their organization's role list

---

## Implementation Files

### Backend (API)
- `/api/src/routes/users.ts` - User management endpoints with role checks
- `/api/src/middleware/auth.ts` - Authentication and role validation

### Frontend (UI)
- `/ui/src/contexts/AuthContext.tsx` - UserRole type definition
- `/ui/src/utils/roleGates.ts` - Role-based UI visibility functions
- `/ui/src/config/organizationConfig.ts` - Organization-specific role mappings
- `/ui/src/pages/index.tsx` - Portal routing with role checks
- `/ui/src/pages/portals/*.tsx` - Portal page access control
- `/ui/src/components/portals/*.tsx` - Tab-level role-based filtering
- `/ui/src/components/NavigationBar.tsx` - Settings menu visibility

---

## Testing Role Permissions

### Test Scenarios

#### 1. Bank Maker
```
Login as: BANK_MAKER
Expected tabs:
  ✅ Payment Methods (can create LCs)
  ✅ LC Discrepancies
  ❌ Document Examination
  ❌ Payment Release
  ❌ SWIFT Messages
  ❌ Analytics
```

#### 2. Bank Checker
```
Login as: BANK_CHECKER
Expected tabs:
  ✅ Document Examination (can verify)
  ✅ LC Discrepancies
  ❌ Payment Methods
  ❌ Payment Release
  ❌ SWIFT Messages
  ❌ Analytics
```

#### 3. Bank Officer
```
Login as: BANK OFFICER
Expected tabs:
  ✅ Payment Release
  ✅ LC Settlements
  ✅ SWIFT Messages
  ✅ Analytics
  ❌ Payment Methods
  ❌ Document Examination
```

#### 4. Forex Officer
```
Login as: FOREX OFFICER
Expected tabs:
  ✅ Forex Allocations
  ✅ LC Settlements
  ❌ Payment Methods
  ❌ Document Examination
  ❌ Payment Release
  ❌ SWIFT Messages
```

#### 5. Bank Approver
```
Login as: BANK_APPROVER
Expected tabs:
  ✅ All tabs visible
  ✅ Settings → User Management visible
  ✅ Can create BANK OFFICER, BANK_MAKER, BANK_CHECKER, FOREX OFFICER
```

---

## Security Considerations

### Segregation of Duties (SoD)
The maker-checker model enforces these critical separations:

1. **Initiator vs Approver**: BANK_MAKER creates, BANK_CHECKER verifies
2. **Operational vs Supervisory**: Sub-roles handle operations, APPROVER supervises
3. **Specialized Functions**: FOREX OFFICER isolated to forex operations only

### Audit Trail
All role-based actions are logged for compliance:
- User creation by portal admins
- Tab access attempts
- Permission-based API calls
- Role changes and updates

### Best Practices
1. Never assign BANK_MAKER and BANK_CHECKER to the same person
2. Rotate FOREX OFFICER assignments for sensitive forex operations
3. Regular review of BANK_APPROVER assignments
4. Enforce strong password policies for all _APPROVER roles
5. Enable 2FA for portal administrator accounts

---

## Migration Notes

### From Old Role Names to New
```
OLD → NEW
"Bank Officer" → "BANK OFFICER"
"Forex Officer" → "FOREX OFFICER"
"NBE Officer" → "NBE OFFICER"
"ECTA Officer" → "ECTA_OFFICER"
"ECX Officer" → "ECX_OPERATOR"
"Customs Officer" → "CUSTOMS_INSPECTOR"
"Shipping Officer" → "SHIPPING_OPERATOR"
```

### Database Migration
Existing users with old role names should be migrated:
```sql
-- Example migration (adjust for your database)
UPDATE users SET role = 'BANK OFFICER' WHERE role = 'Bank Officer';
UPDATE users SET role = 'FOREX OFFICER' WHERE role = 'Forex Officer';
UPDATE users SET role = 'NBE OFFICER' WHERE role = 'NBE Officer';
-- etc.
```

---

## Support and Troubleshooting

### Common Issues

**Issue**: User can't see Settings menu
**Solution**: Verify user has `_APPROVER` role suffix

**Issue**: BANK OFFICER sees all tabs
**Solution**: Check BanksPortal.tsx tabStructure - should only see operations tabs

**Issue**: User creation fails with 400 error
**Solution**: Check role name matches exactly (spaces, underscores, case)

**Issue**: Access denied after login
**Solution**: Verify role is in portal's allowedRoles array in index.tsx

---

## Version History

- **v1.0** (2026-12-03) - Initial maker-checker implementation
  - Added all _APPROVER roles
  - Implemented Banks portal maker-checker model
  - Standardized role names across all portals
  - Updated UserRole TypeScript type
