#!/bin/bash

# ============================================================================
# GoCBC Workflow Testing Script
# Tests each workflow component individually before running full E2E test
# ============================================================================

set -e

API_BASE="http://localhost:3001/api/v1"
COOKIE_DIR=$(mktemp -d)
ADMIN_COOKIE_FILE="$COOKIE_DIR/admin.txt"
ECTA_COOKIE_FILE="$COOKIE_DIR/ecta.txt"
BANK_COOKIE_FILE="$COOKIE_DIR/bank.txt"
NBE_COOKIE_FILE="$COOKIE_DIR/nbe.txt"
APPLICANT_COOKIE_FILE="$COOKIE_DIR/applicant.txt"
TEST_DOCUMENT_FILE="$COOKIE_DIR/workflow-document.txt"

cleanup_test_cookies() {
    rm -f "$ADMIN_COOKIE_FILE" "$ECTA_COOKIE_FILE" "$BANK_COOKIE_FILE" "$NBE_COOKIE_FILE" "$APPLICANT_COOKIE_FILE" "$TEST_DOCUMENT_FILE"
    rmdir "$COOKIE_DIR"
}
trap cleanup_test_cookies EXIT

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'

# Test counters
PASSED=0
FAILED=0

print_header() {
    echo ""
    echo -e "${CYAN}╔════════════════════════════════════════════════════════════════╗${NC}"
    echo -e "${CYAN}║ $(printf '%-62s' "$1") ║${NC}"
    echo -e "${CYAN}╚════════════════════════════════════════════════════════════════╝${NC}"
    echo ""
}

print_test() {
    echo -e "${BLUE}▶ Testing: $1${NC}"
}

print_pass() {
    echo -e "${GREEN}✓ PASS: $1${NC}"
    PASSED=$((PASSED + 1))
}

print_fail() {
    echo -e "${RED}✗ FAIL: $1${NC}"
    FAILED=$((FAILED + 1))
}

print_info() {
    echo -e "${YELLOW}ℹ $1${NC}"
}

# ============================================================================
# TEST 1: Infrastructure
# ============================================================================
print_header "TEST 1: Infrastructure Status"

print_test "Docker containers running"
CONTAINER_COUNT=$(docker ps 2>/dev/null | grep -c "Up" || echo "0")
if [ "$CONTAINER_COUNT" -ge 10 ]; then
    print_pass "Docker infrastructure ($CONTAINER_COUNT containers running)"
else
    print_fail "Not enough containers running ($CONTAINER_COUNT)"
fi

print_test "PostgreSQL connectivity"
if docker exec cecbs-postgres pg_isready -U cecbs 2>/dev/null | grep -q "accepting"; then
    print_pass "PostgreSQL is ready"
else
    print_fail "PostgreSQL not accessible"
fi

