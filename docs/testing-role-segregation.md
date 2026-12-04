# Testing Role Segregation - Quick Guide

## Prerequisites
- API running on port 3001
- UI running on port 3000
- At least one BANK_APPROVER user exists

## Test Flow

### Step 1: Login as Bank Approver
```
Username: [your bank approver username]
Password: [your password]
```

**Verify:**
- ✅ Can see Settings → User Management in navigation menu
- ✅ Can access Banks Portal with all tabs visible

### Step 2: Create Sub-Role Users

Navigate to **Settings → User Management → Create User**

#### Create Bank Maker
```
Full Name: Test Maker
Username: test.maker
Email: test.maker@bank.com
Role: BANK_MAKER
Password: [secure password]
```

#### Create Bank Checker
```
Full Name: Test Checker
Username: test.checker
Email: test.checker@bank.com
Role: BANK_CHECKER
Password: [secure password]
```

#### Create Bank Officer
```
Full Name: Test Officer
Username: test.officer
Email: test.officer@bank.com
Role: BANK OFFICER
Password: [secure password]
```

#### Create Forex Officer
```
Full Name: Test Forex
Username: test.forex
Email: test.forex@bank.com
Role: FOREX OFFICER
Password: [secure password]
```

### Step 3: Test BANK_MAKER Access

**Logout and login as:** test.maker

**Expected Tabs (should see only 2 categories):**
1. **Payment Operations**
   - ✅ Payment Methods (can create LCs)
   - ✅ LC Discrepancies

**Not Visible:**
- ❌ Document Examination
- ❌ Payment Release
- ❌ Forex Allocations
- ❌ LC Settlements
- ❌ SWIFT Messages
- ❌ Analytics
- ❌ Settings menu

**Test Actions:**
1. Try to create a new LC in Payment Methods
2. View LC Discrepancies

### Step 4: Test BANK_CHECKER Access

**Logout and login as:** test.checker

**Expected Tabs (should see only 2 categories):**
1. **Payment Operations**
   - ✅ Document Examination (verify documents)
   - ✅ LC Discrepancies

**Not Visible:**
- ❌ Payment Methods
- ❌ Payment Release
- ❌ Forex Allocations
- ❌ LC Settlements
- ❌ SWIFT Messages
- ❌ Analytics
- ❌ Settings menu

**Test Actions:**
1. Try to verify documents in Document Examination
2. View LC Discrepancies

### Step 5: Test BANK OFFICER Access

**Logout and login as:** test.officer

**Expected Tabs (should see 3 categories):**
1. **Payment Operations**
   - ✅ Payment Release
2. **Forex & Settlements**
   - ✅ LC Settlements
3. **Communication & Issues**
   - ✅ SWIFT Messages
4. **Analytics**
   - ✅ Analytics

**Not Visible:**
- ❌ Payment Methods
- ❌ Document Examination
- ❌ Forex Allocations
- ❌ Service Charges
- ❌ Settings menu

**Test Actions:**
1. Try to release a payment
2. View LC settlements
3. Check SWIFT messages
4. View analytics dashboard

### Step 6: Test FOREX OFFICER Access

**Logout and login as:** test.forex

**Expected Tabs (should see only 1 category):**
1. **Forex & Settlements**
   - ✅ Forex Allocations
   - ✅ LC Settlements

**Not Visible:**
- ❌ Payment Methods
- ❌ Document Examination
- ❌ Payment Release
- ❌ SWIFT Messages
- ❌ Analytics
- ❌ Service Charges
- ❌ Settings menu

**Test Actions:**
1. Try to manage forex allocations
2. View LC settlements

### Step 7: Verify Maker-Checker Workflow

This tests the complete workflow:

1. **Login as BANK_MAKER**
   - Create a new LC application in Payment Methods
   - Note the LC ID

2. **Logout, login as BANK_CHECKER**
   - Should NOT see the LC in Payment Methods (no access)
   - When exporter submits documents, should see them in Document Examination
   - Verify/reject the documents

3. **Logout, login as BANK OFFICER**
   - Should NOT see Payment Methods or Document Examination
   - Should see verified LC in Payment Release
   - Release the payment

4. **Logout, login as FOREX OFFICER**
   - Should NOT see any payment operations tabs
   - Should see forex allocations for the LC
   - Process forex settlement

5. **Logout, login as BANK_APPROVER**
   - Should see ALL tabs
   - Can monitor the entire workflow
   - Can intervene at any stage if needed

## Verification Checklist

### Role Separation Verified ✓
- [ ] BANK_MAKER only sees Payment Methods
- [ ] BANK_CHECKER only sees Document Examination
- [ ] BANK OFFICER only sees operations (release, settlements, SWIFT, analytics)
- [ ] FOREX OFFICER only sees forex-related tabs
- [ ] No sub-role sees Settings menu
- [ ] Only BANK_APPROVER sees all tabs and Settings

### User Management Verified ✓
- [ ] BANK_APPROVER can create users
- [ ] BANK_APPROVER can only create users in BANKS organization
- [ ] BANK_APPROVER cannot create ADMIN users
- [ ] Sub-roles (MAKER, CHECKER, OFFICER) cannot see Settings menu
- [ ] User creation validates role names (exact match required)

### Portal Access Verified ✓
- [ ] All created users can login successfully
- [ ] All users can access Banks Portal (not redirected)
- [ ] Each user sees only their designated tabs
- [ ] No unauthorized tab access attempts succeed

## Troubleshooting

### User can't login
```bash
# Check user exists and is active
curl http://localhost:3001/api/users | jq '.[] | select(.username=="test.maker")'
```

### User sees wrong tabs
1. Check browser console for role information
2. Verify role name matches exactly (case-sensitive, spaces vs underscores)
3. Clear browser cache and localStorage
4. Re-login

### Settings menu not showing for approver
1. Verify role ends with `_APPROVER`
2. Check `roleGates.ts` includes the role in `canManageUsers()`
3. Clear browser cache

### Access denied error
1. Check role is in portal's `allowedRoles` array in `/ui/src/pages/index.tsx`
2. Verify role exists in `UserRole` type in AuthContext.tsx
3. Check API logs for permission errors

## Expected Console Output

When roles are working correctly, you should see in browser console:

```
[Banks Portal] User role: BANK_MAKER
[Banks Portal] Visible tabs: 1 category, 2 tabs
```

```
[Banks Portal] User role: BANK_CHECKER
[Banks Portal] Visible tabs: 1 category, 2 tabs
```

```
[Banks Portal] User role: BANK OFFICER
[Banks Portal] Visible tabs: 3 categories, 4 tabs
```

```
[Banks Portal] User role: FOREX OFFICER
[Banks Portal] Visible tabs: 1 category, 2 tabs
```

```
[Banks Portal] User role: BANK_APPROVER
[Banks Portal] Visible tabs: ALL (super admin privileges)
```

## Success Criteria

✅ **All tests pass when:**
1. Each role sees only their designated tabs
2. BANK_MAKER cannot access checker/officer functions
3. BANK_CHECKER cannot access maker/officer functions
4. BANK OFFICER cannot access maker/checker functions
5. FOREX OFFICER isolated to forex operations only
6. BANK_APPROVER has full access
7. Settings → User Management only visible to approvers
8. Users can be created successfully with correct roles
9. No TypeScript errors during build
10. No console errors during portal navigation

## Report Issues

If any test fails, report with:
1. User role being tested
2. Expected behavior
3. Actual behavior
4. Browser console errors
5. API logs (if applicable)
