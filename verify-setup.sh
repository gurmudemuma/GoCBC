#!/bin/bash

# GoCBC Portal Setup Verification Script
# This script verifies that all 6 portal admin users are correctly configured

echo "=================================="
echo "GoCBC Portal Setup Verification"
echo "=================================="
echo ""

# Color codes
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Check if services are running
echo "1. Checking Services..."
echo "------------------------"

API_RUNNING=$(lsof -i:3001 | grep LISTEN | wc -l)
UI_RUNNING=$(lsof -i:3000 | grep LISTEN | wc -l)

if [ "$API_RUNNING" -gt 0 ]; then
    echo -e "${GREEN}✓${NC} API Server running on port 3001"
else
    echo -e "${RED}✗${NC} API Server NOT running on port 3001"
    echo "  Run: cd api && npm run dev"
fi

if [ "$UI_RUNNING" -gt 0 ]; then
    echo -e "${GREEN}✓${NC} UI Server running on port 3000"
else
    echo -e "${RED}✗${NC} UI Server NOT running on port 3000"
    echo "  Run: cd ui && npm run dev"
fi

echo ""

# Check database users
echo "2. Checking Database Portal Admin Users..."
echo "-------------------------------------------"

PGPASSWORD=cecbs123 psql -h localhost -U cecbs -d cecbs -t -c "
SELECT 
    CASE 
        WHEN username = 'bank_admin' AND role = 'BANK_APPROVER' THEN '✓ BANKS Portal (bank_admin)'
        WHEN username = 'nbe_admin' AND role = 'NBE_APPROVER' THEN '✓ NBE Portal (nbe_admin)'
        WHEN username = 'ecta_admin' AND role = 'ECTA_APPROVER' THEN '✓ ECTA Portal (ecta_admin)'
        WHEN username = 'ecx_admin' AND role = 'ECX_APPROVER' THEN '✓ ECX Portal (ecx_admin)'
        WHEN username = 'customs_admin' AND role = 'CUSTOMS_APPROVER' THEN '✓ CUSTOMS Portal (customs_admin)'
        WHEN username = 'shipping_admin' AND role = 'SHIPPING_APPROVER' THEN '✓ SHIPPING Portal (shipping_admin)'
        ELSE '✗ ' || username || ' has wrong role: ' || role
    END as status
FROM users 
WHERE username IN ('ecta_admin', 'nbe_admin', 'bank_admin', 'ecx_admin', 'customs_admin', 'shipping_admin')
ORDER BY 
    CASE username
        WHEN 'bank_admin' THEN 1
        WHEN 'nbe_admin' THEN 2
        WHEN 'ecta_admin' THEN 3
        WHEN 'ecx_admin' THEN 4
        WHEN 'customs_admin' THEN 5
        WHEN 'shipping_admin' THEN 6
    END;
" 2>/dev/null

if [ $? -eq 0 ]; then
    echo ""
    echo -e "${GREEN}Database check completed${NC}"
else
    echo -e "${RED}✗ Database connection failed${NC}"
    echo "  Check if PostgreSQL is running"
fi

echo ""

# Check UI routing files
echo "3. Checking UI Route Protection..."
echo "-----------------------------------"

check_file_contains() {
    local file=$1
    local pattern=$2
    local description=$3
    
    if grep -q "$pattern" "$file" 2>/dev/null; then
        echo -e "${GREEN}✓${NC} $description"
        return 0
    else
        echo -e "${RED}✗${NC} $description"
        return 1
    fi
}

check_file_contains "ui/src/pages/index.tsx" "BANK_APPROVER" "BANK_APPROVER in routing"
check_file_contains "ui/src/pages/index.tsx" "NBE_APPROVER" "NBE_APPROVER in routing"
check_file_contains "ui/src/pages/index.tsx" "ECTA_APPROVER" "ECTA_APPROVER in routing"
check_file_contains "ui/src/pages/index.tsx" "ECX_APPROVER" "ECX_APPROVER in routing"
check_file_contains "ui/src/pages/index.tsx" "CUSTOMS_APPROVER" "CUSTOMS_APPROVER in routing"
check_file_contains "ui/src/pages/index.tsx" "SHIPPING_APPROVER" "SHIPPING_APPROVER in routing"

echo ""

# Check portal page protection
echo "4. Checking Portal Page Protection..."
echo "--------------------------------------"

check_file_contains "ui/src/pages/portals/banks.tsx" "BANK_APPROVER" "banks.tsx allows BANK_APPROVER"
check_file_contains "ui/src/pages/portals/nbe.tsx" "NBE_APPROVER" "nbe.tsx allows NBE_APPROVER"
check_file_contains "ui/src/pages/portals/ecta.tsx" "ECTA_APPROVER" "ecta.tsx allows ECTA_APPROVER"
check_file_contains "ui/src/pages/portals/ecx.tsx" "ECX_APPROVER" "ecx.tsx allows ECX_APPROVER"
check_file_contains "ui/src/pages/portals/customs.tsx" "CUSTOMS_APPROVER" "customs.tsx allows CUSTOMS_APPROVER"
check_file_contains "ui/src/pages/portals/shipping.tsx" "SHIPPING_APPROVER" "shipping.tsx allows SHIPPING_APPROVER"

echo ""

# Check logo mapping
echo "5. Checking Logo & Theme Mapping..."
echo "------------------------------------"

check_file_contains "ui/src/components/OrganizationLogo.tsx" "orgKey.replace('_APPROVER', '')" "Logo strips _APPROVER suffix"
check_file_contains "ui/src/components/OrganizationLogo.tsx" "BANK.*BANKS" "Logo maps BANK → BANKS"
check_file_contains "ui/src/contexts/ThemeContext.tsx" "replace('_APPROVER', '')" "Theme strips _APPROVER suffix"

echo ""

# Summary
echo "=================================="
echo "Verification Summary"
echo "=================================="
echo ""
echo "Next Steps:"
echo "1. Open browser: http://localhost:3000"
echo "2. Test each portal login:"
echo "   - bank_admin / password123"
echo "   - nbe_admin / password123"
echo "   - ecta_admin / password123"
echo "   - ecx_admin / password123"
echo "   - customs_admin / password123"
echo "   - shipping_admin / password123"
echo ""
echo "3. For each portal, verify:"
echo "   ✓ Logo displays correctly"
echo "   ✓ Theme color is correct"
echo "   ✓ Tabs are visible"
echo "   ✓ No 404 errors"
echo ""
echo "Full testing guide: MANUAL-TESTING-GUIDE.md"
echo "Complete checklist: PORTAL-TESTING-CHECKLIST.md"
echo ""