print_test "API server health"
HEALTH_RESPONSE=$(curl -s http://localhost:3001/health 2>/dev/null || echo "")
if echo "$HEALTH_RESPONSE" | grep -q "status"; then
    print_pass "API server is healthy"
else
    print_fail "API server not responding"
fi

# ============================================================================
# TEST 2: Authentication
# ============================================================================
print_header "TEST 2: Authentication Workflow"

print_test "Admin user login"
LOGIN_RESPONSE=$(curl -s -c "$ADMIN_COOKIE_FILE" -X POST "$API_BASE/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin123"}' 2>/dev/null)

if echo "$LOGIN_RESPONSE" | grep -q '"token"'; then
    ADMIN_TOKEN=$(echo "$LOGIN_RESPONSE" | grep -o '"token":"[^"]*' | cut -d'"' -f4)
    print_pass "Admin login successful (token received)"
    AUTH_HEADER="-H \"Authorization: Bearer $ADMIN_TOKEN\""
elif echo "$LOGIN_RESPONSE" | grep -q '"cookieAuth":true'; then
    print_pass "Admin login successful (Cookie Auth enabled)"
    AUTH_HEADER="-b cookies.txt"
    ADMIN_TOKEN="COOKIE_AUTH"
else
    print_fail "Admin login failed"
    echo "$LOGIN_RESPONSE" | head -5
    echo ""
    echo "Exiting - cannot proceed without authentication"
    exit 1
fi

if [ "$ADMIN_TOKEN" != "COOKIE_AUTH" ]; then
    AUTH_ARGS=(-H "Authorization: Bearer $ADMIN_TOKEN")
else
    AUTH_ARGS=(-b "$ADMIN_COOKIE_FILE")
fi

print_test "ECTA user login"
ECTA_LOGIN_RESPONSE=$(curl -s -c "$ECTA_COOKIE_FILE" -X POST "$API_BASE/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"ecta_admin","password":"password123"}' 2>/dev/null)

if echo "$ECTA_LOGIN_RESPONSE" | grep -qE '"token"|"cookieAuth":true'; then
    ECTA_TOKEN=$(echo "$ECTA_LOGIN_RESPONSE" | grep -o '"token":"[^"]*' | cut -d'"' -f4)
    print_pass "ECTA login successful"
    if [ -n "$ECTA_TOKEN" ] && [ "$ECTA_TOKEN" != "null" ]; then
        ECTA_AUTH_HEADER="-H \"Authorization: Bearer $ECTA_TOKEN\""
    else
        ECTA_AUTH_HEADER="-b ecta_cookies.txt"
    fi
else
    print_fail "ECTA login failed"
    echo "$ECTA_LOGIN_RESPONSE" | head -5
    echo ""
    echo "Warning: ECTA user not available - contract approval may fail"
    ECTA_AUTH_ARGS=("${AUTH_ARGS[@]}")
fi

# Ensure curl receives authentication as separate arguments; quotes stored in
# a scalar header string are not interpreted during unquoted expansion.
if [ -n "$ECTA_TOKEN" ] && [ "$ECTA_TOKEN" != "null" ]; then
    ECTA_AUTH_ARGS=(-H "Authorization: Bearer $ECTA_TOKEN")
else
    ECTA_AUTH_ARGS=(-b "$ECTA_COOKIE_FILE")
fi

print_test "Bank approver login"
BANK_LOGIN_RESPONSE=$(curl -s -c "$BANK_COOKIE_FILE" -X POST "$API_BASE/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"bank_admin","password":"password123"}' 2>/dev/null)
if echo "$BANK_LOGIN_RESPONSE" | grep -qE '"token"|"cookieAuth":true'; then
    BANK_TOKEN=$(echo "$BANK_LOGIN_RESPONSE" | grep -o '"token":"[^"]*' | cut -d'"' -f4)
    if [ -n "$BANK_TOKEN" ] && [ "$BANK_TOKEN" != "null" ]; then
        BANK_AUTH_ARGS=(-H "Authorization: Bearer $BANK_TOKEN")
    else
        BANK_AUTH_ARGS=(-b "$BANK_COOKIE_FILE")
    fi
    print_pass "Bank approver login successful"
else
    print_fail "Bank approver login failed"
    echo "$BANK_LOGIN_RESPONSE" | head -5
    BANK_AUTH_ARGS=()
fi

print_test "NBE approver login"
NBE_LOGIN_RESPONSE=$(curl -s -c "$NBE_COOKIE_FILE" -X POST "$API_BASE/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"nbe_admin","password":"password123"}' 2>/dev/null)
if echo "$NBE_LOGIN_RESPONSE" | grep -qE '"token"|"cookieAuth":true'; then
    NBE_TOKEN=$(echo "$NBE_LOGIN_RESPONSE" | grep -o '"token":"[^"]*' | cut -d'"' -f4)
    if [ -n "$NBE_TOKEN" ] && [ "$NBE_TOKEN" != "null" ]; then
        NBE_AUTH_ARGS=(-H "Authorization: Bearer $NBE_TOKEN")
    else
        NBE_AUTH_ARGS=(-b "$NBE_COOKIE_FILE")
    fi
    print_pass "NBE approver login successful"
else
    print_fail "NBE approver login failed"
    echo "$NBE_LOGIN_RESPONSE" | head -5
    NBE_AUTH_ARGS=()
fi

# ============================================================================
# TEST 3: Exporter Registration
# ============================================================================
print_header "TEST 3: Exporter Registration Workflow"

TIMESTAMP=$(date +%s)
# Use last 10 digits for TIN to comply with validation
TIN_NUMBER=$(echo "$TIMESTAMP" | tail -c 11)
# Use a shorter timestamp for phone to keep it within 15 digits
PHONE_SUFFIX=$(echo "$TIMESTAMP" | tail -c 7)
APP_ID="APP-TEST-$TIMESTAMP"
EXPORTER_ID="EXP-TEST-$TIMESTAMP"

print_test "Create exporter application"
APP_RESPONSE=$(curl -s -X POST "$API_BASE/exporters/exporter-applications" \
  -H "Content-Type: application/json" \
  -d "{
    \"companyName\": \"Test Exporter $TIMESTAMP\",
    \"tinNumber\": \"$TIN_NUMBER\",
    \"email\": \"test$TIMESTAMP@example.com\",
    \"phone\": \"+251911$PHONE_SUFFIX\",
    \"address\": \"Addis Ababa\",
    \"city\": \"Addis Ababa\",
    \"businessType\": \"Coffee Exporter\",
    \"registrationNumber\": \"REG$TIMESTAMP\",
    \"businessLicenseNumber\": \"BL$TIMESTAMP\",
    \"capitalRequirement\": \"25000000\",
    \"professionalTaster\": true,
    \"contactPerson\": \"Test Manager\",
    \"bankAccountNumber\": \"1000123456789\"
  }" 2>/dev/null)

if echo "$APP_RESPONSE" | grep -qE "applicationId|application_id|success.*true"; then
    print_pass "Exporter application created"
    
    # Extract application ID
    APPLICATION_ID=$(echo "$APP_RESPONSE" | grep -o '"applicationId":"[^"]*' | cut -d'"' -f4)
    if [ -z "$APPLICATION_ID" ]; then
        APPLICATION_ID=$(echo "$APP_RESPONSE" | grep -o '"application_id":"[^"]*' | cut -d'"' -f4)
    fi
    
    if [ -n "$APPLICATION_ID" ]; then
        print_info "Application ID: $APPLICATION_ID"

        APPLICANT_USERNAME=$(echo "$APP_RESPONSE" | jq -r '.data.credentials.username // empty')
        APPLICANT_PASSWORD=$(echo "$APP_RESPONSE" | jq -r '.data.credentials.tempPassword // empty')
        APPLICANT_LOGIN_RESPONSE=$(curl -s -c "$APPLICANT_COOKIE_FILE" -X POST "$API_BASE/auth/login" \
          -H "Content-Type: application/json" \
          -d "$(jq -n --arg username "$APPLICANT_USERNAME" --arg password "$APPLICANT_PASSWORD" '{username:$username,password:$password}')" 2>/dev/null)
        if echo "$APPLICANT_LOGIN_RESPONSE" | grep -qE '"token"|"cookieAuth":true'; then
            APPLICANT_TOKEN=$(echo "$APPLICANT_LOGIN_RESPONSE" | grep -o '"token":"[^"]*' | cut -d'"' -f4)
            if [ -n "$APPLICANT_TOKEN" ] && [ "$APPLICANT_TOKEN" != "null" ]; then
                APPLICANT_AUTH_ARGS=(-H "Authorization: Bearer $APPLICANT_TOKEN")
            else
                APPLICANT_AUTH_ARGS=(-b "$APPLICANT_COOKIE_FILE")
            fi
            print_pass "Applicant document-submission login successful"
        else
            APPLICANT_AUTH_ARGS=()
            print_fail "Applicant document-submission login failed"
            echo "$APPLICANT_LOGIN_RESPONSE" | head -5
        fi
        
        # Approve the application
        print_test "Approving exporter application"
        FUTURE_DATE=$(date -d "+1 year" +%Y-%m-%d 2>/dev/null || date -v +1y +%Y-%m-%d 2>/dev/null || echo "2027-12-31")
        APPROVE_RESPONSE=$(curl -s -X POST "$API_BASE/exporters/exporter-applications/$APPLICATION_ID/approve" \
          "${AUTH_ARGS[@]}" \
          -H "Content-Type: application/json" \
          -d "{
            \"exporterId\": \"$EXPORTER_ID\",
            \"ectaLicenseNumber\": \"LIC_$TIMESTAMP\",
            \"licenseExpiryDate\": \"$FUTURE_DATE\",
            \"bankName\": \"Commercial Bank of Ethiopia\",
            \"bankBranch\": \"Addis Ababa Branch\"
          }" 2>/dev/null)
        
        if echo "$APPROVE_RESPONSE" | grep -qE "success.*true|approved|exporterId"; then
            print_pass "Exporter approved and registered on blockchain"
            sleep 3
        else
            print_fail "Exporter approval failed"
            echo "$APPROVE_RESPONSE" | head -10
        fi
    fi
else
    print_fail "Exporter application creation failed"
    echo "$APP_RESPONSE" | head -10
fi

# ============================================================================
# TEST 4: Contract Management
# ============================================================================
print_header "TEST 4: Contract Management Workflow"

CONTRACT_ID="CONTRACT-TEST-$TIMESTAMP"

print_test "Create export contract"
CONTRACT_RESPONSE=$(curl -s -X POST "$API_BASE/contracts" \
  "${AUTH_ARGS[@]}" \
  -H "Content-Type: application/json" \
  -d "{
    \"contractID\": \"$CONTRACT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"buyerID\": \"BUYER-TEST\",
    \"buyerName\": \"Test Buyer Inc\",
    \"buyerCountry\": \"USA\",
    \"buyerBank\": \"Chase Bank\",
    \"exporterBank\": \"Commercial Bank of Ethiopia\",
    \"coffeeType\": \"Arabica\",
    \"quantity\": 1000,
    \"pricePerKg\": 5.50,
    \"totalValue\": 5500,
    \"currency\": \"USD\",
    \"deliveryDate\": \"2026-12-31\",
    \"icoNumber\": \"ICO-$TIMESTAMP\",
    \"eudrRequired\": false,
    \"paymentMethod\": \"LC\"
  }" 2>/dev/null)

if echo "$CONTRACT_RESPONSE" | grep -qE "contractID|contract_id|success.*true|CONTRACT-TEST"; then
    print_pass "Contract created"

    print_test "Register LC approval and issuance documents"
    DOCS_REGISTERED=0
    for DOCUMENT_TYPE in CONTRACT_SIGNED PROFORMA_INVOICE CERTIFICATE_OF_ORIGIN PURCHASE_ORDER QUALITY_CERTIFICATE EXPORTER_LICENSE CONTRACT_APPROVAL; do
        DOCUMENT_ID="DOC-TEST-$TIMESTAMP-$DOCUMENT_TYPE"
        printf 'Workflow test document: %s (%s)\n' "$DOCUMENT_TYPE" "$TIMESTAMP" > "$TEST_DOCUMENT_FILE"
        DOCUMENT_RESPONSE=$(curl -s -X POST "$API_BASE/documents/upload" \
          "${APPLICANT_AUTH_ARGS[@]}" \
          -F "file=@$TEST_DOCUMENT_FILE;filename=$DOCUMENT_ID.pdf" \
          -F "entityType=CONTRACT" \
          -F "entityId=$CONTRACT_ID" \
          -F "documentType=$DOCUMENT_TYPE" \
          -F "fileName=$DOCUMENT_ID.pdf" 2>/dev/null)
        if echo "$DOCUMENT_RESPONSE" | grep -q '"success":true'; then
            DOCS_REGISTERED=$((DOCS_REGISTERED + 1))
        else
            echo "$DOCUMENT_TYPE registration failed: $(echo "$DOCUMENT_RESPONSE" | head -1)"
        fi
    done
    if [ "$DOCS_REGISTERED" -eq 7 ]; then
        print_pass "LC approval and issuance documents registered"
    else
        print_fail "LC document registration incomplete ($DOCS_REGISTERED of 7)"
    fi
    
    # Approve the contract; this also creates the contract's LC.
    print_test "Approving contract"
    APPROVE_CONTRACT_RESPONSE=$(curl -s -X POST "$API_BASE/contracts/$CONTRACT_ID/approve" \
      "${ECTA_AUTH_ARGS[@]}" \
      -H "Content-Type: application/json" \
      -d "{\"approvedBy\": \"ectaAdmin\", \"remarks\": \"Test approval\"}" 2>/dev/null)
    
    if echo "$APPROVE_CONTRACT_RESPONSE" | grep -qE "success.*true|approved|APPROVED"; then
        print_pass "Contract approved"
        sleep 2
    else
        print_fail "Contract approval failed (non-blocking)"
        # Don't fail the test, as the contract might be auto-approved or not require approval
    fi
else
    print_fail "Contract creation failed"
    echo "$CONTRACT_RESPONSE" | head -10
fi

# ============================================================================
# TEST 5: Letter of Credit
# ============================================================================
print_header "TEST 5: Letter of Credit Workflow"

LC_NUMBER="LC-$CONTRACT_ID"

print_test "Verify LC request was created by contract approval"
LC_RESPONSE=$(curl -s -X GET "$API_BASE/banking/lc/$LC_NUMBER" \
  "${AUTH_ARGS[@]}" 2>/dev/null)
if echo "$LC_RESPONSE" | grep -qE '"success":true|"lcId"|"lcID"'; then
    print_pass "LC request created during contract approval"
else
    print_fail "Contract approval did not create an LC request"
    echo "$LC_RESPONSE" | head -10
fi

print_test "Approve LC as the bank"
LC_APPROVE_RESPONSE=$(curl -s -X POST "$API_BASE/banking/lc/$LC_NUMBER/approve" \
  "${BANK_AUTH_ARGS[@]}" \
  -H "Content-Type: application/json" \
  -d '{"beneficiary":"Test Exporter","advisingBank":"Commercial Bank of Ethiopia","terms":"Workflow test LC"}' 2>/dev/null)
if echo "$LC_APPROVE_RESPONSE" | grep -q '"success":true'; then
    print_pass "LC approved by bank"
else
    print_fail "Bank LC approval failed"
    echo "$LC_APPROVE_RESPONSE" | head -10
fi

print_test "Issue LC as the bank"
LC_ISSUE_RESPONSE=$(curl -s -X POST "$API_BASE/banking/lc/$LC_NUMBER/issue" \
  "${BANK_AUTH_ARGS[@]}" \
  -H "Content-Type: application/json" \
  -d "{
    \"terms\": \"Workflow test LC issuance\",
    \"contractID\": \"$CONTRACT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"amount\": 5500,
    \"currency\": \"USD\"
  }" 2>/dev/null)
if echo "$LC_ISSUE_RESPONSE" | grep -q '"success":true'; then
    print_pass "LC issued by bank"
else
    print_fail "Bank LC issuance failed"
    echo "$LC_ISSUE_RESPONSE" | head -10
fi

FOREX_ID="FOREX_${LC_NUMBER}_REQUEST"
print_test "Confirm forex request as NBE"
FOREX_CONFIRM_RESPONSE=$(curl -s -X POST "$API_BASE/forex/$FOREX_ID/confirm" \
  "${NBE_AUTH_ARGS[@]}" \
  -H "Content-Type: application/json" \
  -d '{"confirmedBy":"nbe_admin","comments":"Workflow test confirmation"}' 2>/dev/null)
if echo "$FOREX_CONFIRM_RESPONSE" | grep -q '"success":true'; then
    print_pass "Forex request confirmed by NBE"
else
    print_fail "NBE forex confirmation failed"
    echo "$FOREX_CONFIRM_RESPONSE" | head -10
fi

print_test "Allocate forex to LC as NBE"
RATE_RESPONSE=$(curl -s -X GET "$API_BASE/forex/rates/USD/current" \
  "${NBE_AUTH_ARGS[@]}" 2>/dev/null)
EXCHANGE_RATE=$(echo "$RATE_RESPONSE" | jq -r '.data.midRate // .data.MidRate // .data.rate // empty')
if [ -z "$EXCHANGE_RATE" ] || [ "$EXCHANGE_RATE" = "null" ]; then
    print_fail "Could not read the active NBE USD exchange rate"
    echo "$RATE_RESPONSE" | head -5
    EXCHANGE_RATE=0
fi

FOREX_ALLOCATE_RESPONSE=$(curl -s -X POST "$API_BASE/forex/allocate" \
  "${NBE_AUTH_ARGS[@]}" \
  -H "Content-Type: application/json" \
  -d "{
    \"forexId\": \"$FOREX_ID\",
    \"lcId\": \"$LC_NUMBER\",
    \"amount\": 5500,
    \"exchangeRate\": $EXCHANGE_RATE,
    \"retentionRate\": 40,
    \"officer\": \"nbe_admin\",
    \"approvalRef\": \"NBE-ALLOC-$TIMESTAMP\"
  }" 2>/dev/null)
if echo "$FOREX_ALLOCATE_RESPONSE" | grep -q '"success":true'; then
    print_pass "Forex allocated to LC"
else
    print_fail "NBE forex allocation failed"
    echo "$FOREX_ALLOCATE_RESPONSE" | head -10
fi

# ============================================================================
# TEST 6: Shipment Creation
# ============================================================================
print_header "TEST 6: Shipment Management Workflow"

SHIPMENT_ID="SHIP-TEST-$TIMESTAMP"

print_test "Create shipment"
SHIPMENT_RESPONSE=$(curl -s -X POST "$API_BASE/shipments" \
  "${AUTH_ARGS[@]}" \
  -H "Content-Type: application/json" \
  -d "{
    \"shipmentID\": \"$SHIPMENT_ID\",
    \"contractID\": \"$CONTRACT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"buyerID\": \"BUYER-TEST\",
    \"quantity\": 1000,
    \"grade\": \"Grade 1\",
    \"channel\": \"ECX\",
    \"ecxLotNumber\": \"LOT-$TIMESTAMP\",
    \"origin\": \"Yirgacheffe\",
    \"destination\": \"USA\",
    \"shippingLine\": \"Maersk\",
    \"containerNumber\": \"CONT$TIMESTAMP\",
    \"icoNumber\": \"ICO-$TIMESTAMP\",
    \"forexRate\": 57.5,
    \"valueUSD\": 5500,
    \"eudrCompliant\": true
  }" 2>/dev/null)

if echo "$SHIPMENT_RESPONSE" | grep -qE "shipmentID|shipment_id|success.*true|SHIP-TEST"; then
    print_pass "Shipment created"
else
    print_fail "Shipment creation failed"
    echo "$SHIPMENT_RESPONSE" | head -10
fi

# ============================================================================
# TEST 7: Quality Inspection
# ============================================================================
print_header "TEST 7: Quality Inspection Workflow"

INSPECTION_ID="INSP-TEST-$TIMESTAMP"

print_test "Request quality inspection"
INSPECTION_RESPONSE=$(curl -s -X POST "$API_BASE/inspection" \
  "${AUTH_ARGS[@]}" \
  -H "Content-Type: application/json" \
  -d "{
    \"inspectionID\": \"$INSPECTION_ID\",
    \"shipmentID\": \"$SHIPMENT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"contractID\": \"$CONTRACT_ID\",
    \"coffeeType\": \"Arabica\",
    \"quantity\": 1000,
    \"sampleSize\": 100
  }" 2>/dev/null)

if echo "$INSPECTION_RESPONSE" | grep -qE "inspectionID|inspection_id|success.*true|pending"; then
    print_pass "Quality inspection requested"
else
    print_fail "Quality inspection request failed"
    echo "$INSPECTION_RESPONSE" | head -10
fi

# ============================================================================
# TEST 8: Forex Operations
# ============================================================================
print_header "TEST 8: Forex Management Workflow"

print_test "Check NBE forex policies"
# NOTE: there is no GET /nbe/forex/retention. The retention policy for a
# commodity is GET /retention/policy/:commodityType (retention.ts:85), which
# returns data.retentionPercentage (default 40); the forex-side equivalent
# is GET /forex/retention-policy/:commodityType (forex.ts:252).
FOREX_RESPONSE=$(curl -s -X GET "$API_BASE/retention/policy/COFFEE" \
  "${AUTH_ARGS[@]}" 2>/dev/null)

if echo "$FOREX_RESPONSE" | grep -qE "retention|policies|COFFEE|success"; then
    print_pass "Forex policies accessible"
else
    print_fail "Forex policies check failed"
    echo "$FOREX_RESPONSE" | head -10
fi

# ============================================================================
# TEST SUMMARY
# ============================================================================
print_header "TEST SUMMARY"

TOTAL=$((PASSED + FAILED))
PASS_RATE=0
if [ $TOTAL -gt 0 ]; then
    PASS_RATE=$((PASSED * 100 / TOTAL))
fi

echo ""
echo -e "${CYAN}Total Tests: $TOTAL${NC}"
echo -e "${GREEN}Passed: $PASSED${NC}"
echo -e "${RED}Failed: $FAILED${NC}"
echo -e "${YELLOW}Pass Rate: ${PASS_RATE}%${NC}"
echo ""

if [ $FAILED -eq 0 ]; then
    echo -e "${GREEN}╔════════════════════════════════════════════════════════════════╗${NC}"
    echo -e "${GREEN}║     ALL WORKFLOWS PASSED - Ready for E2E Test!                 ║${NC}"
    echo -e "${GREEN}╚════════════════════════════════════════════════════════════════╝${NC}"
    echo ""
    echo "You can now run the complete E2E test:"
    echo "  bash complete-e2e-test.sh"
    exit 0
else
    echo -e "${RED}╔════════════════════════════════════════════════════════════════╗${NC}"
    echo -e "${RED}║     SOME WORKFLOWS FAILED - Fix issues before E2E test         ║${NC}"
    echo -e "${RED}╚════════════════════════════════════════════════════════════════╝${NC}"
    exit 1
fi
