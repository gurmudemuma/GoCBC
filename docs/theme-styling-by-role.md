# Theme Styling by Role

## Overview
All users within the same organization now share the same visual theme, regardless of their specific role. This creates a cohesive brand experience and makes it clear which organization a user belongs to.

---

## Theme Mapping

### 🏦 Banks Organization - Black & Gold Theme
**All these roles get the BANKS theme:**
- `BANK_APPROVER` (Portal Administrator)
- `BANK OFFICER` (Operations)
- `BANK_MAKER` (Transaction Initiator)
- `BANK_CHECKER` (Document Verifier)
- `FOREX OFFICER` (Forex Specialist)

**Visual Style:**
- Primary Color: Black (#000000)
- Accent Color: Gold (#FFD700)
- Gradient: Black to Dark Gray
- Navigation Bar: Black with gold accents
- Buttons: Black/Gold theme
- Status Chips: Black, White, Purple, Golden palette

---

### 🏛️ NBE Organization - NBE Theme
**All these roles get the NBE theme:**
- `NBE_APPROVER` (Portal Administrator)
- `NBE OFFICER` (Operations Officer)
- `NBE_ANALYST` (Data Analyst)

**Visual Style:**
- Primary Color: NBE Blue
- Accent Color: NBE secondary colors
- Navigation Bar: NBE branded colors

---

### ☕ ECTA Organization - ECTA Theme
**All these roles get the ECTA theme:**
- `ECTA_APPROVER` (Portal Administrator)
- `ECTA_OFFICER` (Operations Officer)
- `ECTA_SUPERVISOR` (Supervisor)
- `ECTA_INSPECTOR` (Inspector)

**Visual Style:**
- Primary Color: ECTA Brown/Coffee
- Accent Color: ECTA secondary colors
- Navigation Bar: ECTA branded colors

---

### 📊 ECX Organization - ECX Theme
**All these roles get the ECX theme:**
- `ECX_APPROVER` (Portal Administrator)
- `ECX_OPERATOR` (Exchange Operator)

**Visual Style:**
- Primary Color: ECX Green
- Accent Color: ECX secondary colors
- Navigation Bar: ECX branded colors

---

### 🛃 Customs Organization - Customs Theme
**All these roles get the CUSTOMS theme:**
- `CUSTOMS_APPROVER` (Portal Administrator)
- `CUSTOMS_INSPECTOR` (Customs Inspector)

**Visual Style:**
- Primary Color: Customs Blue
- Accent Color: Customs secondary colors
- Navigation Bar: Customs branded colors

---

### 🚢 Shipping Organization - Shipping Theme
**All these roles get the SHIPPING theme:**
- `SHIPPING_APPROVER` (Portal Administrator)
- `SHIPPING_OPERATOR` (Shipping Operator)

**Visual Style:**
- Primary Color: Shipping Navy
- Accent Color: Shipping secondary colors
- Navigation Bar: Shipping branded colors

---

### 📦 Exporter Organization - Exporter Theme
**All these roles get the EXPORTER theme:**
- `EXPORTER` (Exporter user)

**Visual Style:**
- Primary Color: Black (#000000)
- Accent Color: Gold (#FFD700)
- Gradient: Black to Dark Gray
- Special styling: Purple and Golden accents
- Same luxury feel as Banks

---

### 👨‍💼 System Administrator - Banks Theme (Default)
**Admin users get the BANKS theme by default:**
- `ADMIN` (Super Administrator)

**Visual Style:**
- Same as Banks theme
- Black & Gold color scheme

---

## Implementation Details

### How It Works

The `ThemeContext.tsx` now intelligently maps all sub-roles to their parent organization's theme:

```typescript
// Example: All Banks roles map to BANKS theme
const banksRoles = ['BANK_MAKER', 'BANK_CHECKER', 'BANK OFFICER', 'FOREX OFFICER', 'BANK', 'BANKS'];
if (banksRoles.includes(normalizedRole)) {
  normalizedRole = 'BANKS';
}
```

### Benefits

1. **Consistent Branding**: All users in an organization see the same colors and styling
2. **Clear Identity**: User immediately knows which organization they're working in
3. **Professional Look**: No visual confusion between different role levels
4. **User Experience**: Familiar experience regardless of permission level

### Visual Components Affected

All these UI elements will share the organization theme:

✅ **Navigation Bar** - Header background, text colors, icons  
✅ **Buttons** - Primary, secondary, action buttons  
✅ **Status Chips** - Status indicators, badges  
✅ **Tables** - Row highlights, selections  
✅ **Cards** - Card headers, borders  
✅ **Modals** - Dialog titles, action buttons  
✅ **Forms** - Input focus colors, labels  
✅ **Progress Indicators** - Loading spinners, progress bars  
✅ **Notifications** - Toast messages, alerts  

---

## Example User Experience

### BANK_MAKER User Login
1. Logs in with username `john.maker`
2. Sees **black navigation bar with gold accents** ✨
3. Navigates to Banks Portal
4. All buttons and UI elements use **black & gold theme**
5. Status chips show **black, white, purple, golden** palette
6. Clear visual identity: "I'm working in the Banks organization"

### BANK_CHECKER User Login
1. Logs in with username `jane.checker`
2. Sees **same black navigation bar with gold accents** ✨
3. Different tabs visible (Document Examination)
4. But **same visual styling as BANK_MAKER**
5. Consistent brand experience across all Banks users

### FOREX OFFICER User Login
1. Logs in with username `forex.specialist`
2. Sees **same black navigation bar with gold accents** ✨
3. Only sees Forex-specific tabs
4. But **same visual styling as other Banks users**
5. No confusion about which organization they belong to

---

## Testing Theme Consistency

### Quick Visual Test

1. **Create test users:**
   - BANK_MAKER (test.maker)
   - BANK_CHECKER (test.checker)
   - BANK OFFICER (test.officer)
   - FOREX OFFICER (test.forex)

2. **Login as each user and verify:**
   - ✅ Navigation bar is BLACK with GOLD accents
   - ✅ Primary buttons are BLACK/GOLD
   - ✅ Organization logo/branding is consistent
   - ✅ Status chips use Banks color palette
   - ✅ No visual difference between role levels

3. **Expected Result:**
   - All 4 users see the **exact same visual theme**
   - Only the **available tabs differ** based on permissions
   - Navigation bar, colors, fonts all identical

---

## Special Cases

### ADMIN (Super Admin)
- Gets Banks theme by default
- Can access all portals
- Theme changes when viewing different organization's portal

### Mixed Organization Portals
- If a user somehow has access to multiple organizations
- Theme is determined by their primary role
- Switching portals doesn't change theme

---

## Color Reference

### Banks Organization Colors
```css
Primary: #000000 (Black)
Accent: #FFD700 (Gold)
Secondary: #800080 (Purple)
Background: Linear gradient black to dark gray
Text: White on dark, Black on light
Hover: Gold highlight
```

### Status Chip Colors (Banks/Exporter)
```
Pending: Purple
Approved: Golden
Completed: White
In Progress: Black
Rejected: Red
Warning: Orange
```

---

## Troubleshooting

### User seeing wrong theme colors

**Check:**
1. User's role is correctly set in database
2. Role name matches exactly (spaces, underscores, case)
3. Browser cache cleared (Ctrl+Shift+R)
4. User logged out and back in

**Fix:**
```bash
# Check user's role
curl http://localhost:3001/api/users | jq '.[] | select(.username=="test.maker")'

# Should show: "role": "BANK_MAKER"
```

### Theme not applying to new components

**Check:**
1. Component using `useTheme()` from Material-UI
2. Component wrapped in ThemeProvider
3. Using theme colors from theme object

**Example:**
```typescript
import { useTheme } from '@mui/material/styles';

const MyComponent = () => {
  const theme = useTheme();
  
  return (
    <Box sx={{ 
      backgroundColor: theme.palette.primary.main,
      color: theme.palette.primary.contrastText 
    }}>
      Themed content
    </Box>
  );
};
```

---

## Future Enhancements

### Potential Additions

1. **User Preference**: Allow users to choose light/dark mode within their org theme
2. **Custom Branding**: Organization admins upload custom logos
3. **Accessibility Themes**: High contrast modes for accessibility
4. **Seasonal Themes**: Special holiday or seasonal color schemes
5. **Role Badges**: Small visual indicators showing role level

---

## Files Modified

**Theme Implementation:**
```
/ui/src/contexts/ThemeContext.tsx
- Added sub-role mappings for all organizations
- Ensures consistent theme across role levels
```

**No other files needed changes** - theme is applied globally through Material-UI's ThemeProvider!

---

## Summary

✅ **All Banks users now share the same black & gold theme**  
✅ **All NBE users share the NBE theme**  
✅ **All ECTA users share the ECTA theme**  
✅ **All ECX users share the ECX theme**  
✅ **All Customs users share the Customs theme**  
✅ **All Shipping users share the Shipping theme**  
✅ **Build successful, no errors**  
✅ **Consistent branding across permission levels**  

---

**Last Updated:** December 3, 2026  
**Status:** ✅ Implemented and Tested
