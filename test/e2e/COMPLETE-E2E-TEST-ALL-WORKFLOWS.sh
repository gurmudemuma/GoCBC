#!/bin/bash

# ============================================================================
# COMPLETE E2E TEST - ALL 61 PORTAL TABS & WORKFLOWS
# ============================================================================
# Tests EVERY workflow including:
# 1. SWIFT Messages (MT700, MT103, etc.)
# 2. Document Management (upload, verify, reject)
# 3. LC Discrepancies handling
# 4. Forex Repatriation
# 5. Rejection workflows (Quality, Customs, LC, Forex)
# 6. Document signing workflows
# 7. Approval/rejection paths with resubmission
# 8. LC amendments
# 9. Multiple buyers/contracts
# 10. Partial shipments
# ============================================================================

set -eo pipefail

API_BASE="http://localhost:3001/api/v1"
export CECBS_E2E_TEST=1
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# Portable jq fallback for environments (e.g., Windows Git Bash) without jq installed.
# Uses the already-standard Fabric tools image that includes jq.
if ! command -v jq >/dev/null 2>&1; then
  if command -v docker >/dev/null 2>&1; then
    jq() {
      if docker ps --format '{{.Names}}' | grep -q '^cecbs-cli$'; then
        docker exec -i cecbs-cli jq "$@"
      else
        MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' docker run --rm -i \
          -v "$PWD:/work" \
          -w /work \
          hyperledger/fabric-tools:2.5 \
          jq "$@"
      fi
    }
  else
    echo "ERROR: jq is not installed and docker is not available for jq fallback." >&2
    exit 1
  fi
fi

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
NC='\033[0m'
BOLD='\033[1m'

# Generate unique IDs
TIMESTAMP=$(date +%s)
APP_ID=""
EXPORTER_ID="EXP-E2E-${TIMESTAMP}"
CONTRACT_ID="CONTRACT-E2E-${TIMESTAMP}"
CONTRACT_ID_2="CONTRACT-E2E-${TIMESTAMP}-002"
SHIPMENT_ID="SHIP-E2E-${TIMESTAMP}"
SHIPMENT_REJECT_ID="SHIP-E2E-REJECT-${TIMESTAMP}"
SHIPMENT_ID_PARTIAL=""
CUSTOMS_REJECT_ID="CUSTOMS-E2E-REJECT-${TIMESTAMP}"
INSPECTION_ID="INSP-E2E-${TIMESTAMP}"
CUSTOMS_ID="CUSTOMS-E2E-${TIMESTAMP}"
ECX_LOT_NUMBER="ECX-E2E-${TIMESTAMP}"
ECX_LOT_ID=""
EUDR_ID="EUDR-E2E-${TIMESTAMP}"
EUDR_REJECT_ID="EUDR-E2E-REJECT-${TIMESTAMP}"
PHYTO_CERT_ID="PHYTO-E2E-${TIMESTAMP}"
PHYTO_CERT_NUMBER="PHYTO-CERT-E2E-${TIMESTAMP}"
BORDER_CROSSING_ID="BC-E2E-${TIMESTAMP}"
INSURANCE_POLICY_NUMBER="INS-E2E-${TIMESTAMP}"
# Canonical LC id: created on-ledger when ECTA approves the contract (LC handoff).
LC_NUMBER="LC-${CONTRACT_ID}"
LC_NUMBER_2="LC-${CONTRACT_ID_2}"
LC_AMEND_TARGET=""
PAYMENT_ID="PAY-${SHIPMENT_ID}"
EXPORT_PERMIT_NO="PERMIT-${TIMESTAMP}"
PAYMENT_AMOUNT="425000"
MT103_ID="MT103-E2E-${TIMESTAMP}"
BUYER_ID="BUYER-E2E-${TIMESTAMP}"
BUYER_ID_2="BUYER2-E2E-${TIMESTAMP}"
ICO_NUMBER="ICO-${TIMESTAMP}"
# API validation: Ethiopian TIN is exactly 10 digits (no TIN prefix).
TIN_NUMBER=$(printf '%010d' $((TIMESTAMP % 10000000000)))
BANK_ACCOUNT_NUMBER=$(printf '1000%09d' $((TIMESTAMP % 1000000000)))
LICENSE_NUM="ECTA_LIC_${TIMESTAMP}"
SWIFT_REF="SWFT${TIMESTAMP}"
COMPANY_NAME="Yirgacheffe Coffee Export PLC"
DOC_ID_1=""
DOC_ID_2=""
DOC_ID_3=""
FOREX_ID=""
FOREX_REPATRIATION_ID=""
SWIFT_MESSAGE_ID=""

# Tokens
ECTA_TOKEN=""
BANK_TOKEN=""
BANK_CHECKER_TOKEN=""
BANK_APPROVER_TOKEN=""
NBE_TOKEN=""
ADMIN_TOKEN=""
CUSTOMS_TOKEN=""
SHIPPING_TOKEN=""
ECX_TOKEN=""
EXPORTER_TOKEN=""
CUSTOMS_INSPECTOR_TOKEN=""
CUSTOMS_INSPECTOR_USERNAME="customs_e2e_inspector"

AUTH_COOKIE_DIR=$(mktemp -d)
SETTLE_PAYMENT_FILE="$AUTH_COOKIE_DIR/settle_payment.json"
trap 'rm -rf "$AUTH_COOKIE_DIR"' EXIT

# Utility functions
print_header() {
    echo ""
    echo -e "${CYAN}╔════════════════════════════════════════════════════════════════╗${NC}"
    echo -e "${CYAN}║ $(printf '%-62s' "$1") ║${NC}"
    echo -e "${CYAN}╚════════════════════════════════════════════════════════════════╝${NC}"
    echo ""
}

print_step() {
    echo -e "${BLUE}▶ $1${NC}"
}

print_success() {
    echo -e "${GREEN}✓ $1${NC}"
}

print_error() {
    echo -e "${RED}✗ ERROR: $1${NC}"
    exit 1
}

print_data() {
    echo -e "${MAGENTA}  → $1${NC}"
}

sync_local_fabric_identities() {
    local identity_mode="${FABRIC_DEV_LOCAL_MSP_IDENTITIES:-}"
    if [ -z "$identity_mode" ] && command -v node >/dev/null 2>&1; then
        identity_mode=$(cd "$REPO_ROOT/api" && node -r dotenv/config -p \
          'process.env.FABRIC_DEV_LOCAL_MSP_IDENTITIES || ""' 2>/dev/null) || identity_mode=""
    fi
    if [ "$identity_mode" != "true" ]; then
        return 0
    fi
    if ! command -v npx >/dev/null 2>&1; then
        print_error "Cannot sync local Fabric identities because npx is not available"
    fi
    print_step "Syncing local Fabric identities for newly created users..."
    (
      cd "$REPO_ROOT/api" && \
      npx ts-node -r dotenv/config src/scripts/provisionLocalPortalIdentities.ts dotenv_config_path=.env >/dev/null
    ) || {
      print_error "Local Fabric identity sync failed"
    }
    print_success "Local Fabric identities synchronized"
}

json_api_ok() {
    echo "$1" | jq -e '.success == true' > /dev/null 2>&1
}

access_token_from_login() {
    local response="$1"
    local cookie_file="$2"
    local token

    token=$(echo "$response" | jq -r '.token // .data.token // empty')
    if [ -z "$token" ] && [ -f "$cookie_file" ]; then
        token=$(awk -F '\t' '$6 == "cecbs_access_token" { print $7; exit }' "$cookie_file")
    fi
    printf '%s' "$token"
}

require_api_success() {
    local label="$1"
    local body="$2"
    if json_api_ok "$body"; then
        print_success "$label"
        return 0
    fi
    echo "$body" | jq '.' 2>/dev/null || echo "$body"
    print_error "$label"
}

ensure_exporter_fee_paid() {
    local service_code="$1"
    local reference_id="$2"
    local verifier_token="${3:-$ADMIN_TOKEN}"
    local fee_invoice fee_invoice_id fee_ref fee_date fee_submit fee_verify

    fee_invoice=$(curl -s -X POST "$API_BASE/service-charges/invoices" \
      -H "Authorization: Bearer $EXPORTER_TOKEN" \
      -H "Content-Type: application/json" \
      -d "{
        \"serviceCode\": \"$service_code\",
        \"referenceId\": \"$reference_id\"
      }")
    fee_invoice_id=$(echo "$fee_invoice" | jq -r '.data.invoiceId // empty')
    if [ -z "$fee_invoice_id" ]; then
        echo "$fee_invoice" | jq '.' 2>/dev/null || echo "$fee_invoice"
        print_error "Failed to create invoice for $service_code ($reference_id)"
    fi

    fee_ref="E2E-${service_code}-${TIMESTAMP}-${RANDOM}"
    fee_date=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
    fee_submit=$(curl -s -X POST "$API_BASE/service-charges/invoices/$fee_invoice_id/payment-reference" \
      -H "Authorization: Bearer $EXPORTER_TOKEN" \
      -H "Content-Type: application/json" \
      -d "{
        \"paymentMethod\": \"BANK_TRANSFER\",
        \"paymentReference\": \"$fee_ref\",
        \"paymentDate\": \"$fee_date\"
      }")
    if ! echo "$fee_submit" | jq -e '.success == true' > /dev/null 2>&1; then
        echo "$fee_submit" | jq '.' 2>/dev/null || echo "$fee_submit"
        print_error "Failed to submit payment reference for $service_code ($reference_id)"
    fi

    fee_verify=$(curl -s -X POST "$API_BASE/service-charges/invoices/$fee_invoice_id/verify" \
      -H "Authorization: Bearer $verifier_token" \
      -H "Content-Type: application/json" \
      -d "{
        \"decision\": \"PAID\",
        \"notes\": \"E2E verified payment for $service_code/$reference_id\",
        \"referenceMatched\": true,
        \"amountMatched\": true,
        \"dateMatched\": true
      }")
    if ! echo "$fee_verify" | jq -e '.success == true' > /dev/null 2>&1; then
        echo "$fee_verify" | jq '.' 2>/dev/null || echo "$fee_verify"
        print_error "Failed to verify payment for $service_code ($reference_id)"
    fi

    print_success "Service charge paid: $service_code ($reference_id)"
}

swift_mt103_advance() {
    local step="$1"
    local message_id="$2"
    local resp
    if [ "$step" = "send" ]; then
        ensure_exporter_fee_paid "BANK_SWIFT_PROCESSING" "$message_id"
    fi
    resp=$(curl -s -X POST "$API_BASE/swift/messages/$message_id/$step" \
      -H "Authorization: Bearer $BANK_TOKEN" \
      -H "Content-Type: application/json" \
      -d '{}')
    if json_api_ok "$resp"; then
        print_success "MT103 $step completed"
        return 0
    fi
    local err_code
    err_code=$(echo "$resp" | jq -r '.error.code // empty')
    local st
    st=$(curl -s -H "Authorization: Bearer $BANK_TOKEN" "$API_BASE/swift/messages/$message_id" \
      | jq -r '.data.status // .data.Status // empty' | tr '[:lower:]' '[:upper:]')
    case "$step" in
        approve)
            [[ "$st" != "CREATED" && -n "$st" ]] && { print_success "MT103 already approved ($st)"; return 0; }
            ;;
        send)
            [[ "$st" == "SENT" || "$st" == "RECEIVED" || "$st" == "PROCESSED" || "$st" == "SETTLED" ]] && \
              { print_success "MT103 already sent ($st)"; return 0; }
            ;;
        receive)
            [[ "$st" == "RECEIVED" || "$st" == "PROCESSED" || "$st" == "SETTLED" ]] && \
              { print_success "MT103 already received ($st)"; return 0; }
            ;;
        process)
            [[ "$st" == "PROCESSED" || "$st" == "SETTLED" ]] && \
              { print_success "MT103 already processed ($st)"; return 0; }
            ;;
    esac
    echo "$resp" | jq '.' 2>/dev/null || echo "$resp"
    print_error "MT103 $step failed (${err_code:-unknown})"
}

# ============================================================================
# STAGE 0: MULTI-USER AUTHENTICATION
# ============================================================================
print_header "STAGE 0: MULTI-USER AUTHENTICATION"

print_step "Authenticating portal users..."

# Platform Admin (can verify any service charge queue)
ADMIN_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/admin.cookies" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin123"}')
ADMIN_TOKEN=$(access_token_from_login "$ADMIN_RESPONSE" "$AUTH_COOKIE_DIR/admin.cookies")
if [ -n "$ADMIN_TOKEN" ]; then
    print_success "Platform Admin"
else
    print_error "Platform Admin login failed"
fi

# ECTA Approver (required by exporter approval route)
ECTA_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/ecta.cookies" \
  -H "Content-Type: application/json" \
  -d '{"username":"ecta_approver","password":"password123"}')
ECTA_TOKEN=$(access_token_from_login "$ECTA_RESPONSE" "$AUTH_COOKIE_DIR/ecta.cookies")
if [ -z "$ECTA_TOKEN" ]; then
    print_step "ECTA approver missing; provisioning test user..."
    ECTA_APPROVER_CREATE=$(curl -s -X POST "$API_BASE/users" \
      -H "Authorization: Bearer $ADMIN_TOKEN" \
      -H "Content-Type: application/json" \
      -d '{"username":"ecta_approver","password":"password123","email":"ecta.approver@cecbs.et","fullName":"E2E ECTA Approver","role":"ECTA_APPROVER","organization":"ECTA"}')
    ECTA_APPROVER_CREATE_CODE=$(echo "$ECTA_APPROVER_CREATE" | jq -r '.error.code // empty')
    if ! echo "$ECTA_APPROVER_CREATE" | jq -e '.success == true' > /dev/null 2>&1 && [ "$ECTA_APPROVER_CREATE_CODE" != "USER_EXISTS" ]; then
      echo "$ECTA_APPROVER_CREATE" | jq '.'
      print_error "Could not provision ECTA approver test user"
    fi

    ECTA_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
      -c "$AUTH_COOKIE_DIR/ecta.cookies" \
      -H "Content-Type: application/json" \
      -d '{"username":"ecta_approver","password":"password123"}')
    ECTA_TOKEN=$(access_token_from_login "$ECTA_RESPONSE" "$AUTH_COOKIE_DIR/ecta.cookies")
fi
if [ -n "$ECTA_TOKEN" ]; then
    print_success "ECTA Approver"
else
    echo "$ECTA_RESPONSE" | jq '.'
    print_error "ECTA approver login failed"
fi

# Bank Admin
BANK_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/bank.cookies" \
  -H "Content-Type: application/json" \
  -d '{"username":"bank_admin","password":"password123"}')
BANK_TOKEN=$(access_token_from_login "$BANK_RESPONSE" "$AUTH_COOKIE_DIR/bank.cookies")
if [ -n "$BANK_TOKEN" ]; then
    print_success "Bank Admin"
else
    print_error "Bank Admin login failed"
    exit 1
fi

# Bank Checker (required for checker-only LC approval route)
BANK_CHECKER_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/bank-checker.cookies" \
  -H "Content-Type: application/json" \
  -d '{"username":"bank_checker","password":"password123"}')
BANK_CHECKER_TOKEN=$(access_token_from_login "$BANK_CHECKER_RESPONSE" "$AUTH_COOKIE_DIR/bank-checker.cookies")
if [ -n "$BANK_CHECKER_TOKEN" ]; then
    print_success "Bank Checker"
else
    print_step "Bank Checker missing; provisioning test user..."
    BANK_CHECKER_CREATE=$(curl -s -X POST "$API_BASE/users" \
      -H "Authorization: Bearer $ADMIN_TOKEN" \
      -H "Content-Type: application/json" \
      -d '{"username":"bank_checker","password":"password123","email":"bank.checker@cecbs.et","fullName":"E2E Bank Checker","role":"BANK_CHECKER","organization":"BANKS"}')
    BANK_CHECKER_CREATE_CODE=$(echo "$BANK_CHECKER_CREATE" | jq -r '.error.code // empty')
    if ! echo "$BANK_CHECKER_CREATE" | jq -e '.success == true' > /dev/null 2>&1 && [ "$BANK_CHECKER_CREATE_CODE" != "USER_EXISTS" ]; then
      echo "$BANK_CHECKER_CREATE" | jq '.'
      print_error "Could not provision bank checker test user"
    fi

    BANK_CHECKER_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
      -c "$AUTH_COOKIE_DIR/bank-checker.cookies" \
      -H "Content-Type: application/json" \
      -d '{"username":"bank_checker","password":"password123"}')
    BANK_CHECKER_TOKEN=$(access_token_from_login "$BANK_CHECKER_RESPONSE" "$AUTH_COOKIE_DIR/bank-checker.cookies")
    if [ -n "$BANK_CHECKER_TOKEN" ]; then
      print_success "Bank Checker"
    else
      echo "$BANK_CHECKER_RESPONSE" | jq '.'
      print_error "Bank Checker login failed after provisioning"
    fi
fi

# Bank Approver (required for LC issuance and payment release)
BANK_APPROVER_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/bank-approver.cookies" \
  -H "Content-Type: application/json" \
  -d '{"username":"bank_approver","password":"password123"}')
BANK_APPROVER_TOKEN=$(access_token_from_login "$BANK_APPROVER_RESPONSE" "$AUTH_COOKIE_DIR/bank-approver.cookies")
if [ -z "$BANK_APPROVER_TOKEN" ]; then
    print_step "Bank Approver missing; provisioning test user..."
    BANK_APPROVER_CREATE=$(curl -s -X POST "$API_BASE/users" \
      -H "Authorization: Bearer $ADMIN_TOKEN" \
      -H "Content-Type: application/json" \
      -d '{"username":"bank_approver","password":"password123","email":"bank.approver@cecbs.et","fullName":"E2E Bank Approver","role":"BANK_APPROVER","organization":"BANKS"}')
    BANK_APPROVER_CREATE_CODE=$(echo "$BANK_APPROVER_CREATE" | jq -r '.error.code // empty')
    if ! echo "$BANK_APPROVER_CREATE" | jq -e '.success == true' > /dev/null 2>&1 && [ "$BANK_APPROVER_CREATE_CODE" != "USER_EXISTS" ]; then
      echo "$BANK_APPROVER_CREATE" | jq '.'
      print_error "Could not provision bank approver test user"
    fi

    BANK_APPROVER_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
      -c "$AUTH_COOKIE_DIR/bank-approver.cookies" \
      -H "Content-Type: application/json" \
      -d '{"username":"bank_approver","password":"password123"}')
    BANK_APPROVER_TOKEN=$(access_token_from_login "$BANK_APPROVER_RESPONSE" "$AUTH_COOKIE_DIR/bank-approver.cookies")
fi
if [ -n "$BANK_APPROVER_TOKEN" ]; then
    BANK_APPROVER_ROLE=$(echo "$BANK_APPROVER_RESPONSE" | jq -r '.user.role // .data.user.role // empty')
    if [ "$BANK_APPROVER_ROLE" != "BANK_APPROVER" ]; then
        print_error "Bank approver login returned role ${BANK_APPROVER_ROLE:-unknown}, expected BANK_APPROVER"
    fi
    print_success "Bank Approver"
else
    echo "$BANK_APPROVER_RESPONSE" | jq '.'
    print_error "Bank Approver login failed"
fi

# NBE Admin
NBE_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/nbe.cookies" \
  -H "Content-Type: application/json" \
  -d '{"username":"nbe_admin","password":"password123"}')
NBE_TOKEN=$(access_token_from_login "$NBE_RESPONSE" "$AUTH_COOKIE_DIR/nbe.cookies")
if [ -n "$NBE_TOKEN" ]; then
    print_success "NBE Admin"
else
    print_error "NBE Admin login failed"
    exit 1
fi

# Customs Admin
CUSTOMS_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/customs.cookies" \
  -H "Content-Type: application/json" \
  -d '{"username":"customs_admin","password":"password123"}')
CUSTOMS_TOKEN=$(access_token_from_login "$CUSTOMS_RESPONSE" "$AUTH_COOKIE_DIR/customs.cookies")
if [ -n "$CUSTOMS_TOKEN" ]; then
    print_success "Customs Admin"
else
    print_error "Customs Admin login failed"
    exit 1
fi

# Keep inspection and customs-approval actions on their assigned roles.
CUSTOMS_INSPECTOR_CREATE=$(curl -s -X POST "$API_BASE/users" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"username":"customs_e2e_inspector","password":"password123","email":"customs.e2e.inspector@cecbs.et","fullName":"E2E Customs Inspector","role":"CUSTOMS_INSPECTOR","organization":"CUSTOMS"}')
CUSTOMS_INSPECTOR_CREATE_CODE=$(echo "$CUSTOMS_INSPECTOR_CREATE" | jq -r '.error.code // empty')
if ! echo "$CUSTOMS_INSPECTOR_CREATE" | jq -e '.success == true' > /dev/null 2>&1 && [ "$CUSTOMS_INSPECTOR_CREATE_CODE" != "USER_EXISTS" ]; then
    echo "$CUSTOMS_INSPECTOR_CREATE" | jq '.'
    print_error "Could not provision customs inspector test user"
fi

CUSTOMS_INSPECTOR_LOGIN=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/customs-inspector.cookies" \
  -H "Content-Type: application/json" \
  -d '{"username":"customs_e2e_inspector","password":"password123"}')
CUSTOMS_INSPECTOR_TOKEN=$(access_token_from_login "$CUSTOMS_INSPECTOR_LOGIN" "$AUTH_COOKIE_DIR/customs-inspector.cookies")
CUSTOMS_INSPECTOR_ROLE=$(echo "$CUSTOMS_INSPECTOR_LOGIN" | jq -r '.user.role // .data.user.role // empty')
if [ -z "$CUSTOMS_INSPECTOR_TOKEN" ] || [ "$CUSTOMS_INSPECTOR_ROLE" != "CUSTOMS_INSPECTOR" ]; then
    echo "$CUSTOMS_INSPECTOR_LOGIN" | jq '.'
    print_error "Customs inspector login failed or returned the wrong role"
fi
print_success "Customs Inspector"

# Shipping Admin
SHIPPING_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/shipping.cookies" \
  -H "Content-Type: application/json" \
  -d '{"username":"shipping_admin","password":"password123"}')
SHIPPING_TOKEN=$(access_token_from_login "$SHIPPING_RESPONSE" "$AUTH_COOKIE_DIR/shipping.cookies")
if [ -n "$SHIPPING_TOKEN" ]; then
    print_success "Shipping Admin"
else
    print_error "Shipping Admin login failed"
    exit 1
fi

# ECX Admin
ECX_RESPONSE=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/ecx.cookies" \
  -H "Content-Type: application/json" \
  -d '{"username":"ecx_admin","password":"password123"}')
ECX_TOKEN=$(access_token_from_login "$ECX_RESPONSE" "$AUTH_COOKIE_DIR/ecx.cookies")
if [ -n "$ECX_TOKEN" ]; then
    print_success "ECX Admin"
else
    print_error "ECX Admin login failed"
    exit 1
fi

# ============================================================================
# STAGE 1: INDIVIDUAL EXPORTER — PUBLIC APPLY, APPLICANT DOCS, ECTA APPROVE
# ============================================================================
print_header "STAGE 1: INDIVIDUAL EXPORTER (PUBLIC SELF-SERVICE)"

APPLICANT_EMAIL="info@yirgacheffe-${TIMESTAMP}.com"
REG_FEE_INVOICE_ID=""

print_step "0b. Creating exporter registration service-charge invoice..."
REG_FEE_INVOICE=$(curl -s -X POST "$API_BASE/service-charges/invoices" \
  -H "Content-Type: application/json" \
  -d "{
    \"serviceCode\": \"EXPORTER_APPLICATION\",
    \"referenceId\": \"$APPLICANT_EMAIL\",
    \"payerEmail\": \"$APPLICANT_EMAIL\"
  }")
REG_FEE_INVOICE_ID=$(echo "$REG_FEE_INVOICE" | jq -r '.data.invoiceId // empty')
if [ -z "$REG_FEE_INVOICE_ID" ]; then
    print_error "Failed to create onboarding service-charge invoice"
fi
print_success "Registration fee invoice created: $REG_FEE_INVOICE_ID"

print_step "0c. Submitting onboarding service-charge payment reference..."
REG_FEE_REF="E2E-REG-${TIMESTAMP}"
REG_FEE_DATE=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
REG_FEE_SUBMIT=$(curl -s -X POST "$API_BASE/service-charges/invoices/$REG_FEE_INVOICE_ID/payment-reference" \
  -H "Content-Type: application/json" \
  -d "{
    \"payerEmail\": \"$APPLICANT_EMAIL\",
    \"paymentMethod\": \"BANK_TRANSFER\",
    \"paymentReference\": \"$REG_FEE_REF\",
    \"paymentDate\": \"$REG_FEE_DATE\"
  }")
if ! echo "$REG_FEE_SUBMIT" | jq -e '.success == true' > /dev/null 2>&1; then
    print_error "Failed to submit onboarding service-charge payment reference"
fi
print_success "Registration fee payment reference submitted"

print_step "0d. Verifying onboarding service-charge payment (ECTA)..."
REG_FEE_VERIFY=$(curl -s -X POST "$API_BASE/service-charges/invoices/$REG_FEE_INVOICE_ID/verify" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"decision\": \"PAID\",
    \"notes\": \"E2E onboarding registration fee verified\",
    \"referenceMatched\": true,
    \"amountMatched\": true,
    \"dateMatched\": true
  }")
if ! echo "$REG_FEE_VERIFY" | jq -e '.success == true' > /dev/null 2>&1; then
    print_error "Failed to verify onboarding service-charge payment"
fi
print_success "Registration fee verified"

print_step "0e. Individual apply rejects capital below 10M ETB (server rule)..."
CAPITAL_REJECT=$(curl -s -w "\n%{http_code}" -X POST "$API_BASE/exporters/exporter-applications" \
  -H "Content-Type: application/json" \
  -d "{
    \"companyName\": \"Low Capital Individual Test\",
    \"businessLicenseNumber\": \"BL-LOW-${TIMESTAMP}\",
    \"tinNumber\": \"$(printf '%010d' $(((TIMESTAMP + 99) % 10000000000)))\",
    \"email\": \"$APPLICANT_EMAIL\",
    \"phone\": \"+251911234568\",
    \"contactPerson\": \"Test Applicant\",
    \"address\": \"Addis Ababa\",
    \"city\": \"Addis Ababa\",
    \"region\": \"Oromia\",
    \"exporterType\": \"individual\",
    \"capitalRequirement\": 5000000,
    \"professionalTaster\": \"N/A\",
    \"tasterCertificate\": \"TEST-TASTER-${TIMESTAMP}\",
    \"laboratoryFacility\": \"contracted\",
    \"bankName\": \"Commercial Bank of Ethiopia\",
    \"bankAccountNumber\": \"$BANK_ACCOUNT_NUMBER\",
    \"bankBranchName\": \"Bole Branch\",
    \"serviceChargeInvoiceId\": \"$REG_FEE_INVOICE_ID\"
  }")
CAPITAL_HTTP=$(echo "$CAPITAL_REJECT" | tail -n1)
CAPITAL_BODY=$(echo "$CAPITAL_REJECT" | sed '$d')
if [ "$CAPITAL_HTTP" = "400" ] && echo "$CAPITAL_BODY" | jq -e '.error.code == "CAPITAL_BELOW_MINIMUM"' > /dev/null 2>&1; then
    print_success "Individual minimum capital enforced (10M ETB)"
else
    print_error "Individual minimum-capital check failed"
    echo "$CAPITAL_BODY" | jq '.' 2>/dev/null || echo "$CAPITAL_BODY"
    exit 1
fi

print_step "1. Public POST exporter application (individual, no auth)..."
APP_RESPONSE=$(curl -s -X POST "$API_BASE/exporters/exporter-applications" \
  -H "Content-Type: application/json" \
  -d "{
    \"companyName\": \"$COMPANY_NAME\",
    \"businessLicenseNumber\": \"BL-${TIMESTAMP}\",
    \"tinNumber\": \"$TIN_NUMBER\",
    \"email\": \"$APPLICANT_EMAIL\",
    \"phone\": \"+251911234567\",
    \"contactPerson\": \"Abebe Kebede\",
    \"address\": \"Addis Ababa, Bole\",
    \"city\": \"Addis Ababa\",
    \"region\": \"Oromia\",
    \"exporterType\": \"individual\",
    \"capitalRequirement\": 15000000,
    \"professionalTaster\": \"Abebe Kebede\",
    \"tasterCertificate\": \"TEST-TASTER-${TIMESTAMP}\",
    \"laboratoryFacility\": \"contracted\",
    \"bankName\": \"Commercial Bank of Ethiopia\",
    \"bankAccountNumber\": \"$BANK_ACCOUNT_NUMBER\",
    \"bankBranch\": \"Bole Branch\",
    \"bankBranchName\": \"Bole Branch\",
    \"serviceChargeInvoiceId\": \"$REG_FEE_INVOICE_ID\"
  }")
APP_ID=$(echo "$APP_RESPONSE" | jq -r '.data.applicationId // .data.id // .applicationId // .id // empty')
APPLICANT_USERNAME=$(echo "$APP_RESPONSE" | jq -r '.data.credentials.username // empty')
APPLICANT_TEMP_PASSWORD=$(echo "$APP_RESPONSE" | jq -r '.data.credentials.tempPassword // empty')
if [ -n "$APP_ID" ] && [ -n "$APPLICANT_USERNAME" ] && [ -n "$APPLICANT_TEMP_PASSWORD" ]; then
    print_success "Individual application created: $APP_ID (applicant login issued)"
else
    print_error "Public individual application failed (missing id or one-time credentials)"
    echo "$APP_RESPONSE" | jq '.'
    exit 1
fi

print_step "1b. Public status check by email (no auth)..."
APPLICANT_EMAIL_ENC=$(jq -nr --arg v "$APPLICANT_EMAIL" '$v|@uri')
CHECK_RESPONSE=$(curl -s "$API_BASE/exporters/exporter-applications/check/$APPLICANT_EMAIL_ENC")
CHECK_STATUS=$(echo "$CHECK_RESPONSE" | jq -r '.data.status // empty')
APPLICANT_DB_ID=$(echo "$CHECK_RESPONSE" | jq -r '.data.id // empty')
if [ "$CHECK_STATUS" = "pending" ] && [ -n "$APPLICANT_DB_ID" ]; then
    print_success "Status check: pending (numeric application id $APPLICANT_DB_ID)"
else
    print_error "Public check-by-email failed"
    echo "$CHECK_RESPONSE" | jq '.'
    exit 1
fi

print_step "1c. Applicant login (temporary credentials)..."
APPLICANT_LOGIN=$(curl -s -X POST "$API_BASE/auth/applicant/login" \
  -c "$AUTH_COOKIE_DIR/applicant.cookies" \
  -H "Content-Type: application/json" \
  -d "{\"username\":\"$APPLICANT_USERNAME\",\"password\":\"$APPLICANT_TEMP_PASSWORD\"}")
APPLICANT_TOKEN=$(access_token_from_login "$APPLICANT_LOGIN" "$AUTH_COOKIE_DIR/applicant.cookies")
if [ -n "$APPLICANT_TOKEN" ]; then
    print_success "Applicant authenticated for document upload"
else
    print_error "Applicant login failed"
    echo "$APPLICANT_LOGIN" | jq '.'
    exit 1
fi

print_step "2. Uploading business license document (applicant, linked to application)..."
# Create a proper PNG file (1x1 pixel image with text metadata)
# Using base64 encoded PNG data
echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/business_license.png

DOC_RESPONSE=$(curl -s -X POST "$API_BASE/documents/upload" \
  -H "Authorization: Bearer $APPLICANT_TOKEN" \
  -F "file=@/tmp/business_license.png" \
  -F "documentType=BUSINESS_LICENSE" \
  -F "entityType=EXPORTER_APPLICATION" \
  -F "entityId=$APPLICANT_DB_ID")
DOC_ID_1=$(echo "$DOC_RESPONSE" | jq -r '.data.documentId // .data.documentID // empty')
if [ -z "$DOC_ID_1" ]; then
    echo "$DOC_RESPONSE" | jq '.' 2>/dev/null || echo "$DOC_RESPONSE"
    print_error "Business license upload failed"
fi
print_success "Business license uploaded: $DOC_ID_1"

print_step "2a. Retrieving uploaded document..."
DOC_CHECK=$(curl -s -X GET "$API_BASE/documents/$DOC_ID_1" \
  -H "Authorization: Bearer $ECTA_TOKEN")
if echo "$DOC_CHECK" | jq -e '.data.documentId // .data.documentID // .data' > /dev/null 2>&1; then
    print_success "Document retrieved by ID"
else
    echo "$DOC_CHECK" | jq '.' 2>/dev/null || echo "$DOC_CHECK"
    print_error "Document retrieval failed"
fi

print_step "3. Approving exporter application..."
FUTURE_DATE=$(date -d "+2 years" +%Y-%m-%d 2>/dev/null || date -v +2y +%Y-%m-%d 2>/dev/null || echo "2028-12-31")
APPROVAL_RESPONSE=$(curl -s -X POST "$API_BASE/exporters/exporter-applications/$APP_ID/approve" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"exporterId\": \"$EXPORTER_ID\",
    \"ectaLicenseNumber\": \"$LICENSE_NUM\",
    \"licenseExpiryDate\": \"$FUTURE_DATE\",
    \"bankName\": \"Commercial Bank of Ethiopia\",
    \"bankAccountNumber\": \"$BANK_ACCOUNT_NUMBER\",
    \"bankBranch\": \"Bole Branch\"
  }")

# Strict workflow mode enforces registration-fee verification before ECTA approval.
# If approval is blocked by that gate, submit a payment reference for the provided
# invoice and verify it as ECTA staff, then retry approval once.
if echo "$APPROVAL_RESPONSE" | jq -e '.error.code == "REGISTRATION_FEE_NOT_VERIFIED"' > /dev/null 2>&1; then
    INVOICE_ID=$(echo "$APPROVAL_RESPONSE" | jq -r '.data.invoice.invoiceId // empty')
    PAYER_EMAIL=$(echo "$APPROVAL_RESPONSE" | jq -r '.data.invoice.payerEmail // empty')
    if [ -z "$INVOICE_ID" ] || [ -z "$PAYER_EMAIL" ]; then
        print_error "Registration fee gate returned without invoice details"
    fi
    print_step "3a. Submitting registration service-charge payment reference..."
    PAYMENT_REF="E2E-REG-FEE-${TIMESTAMP}"
    PAYMENT_DATE=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
    FEE_SUBMIT=$(curl -s -X POST "$API_BASE/service-charges/invoices/$INVOICE_ID/payment-reference" \
      -H "Content-Type: application/json" \
      -d "{
        \"payerEmail\": \"$PAYER_EMAIL\",
        \"paymentMethod\": \"BANK_TRANSFER\",
        \"paymentReference\": \"$PAYMENT_REF\",
        \"paymentDate\": \"$PAYMENT_DATE\"
      }")
    if ! echo "$FEE_SUBMIT" | jq -e '.success == true' > /dev/null 2>&1; then
        print_error "Registration fee submission failed"
    fi
    print_success "Registration fee reference submitted"

    print_step "3b. Verifying registration service-charge payment (ECTA)..."
    FEE_VERIFY=$(curl -s -X POST "$API_BASE/service-charges/invoices/$INVOICE_ID/verify" \
      -H "Authorization: Bearer $ECTA_TOKEN" \
      -H "Content-Type: application/json" \
      -d "{
        \"decision\": \"PAID\",
        \"notes\": \"E2E onboarding payment matched statement\",
        \"referenceMatched\": true,
        \"amountMatched\": true,
        \"dateMatched\": true
      }")
    if ! echo "$FEE_VERIFY" | jq -e '.success == true' > /dev/null 2>&1; then
        print_error "Registration fee verification failed"
    fi
    print_success "Registration fee verified"

    print_step "3c. Retrying exporter approval after verified fee..."
    APPROVAL_RESPONSE=$(curl -s -X POST "$API_BASE/exporters/exporter-applications/$APP_ID/approve" \
      -H "Authorization: Bearer $ECTA_TOKEN" \
      -H "Content-Type: application/json" \
      -d "{
        \"exporterId\": \"$EXPORTER_ID\",
        \"ectaLicenseNumber\": \"$LICENSE_NUM\",
        \"licenseExpiryDate\": \"$FUTURE_DATE\",
        \"bankName\": \"Commercial Bank of Ethiopia\",
        \"bankAccountNumber\": \"$BANK_ACCOUNT_NUMBER\",
        \"bankBranch\": \"Bole Branch\"
      }")
fi
EXPORTER_ID=$(echo "$APPROVAL_RESPONSE" | jq -r '.data.exporterId // .data.exporterID // .data.id // .exporterId // .exporterID // empty')
if [ -n "$EXPORTER_ID" ]; then
    print_success "Exporter approved: $EXPORTER_ID"
else
    echo "$APPROVAL_RESPONSE" | jq '.'
    print_error "Exporter approval failed"
    exit 1
fi
sync_local_fabric_identities

CRED_RESET=$(curl -s -X POST "$API_BASE/exporters/exporter-applications/$APP_ID/reset-credentials" \
  -H "Authorization: Bearer $ECTA_TOKEN")
EXPORTER_PASSWORD=$(echo "$CRED_RESET" | jq -r '.data.credentials.tempPassword // .data.tempPassword // empty')
EXPORTER_USERNAME=$(echo "$CRED_RESET" | jq -r --arg id "$EXPORTER_ID" '.data.credentials.exporterUsername // .data.credentials.username // $id')
if [ -z "$EXPORTER_PASSWORD" ] || [ "$EXPORTER_PASSWORD" = "null" ]; then
    print_error "Could not obtain exporter portal credentials after approval"
    echo "$CRED_RESET" | jq '.'
    exit 1
fi
EXPORTER_LOGIN=$(curl -s -X POST "$API_BASE/auth/login" \
  -c "$AUTH_COOKIE_DIR/exporter.cookies" \
  -H "Content-Type: application/json" \
  -d "{\"username\":\"$EXPORTER_USERNAME\",\"password\":\"$EXPORTER_PASSWORD\"}")
EXPORTER_TOKEN=$(access_token_from_login "$EXPORTER_LOGIN" "$AUTH_COOKIE_DIR/exporter.cookies")
if [ -z "$EXPORTER_TOKEN" ]; then
    print_error "Exporter login failed after approval"
    echo "$EXPORTER_LOGIN" | jq '.'
    exit 1
fi
print_success "Exporter portal login ready ($EXPORTER_ID)"

# ============================================================================
# STAGE 2: REJECTION & RESUBMISSION WORKFLOW
# ============================================================================
print_header "STAGE 2: REJECTION & RESUBMISSION WORKFLOW"

print_step "1. Creating second individual application via public apply (will be rejected)..."
APP2_EMAIL="reject@test-${TIMESTAMP}.com"
APP2_FEE_INVOICE=$(curl -s -X POST "$API_BASE/service-charges/invoices" \
  -H "Content-Type: application/json" \
  -d "{
    \"serviceCode\": \"EXPORTER_APPLICATION\",
    \"referenceId\": \"$APP2_EMAIL\",
    \"payerEmail\": \"$APP2_EMAIL\"
  }")
APP2_FEE_INVOICE_ID=$(echo "$APP2_FEE_INVOICE" | jq -r '.data.invoiceId // empty')
if [ -z "$APP2_FEE_INVOICE_ID" ]; then
    print_error "Failed to create second onboarding fee invoice"
fi
APP2_FEE_REF="E2E-REG2-${TIMESTAMP}"
APP2_FEE_DATE=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
APP2_FEE_SUBMIT=$(curl -s -X POST "$API_BASE/service-charges/invoices/$APP2_FEE_INVOICE_ID/payment-reference" \
  -H "Content-Type: application/json" \
  -d "{
    \"payerEmail\": \"$APP2_EMAIL\",
    \"paymentMethod\": \"BANK_TRANSFER\",
    \"paymentReference\": \"$APP2_FEE_REF\",
    \"paymentDate\": \"$APP2_FEE_DATE\"
  }")
if ! echo "$APP2_FEE_SUBMIT" | jq -e '.success == true' > /dev/null 2>&1; then
    print_error "Failed to submit second onboarding fee reference"
fi
APP2_FEE_VERIFY=$(curl -s -X POST "$API_BASE/service-charges/invoices/$APP2_FEE_INVOICE_ID/verify" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"decision\": \"PAID\",
    \"notes\": \"E2E second onboarding registration fee verified\",
    \"referenceMatched\": true,
    \"amountMatched\": true,
    \"dateMatched\": true
  }")
if ! echo "$APP2_FEE_VERIFY" | jq -e '.success == true' > /dev/null 2>&1; then
    print_error "Failed to verify second onboarding fee"
fi

APP2_RESPONSE=$(curl -s -X POST "$API_BASE/exporters/exporter-applications" \
  -H "Content-Type: application/json" \
  -d "{
    \"companyName\": \"Test Rejection Individual Export\",
    \"businessLicenseNumber\": \"BL-REJ-${TIMESTAMP}\",
    \"tinNumber\": \"$(printf '%010d' $(((TIMESTAMP + 1) % 10000000000)))\",
    \"email\": \"$APP2_EMAIL\",
    \"phone\": \"+251911111111\",
    \"contactPerson\": \"Test Reject Manager\",
    \"address\": \"Addis Ababa\",
    \"city\": \"Addis Ababa\",
    \"region\": \"Oromia\",
    \"exporterType\": \"individual\",
    \"capitalRequirement\": 12000000,
    \"professionalTaster\": \"Test Reject Manager\",
    \"tasterCertificate\": \"TEST-TASTER-REJECT-${TIMESTAMP}\",
    \"laboratoryFacility\": \"contracted\",
    \"bankName\": \"Commercial Bank of Ethiopia\",
    \"bankAccountNumber\": \"$(printf '1000%09d' $(((TIMESTAMP + 7) % 1000000000)))\",
    \"bankBranch\": \"Megenagna Branch\",
    \"serviceChargeInvoiceId\": \"$APP2_FEE_INVOICE_ID\"
  }")
APP2_ID=$(echo $APP2_RESPONSE | jq -r '.data.applicationId // .data.id // .applicationId // .id // empty')
APP2_USERNAME=$(echo "$APP2_RESPONSE" | jq -r '.data.credentials.username // empty')
APP2_TEMP_PASSWORD=$(echo "$APP2_RESPONSE" | jq -r '.data.credentials.tempPassword // empty')
APP2_DB_ID=""
if [ -z "$APP2_ID" ]; then
    echo "$APP2_RESPONSE" | jq '.' 2>/dev/null || echo "$APP2_RESPONSE"
    print_error "Second exporter application creation failed"
fi
print_success "Second application created: $APP2_ID"

if [ -n "$APP2_ID" ]; then
    print_step "2. Rejecting exporter application (ECTA)..."
    REJECT_RESPONSE=$(curl -s -X POST "$API_BASE/exporters/exporter-applications/$APP2_ID/reject" \
      -H "Authorization: Bearer $ECTA_TOKEN" \
      -H "Content-Type: application/json" \
      -d '{"reason":"Incomplete documentation for testing"}')
    if echo "$REJECT_RESPONSE" | jq -e '.success' > /dev/null 2>&1; then
        print_success "Application rejected successfully"
    elif echo "$REJECT_RESPONSE" | jq -e '.data' > /dev/null 2>&1; then
        print_success "Application rejected (response in .data field)"
    else
        print_error "Application rejection failed"
        echo "$REJECT_RESPONSE" | jq '.' 2>/dev/null || echo "$REJECT_RESPONSE"
        exit 1
    fi

    APP2_ENC_EMAIL=$(jq -nr --arg v "$APP2_EMAIL" '$v|@uri')
    APP2_CHECK=$(curl -s "$API_BASE/exporters/exporter-applications/check/$APP2_ENC_EMAIL")
    APP2_DB_ID=$(echo "$APP2_CHECK" | jq -r '.data.id // empty')
    if [ "$(echo "$APP2_CHECK" | jq -r '.data.status // empty')" != "rejected" ]; then
        print_error "Expected rejected status on public check after rejection"
        echo "$APP2_CHECK" | jq '.'
        exit 1
    fi
    print_success "Public check shows rejected status"

    print_step "3. Applicant login + status after rejection..."
    APP2_LOGIN=$(curl -s -X POST "$API_BASE/auth/applicant/login" \
      -c "$AUTH_COOKIE_DIR/applicant-reject.cookies" \
      -H "Content-Type: application/json" \
      -d "{\"username\":\"$APP2_USERNAME\",\"password\":\"$APP2_TEMP_PASSWORD\"}")
    APP2_TOKEN=$(access_token_from_login "$APP2_LOGIN" "$AUTH_COOKIE_DIR/applicant-reject.cookies")
    if [ -z "$APP2_TOKEN" ]; then
        print_error "Applicant login failed after rejection"
        echo "$APP2_LOGIN" | jq '.'
        exit 1
    fi
    APP2_STATUS=$(curl -s -X GET "$API_BASE/auth/applicant/status" \
      -H "Authorization: Bearer $APP2_TOKEN")
    if [ "$(echo "$APP2_STATUS" | jq -r '.data.status // .data.application.status // empty')" != "rejected" ]; then
        echo "$APP2_STATUS" | jq '.' 2>/dev/null || echo "$APP2_STATUS"
        print_error "Applicant status should be rejected"
    fi
    print_success "Applicant status: rejected"

    print_step "4. Resubmitting application (applicant updates + pending)..."
    RESUBMIT_RESPONSE=$(curl -s -X POST "$API_BASE/exporters/exporter-applications/$APP2_ID/resubmit" \
      -H "Authorization: Bearer $APP2_TOKEN" \
      -H "Content-Type: application/json" \
      -d "{
        \"email\": \"$APP2_EMAIL\",
        \"comments\": \"Resubmitted with complete business license scan per ECTA feedback\",
        \"capitalRequirement\": 12500000
      }")
    if ! echo "$RESUBMIT_RESPONSE" | jq -e '.success' > /dev/null 2>&1; then
        print_error "Application resubmit failed"
        echo "$RESUBMIT_RESPONSE" | jq '.'
        exit 1
    fi
    if [ "$(echo "$RESUBMIT_RESPONSE" | jq -r '.data.status // empty')" != "pending" ]; then
        print_error "Resubmit did not return pending status"
        echo "$RESUBMIT_RESPONSE" | jq '.'
        exit 1
    fi
    print_success "Application resubmitted (status pending)"

    APP2_CHECK2=$(curl -s "$API_BASE/exporters/exporter-applications/check/$APP2_ENC_EMAIL")
    if [ "$(echo "$APP2_CHECK2" | jq -r '.data.status // empty')" != "pending" ]; then
        print_error "Public check did not show pending after resubmit"
        exit 1
    fi
    print_success "Public check confirms pending after resubmit"

    print_step "5. Uploading corrected document (applicant)..."
    echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/business_license_resubmit.png
    APP2_DOC=$(curl -s -X POST "$API_BASE/documents/upload" \
      -H "Authorization: Bearer $APP2_TOKEN" \
      -F "file=@/tmp/business_license_resubmit.png" \
      -F "documentType=BUSINESS_LICENSE" \
      -F "entityType=EXPORTER_APPLICATION" \
      -F "entityId=${APP2_DB_ID}")
    if [ -z "$(echo "$APP2_DOC" | jq -r '.data.documentId // .data.documentID // empty')" ]; then
        print_error "Resubmit document upload failed"
        echo "$APP2_DOC" | jq '.'
        exit 1
    fi
    print_success "Resubmission document uploaded"

    print_step "6. ECTA approving resubmitted application..."
    EXPORTER_ID_2="EXP-E2E-2-${TIMESTAMP}"
    LICENSE_NUM_2="ECTA_LIC_2_${TIMESTAMP}"
    FUTURE_DATE=$(date -d "+2 years" +%Y-%m-%d 2>/dev/null || date -v +2y +%Y-%m-%d 2>/dev/null || echo "2028-12-31")
    APP2_APPROVE=$(curl -s -X POST "$API_BASE/exporters/exporter-applications/$APP2_ID/approve" \
      -H "Authorization: Bearer $ECTA_TOKEN" \
      -H "Content-Type: application/json" \
      -d "{
        \"exporterId\": \"$EXPORTER_ID_2\",
        \"ectaLicenseNumber\": \"$LICENSE_NUM_2\",
        \"licenseExpiryDate\": \"$FUTURE_DATE\",
        \"bankName\": \"Commercial Bank of Ethiopia\",
        \"bankAccountNumber\": \"$(printf '1000%09d' $(((TIMESTAMP + 7) % 1000000000)))\",
        \"bankBranch\": \"Megenagna Branch\"
      }")
    if [ -n "$(echo "$APP2_APPROVE" | jq -r '.data.exporterId // empty')" ]; then
        print_success "Resubmitted application approved: $EXPORTER_ID_2"
        sync_local_fabric_identities
    else
        print_error "ECTA approve after resubmit failed"
        echo "$APP2_APPROVE" | jq '.'
        exit 1
    fi
fi

# ============================================================================
# STAGE 3: CONTRACT LIFECYCLE WITH MULTIPLE BUYERS
# ============================================================================
print_header "STAGE 3: CONTRACT LIFECYCLE WITH MULTIPLE BUYERS"

print_step "1. Creating first contract..."
ensure_exporter_fee_paid "ECTA_SALES_CONTRACT_REGISTRATION" "$CONTRACT_ID"
CONTRACT_RESPONSE=$(curl -s -X POST "$API_BASE/contracts" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"contractID\": \"$CONTRACT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"buyerID\": \"$BUYER_ID\",
    \"buyerName\": \"Global Coffee Importers LLC\",
    \"buyerCountry\": \"USA\",
    \"buyerBank\": \"Deutsche Bank AG\",
    \"exporterBank\": \"Commercial Bank of Ethiopia\",
    \"coffeeType\": \"Arabica\",
    \"quantity\": 50000,
    \"pricePerKg\": 8.50,
    \"totalValue\": 425000,
    \"currency\": \"USD\",
    \"deliveryDate\": \"2027-01-15\",
    \"icoNumber\": \"$ICO_NUMBER\",
    \"eudrRequired\": true,
    \"paymentMethod\": \"LC\"
  }")
# Contract ID is already set, just verify success
if echo "$CONTRACT_RESPONSE" | jq -e '.success' > /dev/null 2>&1; then
    CREATED_CONTRACT_ID=$(echo $CONTRACT_RESPONSE | jq -r '.data.contractID // .data.contractId // .data.id // empty')
    print_success "First contract created: ${CREATED_CONTRACT_ID:-$CONTRACT_ID}"
else
    echo "$CONTRACT_RESPONSE" | jq '.'
    print_error "Contract creation failed"
fi

print_step "2. Approving first contract..."
CONTRACT_APPROVAL=$(curl -s -X POST "$API_BASE/contracts/$CONTRACT_ID/approve" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"comments":"Approved"}')
if echo "$CONTRACT_APPROVAL" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "First contract approved"
    HANDOFF_LC=$(echo "$CONTRACT_APPROVAL" | jq -r '.data.lcHandoff.lcId // .lcHandoff.lcId // empty')
    HANDOFF_STATUS=$(echo "$CONTRACT_APPROVAL" | jq -r '.data.lcHandoff.status // .lcHandoff.status // empty')
    if [ -n "$HANDOFF_LC" ]; then
        LC_NUMBER="$HANDOFF_LC"
    fi
    if [ "$HANDOFF_STATUS" = "failed" ]; then
        print_error "LC handoff failed on contract approval"
        echo "$CONTRACT_APPROVAL" | jq '.data.lcHandoff // .lcHandoff'
        exit 1
    fi
    if [ "$LC_NUMBER" != "LC-${CONTRACT_ID}" ]; then
        print_error "Unexpected LC id from handoff: $LC_NUMBER (expected LC-${CONTRACT_ID})"
        exit 1
    fi
    print_success "LC handoff confirmed: $LC_NUMBER (${HANDOFF_STATUS:-created})"
else
    print_error "Contract approval failed"
    exit 1
fi

print_step "3. Creating second contract (different buyer)..."
ensure_exporter_fee_paid "ECTA_SALES_CONTRACT_REGISTRATION" "$CONTRACT_ID_2"
CONTRACT2_RESPONSE=$(curl -s -X POST "$API_BASE/contracts" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"contractID\": \"CONTRACT-E2E-${TIMESTAMP}-002\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"buyerID\": \"$BUYER_ID_2\",
    \"buyerName\": \"European Coffee Traders GmbH\",
    \"buyerCountry\": \"Germany\",
    \"buyerBank\": \"Commerzbank AG\",
    \"exporterBank\": \"Commercial Bank of Ethiopia\",
    \"coffeeType\": \"Arabica\",
    \"quantity\": 30000,
    \"pricePerKg\": 9.00,
    \"totalValue\": 270000,
    \"currency\": \"USD\",
    \"deliveryDate\": \"2027-02-01\",
    \"icoNumber\": \"ICO2-${TIMESTAMP}\",
    \"eudrRequired\": true,
    \"paymentMethod\": \"LC\"
  }")
# Contract ID is already set, just verify success
if echo "$CONTRACT2_RESPONSE" | jq -e '.success' > /dev/null 2>&1; then
    CREATED_CONTRACT_ID_2=$(echo $CONTRACT2_RESPONSE | jq -r '.data.contractID // .data.contractId // .data.id // empty')
    print_success "Second contract created: ${CREATED_CONTRACT_ID_2:-$CONTRACT_ID_2}"

    print_step "3a. Rejecting second contract (actionable feedback)..."
    CONTRACT2_REJECT=$(curl -s -X POST "$API_BASE/contracts/$CONTRACT_ID_2/reject" \
      -H "Authorization: Bearer $ECTA_TOKEN" \
      -H "Content-Type: application/json" \
      -d "$(jq -n --arg r "Field to correct: buyerName
Required change: Provide the buyer's full registered legal name matching the commercial register entry for LC issuance." '{reason: $r}')")
    if ! echo "$CONTRACT2_REJECT" | jq -e '.success // .data.success' > /dev/null 2>&1; then
        print_error "Contract rejection workflow failed"
        echo "$CONTRACT2_REJECT" | jq '.'
        exit 1
    fi
    print_success "Second contract rejected"

    CONTRACT_ID_2_RESUB="${CONTRACT_ID_2}-CORRECTED"
    print_step "3b. Registering corrected contract (supersedes rejected)..."
    ensure_exporter_fee_paid "ECTA_SALES_CONTRACT_REGISTRATION" "$CONTRACT_ID_2_RESUB"
    CONTRACT2_RESUB=$(curl -s -X POST "$API_BASE/contracts" \
      -H "Authorization: Bearer $EXPORTER_TOKEN" \
      -H "Content-Type: application/json" \
      -d "{
        \"contractID\": \"$CONTRACT_ID_2_RESUB\",
        \"supersedesContractID\": \"$CONTRACT_ID_2\",
        \"exporterID\": \"$EXPORTER_ID\",
        \"buyerID\": \"$BUYER_ID_2\",
        \"buyerName\": \"European Coffee Traders GmbH (registered)\",
        \"buyerCountry\": \"Germany\",
        \"buyerBank\": \"Commerzbank AG\",
        \"exporterBank\": \"Commercial Bank of Ethiopia\",
        \"coffeeType\": \"Arabica\",
        \"quantity\": 30000,
        \"pricePerKg\": 9.00,
        \"totalValue\": 270000,
        \"currency\": \"USD\",
        \"deliveryDate\": \"2027-02-01\",
        \"icoNumber\": \"ICO2-${TIMESTAMP}\",
        \"eudrRequired\": true,
        \"paymentMethod\": \"LC\"
      }")
    if ! echo "$CONTRACT2_RESUB" | jq -e '.success' > /dev/null 2>&1; then
        print_error "Corrected contract registration after rejection failed"
        echo "$CONTRACT2_RESUB" | jq '.'
        exit 1
    fi
    print_success "Corrected contract registered: $CONTRACT_ID_2_RESUB"

    print_step "4. Approving corrected second contract..."
    CONTRACT2_APPROVAL=$(curl -s -X POST "$API_BASE/contracts/$CONTRACT_ID_2_RESUB/approve" \
      -H "Authorization: Bearer $ECTA_TOKEN" \
      -H "Content-Type: application/json" \
      -d '{"comments":"Approved after correction"}')
    if echo "$CONTRACT2_APPROVAL" | jq -e '.success // .data.success' > /dev/null 2>&1; then
        print_success "Corrected second contract approved"
        CONTRACT_ID_2="$CONTRACT_ID_2_RESUB"
        LC_AMEND_TARGET=$(echo "$CONTRACT2_APPROVAL" | jq -r '.data.lcHandoff.lcId // empty')
        if [ -z "$LC_AMEND_TARGET" ] || [ "$LC_AMEND_TARGET" = "null" ]; then
            LC_AMEND_TARGET="LC-${CONTRACT_ID_2_RESUB}"
        fi
        LC_NUMBER_2="$LC_AMEND_TARGET"
    else
        print_error "Corrected contract approval failed"
        echo "$CONTRACT2_APPROVAL" | jq '.'
        exit 1
    fi
else
    echo "$CONTRACT2_RESPONSE" | jq '.' 2>/dev/null || echo "$CONTRACT2_RESPONSE"
    print_error "Second contract creation failed"
fi

# Upload UCP-style documents required before a bank can approve the LC.
upload_lc_approval_documents() {
  local types="CONTRACT_SIGNED PROFORMA_INVOICE CERTIFICATE_OF_ORIGIN PURCHASE_ORDER QUALITY_CERTIFICATE"
  print_step "5. Uploading LC approval documents for contract $CONTRACT_ID..."
  if [ ! -f /tmp/business_license.png ]; then
    echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/business_license.png
  fi
  for doc_type in $types; do
    UP=$(curl -s -X POST "$API_BASE/documents/upload" \
      -H "Authorization: Bearer $EXPORTER_TOKEN" \
      -F "file=@/tmp/business_license.png" \
      -F "documentType=$doc_type" \
      -F "entityType=CONTRACT" \
      -F "entityId=$CONTRACT_ID")
    if echo "$UP" | jq -e '.success' > /dev/null 2>&1; then
      print_success "Uploaded $doc_type for LC approval"
    else
      print_error "Failed to upload $doc_type for LC approval"
      echo "$UP" | jq '.' 2>/dev/null || echo "$UP"
      exit 1
    fi
  done
}
upload_lc_approval_documents

wait_for_lc_issuance_ready() {
  local lc_id="$1"
  local token="$2"
  local checklist=""
  local attempt=0

  print_step "Waiting for ECTA document signatures before LC $lc_id issuance..."
  while [ "$attempt" -lt 30 ]; do
    checklist=$(curl -sS -H "Authorization: Bearer $token" \
      "$API_BASE/banking/lc/$lc_id/document-checklist?stage=ISSUANCE" || true)
    if echo "$checklist" | jq -e '.success == true and .data.validation.canIssue == true' > /dev/null 2>&1; then
      print_success "LC $lc_id is ready for issuance"
      return 0
    fi

    attempt=$((attempt + 1))
    if [ $((attempt % 5)) -eq 0 ]; then
      local pending
      pending=$(echo "$checklist" | jq -r \
        '(.data.validation.reason // "") as $reason | if $reason != "" then $reason else ((.data.validation.missingRequirements // []) | join("; ")) end' \
        2>/dev/null || true)
      echo "  Still waiting ($attempt/30): ${pending:-LC readiness not yet confirmed}"
    fi
    sleep 2
  done

  print_error "LC $lc_id did not become ready for issuance within 60 seconds"
  echo "$checklist" | jq '.' 2>/dev/null || echo "$checklist"
  return 1
}

# ============================================================================
# STAGE 4: LC LIFECYCLE WITH AMENDMENTS & DISCREPANCIES
# ============================================================================
print_header "STAGE 4: LC LIFECYCLE (APPROVE AND ISSUE)"

print_step "1. Verifying LC from contract approval (no manual /lc/request)..."
LC_READ=$(curl -s -H "Authorization: Bearer $BANK_CHECKER_TOKEN" "$API_BASE/banking/lc/$LC_NUMBER")
if echo "$LC_READ" | jq -e '.success' > /dev/null 2>&1; then
    LC_STATUS=$(echo "$LC_READ" | jq -r '(.data.status // .data.Status // "unknown")' | tr '[:lower:]' '[:upper:]')
    print_success "LC on ledger: $LC_NUMBER (status ${LC_STATUS})"
else
    echo "$LC_READ" | jq '.'
    print_error "LC $LC_NUMBER could not be read — contract approval must create LC-${CONTRACT_ID}"
    exit 1
fi

print_step "2. Approving LC (bank)..."
ensure_exporter_fee_paid "BANK_LC_ISSUANCE" "$LC_NUMBER"
LC_APPROVAL=$(curl -s -X POST "$API_BASE/banking/lc/$LC_NUMBER/approve" \
  -H "Authorization: Bearer $BANK_CHECKER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"comments":"Approved"}')
if echo "$LC_APPROVAL" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "LC approved"
else
    echo "$LC_APPROVAL" | jq '.' 2>/dev/null || echo "$LC_APPROVAL"
    print_error "LC approval failed"
fi

print_step "3. Issuing LC (auto-creates FOREX_${LC_NUMBER}_REQUEST)..."
wait_for_lc_issuance_ready "$LC_NUMBER" "$BANK_TOKEN" || exit 1
LC_ISSUANCE=$(curl -s -X POST "$API_BASE/banking/lc/$LC_NUMBER/issue" \
  -H "Authorization: Bearer $BANK_APPROVER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"issuanceDate\": \"2026-11-04\",
    \"terms\": \"Documents required: Bill of Lading, Commercial Invoice, Certificate of Origin, Quality Certificate\"
  }")
if echo "$LC_ISSUANCE" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "LC issued"
else
    echo "$LC_ISSUANCE" | jq '.' 2>/dev/null || echo "$LC_ISSUANCE"
    print_error "LC issuance failed"
fi

# ============================================================================
# STAGE 5: FOREX ALLOCATION (THEN LC AMENDMENT)
# ============================================================================
print_header "STAGE 5: FOREX ALLOCATION AND SECONDARY LC AMENDMENT"

print_step "1. Confirming forex request from LC issuance..."
FOREX_ID="FOREX_${LC_NUMBER}_REQUEST"
FOREX_READ=$(curl -s -H "Authorization: Bearer $NBE_TOKEN" "$API_BASE/forex/$FOREX_ID")
if echo "$FOREX_READ" | jq -e '.success // .data.forexId // .data.forex_id' > /dev/null 2>&1; then
    print_success "Forex request from LC issue: $FOREX_ID"
else
    print_error "Forex $FOREX_ID missing — issue LC before forex allocation"
    echo "$FOREX_READ" | jq '.'
    exit 1
fi

sleep 3

NBE_RATE_JSON=$(curl -s -H "Authorization: Bearer $NBE_TOKEN" "$API_BASE/forex/rates/USD/current")
NBE_EXCHANGE_RATE=$(echo "$NBE_RATE_JSON" | jq -r '.data.midRate // .data.MidRate // .data.rate // empty')
if [ -z "$NBE_EXCHANGE_RATE" ] || [ "$NBE_EXCHANGE_RATE" = "null" ]; then
    print_error "Could not read active NBE USD exchange rate (run scripts/set-nbe-initial-data.sh)"
fi

print_step "2. Allocating forex at NBE mid rate ${NBE_EXCHANGE_RATE} ETB..."
FOREX_ALLOC=$(curl -s -X POST "$API_BASE/forex/allocate" \
  -H "Authorization: Bearer $NBE_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"forexId\": \"$FOREX_ID\",
    \"lcId\": \"$LC_NUMBER\",
    \"amount\": 425000,
    \"exchangeRate\": ${NBE_EXCHANGE_RATE},
    \"retentionRate\": 40,
    \"officer\": \"nbe_admin\",
    \"approvalRef\": \"NBE-ALLOC-${TIMESTAMP}\"
  }")
require_api_success "Forex allocated" "$FOREX_ALLOC"

print_step "3. Bank approves and issues secondary LC (amendment test LC)..."
if [ -z "$LC_AMEND_TARGET" ]; then
    print_error "Secondary LC id missing — corrected contract approval must expose LC handoff"
fi
for doc_type in CONTRACT_SIGNED PROFORMA_INVOICE CERTIFICATE_OF_ORIGIN PURCHASE_ORDER QUALITY_CERTIFICATE; do
    UP2=$(curl -s -X POST "$API_BASE/documents/upload" \
      -H "Authorization: Bearer $EXPORTER_TOKEN" \
      -F "file=@/tmp/business_license.png" \
      -F "documentType=$doc_type" \
      -F "entityType=CONTRACT" \
      -F "entityId=$CONTRACT_ID_2")
    require_api_success "Uploaded $doc_type for secondary contract LC" "$UP2"
done
LC2_DOCS=$(curl -s -H "Authorization: Bearer $BANK_CHECKER_TOKEN" "$API_BASE/banking/lc/$LC_AMEND_TARGET")
LC2_STATUS=$(echo "$LC2_DOCS" | jq -r '(.data.status // .data.Status // "REQUESTED")' | tr '[:lower:]' '[:upper:]')
if [ "$LC2_STATUS" = "REQUESTED" ]; then
    ensure_exporter_fee_paid "BANK_LC_ISSUANCE" "$LC_AMEND_TARGET"
    LC2_APPROVE=$(curl -s -X POST "$API_BASE/banking/lc/$LC_AMEND_TARGET/approve" \
      -H "Authorization: Bearer $BANK_CHECKER_TOKEN" -H "Content-Type: application/json" -d '{"comments":"Secondary LC for amendment test"}')
    require_api_success "Secondary LC approved" "$LC2_APPROVE"
    wait_for_lc_issuance_ready "$LC_AMEND_TARGET" "$BANK_TOKEN" || exit 1
    LC2_ISSUE=$(curl -s -X POST "$API_BASE/banking/lc/$LC_AMEND_TARGET/issue" \
      -H "Authorization: Bearer $BANK_APPROVER_TOKEN" -H "Content-Type: application/json" \
      -d '{"issuanceDate":"2026-11-04","terms":"E2E secondary LC — no forex allocation on this LC"}')
    if json_api_ok "$LC2_ISSUE" || [ "$(echo "$LC2_ISSUE" | jq -r '.data.status // empty' | tr '[:lower:]' '[:upper:]')" = "ISSUED" ]; then
        print_success "Secondary LC issued"
    else
        echo "$LC2_ISSUE" | jq '.'
        print_error "Secondary LC issue failed"
    fi
fi

print_step "4. Amending secondary LC expiry (payment LC stays ISSUED/FOREX_ALLOCATED)..."
LC_AMENDMENT_REASON="Beneficiary requested extension on secondary LC (E2E)"
ensure_exporter_fee_paid "BANK_LC_AMENDMENT" "${LC_AMEND_TARGET}:${LC_AMENDMENT_REASON}"
LC_AMENDMENT=$(curl -s -X POST "$API_BASE/banking/lc/$LC_AMEND_TARGET/amend" \
  -H "Authorization: Bearer $BANK_CHECKER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"amendmentReason\": \"$LC_AMENDMENT_REASON\",
    \"newExpiryDate\": \"2029-12-31\"
  }")
require_api_success "Secondary LC amendment recorded" "$LC_AMENDMENT"

sleep 5

# ============================================================================
# STAGE 6: SWIFT (MT700 LIFECYCLE + REJECT ON DISPOSABLE MESSAGE)
# ============================================================================
print_header "STAGE 6: SWIFT MT700 (CREATE, APPROVE, SEND, REJECT TEST)"

SWIFT_MT700_ID="MT700-${TIMESTAMP}"
SWIFT_MT700_REJECT_ID="MT700-REJ-${TIMESTAMP}"

print_step "1. Create MT700 for payment LC..."
SWIFT_MT700=$(curl -s -X POST "$API_BASE/swift/messages/mt700" \
  -H "Authorization: Bearer $BANK_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"messageID\": \"$SWIFT_MT700_ID\",
    \"lcID\": \"$LC_NUMBER\",
    \"swiftReference\": \"$SWIFT_REF\",
    \"senderBIC\": \"CBETETAA\",
    \"receiverBIC\": \"DEUTDEFF\",
    \"applicant\": \"Global Coffee Importers LLC\",
    \"beneficiary\": \"$COMPANY_NAME\",
    \"amount\": 425000,
    \"currency\": \"USD\",
    \"expiryDate\": \"2029-12-31\"
  }")
require_api_success "MT700 created ($SWIFT_MT700_ID)" "$SWIFT_MT700"

print_step "2. Approve and send MT700 (manual transport)..."
SWIFT_MT700_APPROVE=$(curl -s -X POST "$API_BASE/swift/messages/$SWIFT_MT700_ID/approve" \
  -H "Authorization: Bearer $BANK_TOKEN" -H "Content-Type: application/json" -d '{}')
require_api_success "MT700 approved" "$SWIFT_MT700_APPROVE"
ensure_exporter_fee_paid "BANK_SWIFT_PROCESSING" "$SWIFT_MT700_ID"
SWIFT_MT700_SEND=$(curl -s -X POST "$API_BASE/swift/messages/$SWIFT_MT700_ID/send" \
  -H "Authorization: Bearer $BANK_TOKEN" -H "Content-Type: application/json" -d '{}')
require_api_success "MT700 sent on ledger" "$SWIFT_MT700_SEND"

print_step "3. Disposable MT700 for reject workflow (does not touch payment LC)..."
SWIFT_MT700_B=$(curl -s -X POST "$API_BASE/swift/messages/mt700" \
  -H "Authorization: Bearer $BANK_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"messageID\": \"$SWIFT_MT700_REJECT_ID\",
    \"lcID\": \"$LC_NUMBER\",
    \"swiftReference\": \"${SWIFT_REF}-REJ\",
    \"senderBIC\": \"CBETETAA\",
    \"receiverBIC\": \"DEUTDEFF\",
    \"applicant\": \"Reject workflow test\",
    \"beneficiary\": \"Test Beneficiary\",
    \"amount\": 1,
    \"currency\": \"USD\",
    \"expiryDate\": \"2029-12-31\"
  }")
require_api_success "Disposable MT700 created" "$SWIFT_MT700_B"
SWIFT_REJECT=$(curl -s -X POST "$API_BASE/swift/messages/$SWIFT_MT700_REJECT_ID/reject" \
  -H "Authorization: Bearer $BANK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"reason":"E2E reject workflow — malformed beneficiary field in test FIN","errorCode":"G99"}')
require_api_success "SWIFT message rejected ($SWIFT_MT700_REJECT_ID)" "$SWIFT_REJECT"

print_step "4. List SWIFT messages linked to payment LC..."
SWIFT_LIST=$(curl -s -G "$API_BASE/swift/messages" \
  --data-urlencode "lcId=$LC_NUMBER" \
  -H "Authorization: Bearer $NBE_TOKEN")
if ! echo "$SWIFT_LIST" | jq -e '.success == true and (.data | type) == "array" and (.data | length) >= 1' > /dev/null 2>&1; then
    echo "$SWIFT_LIST" | jq '.' 2>/dev/null || echo "$SWIFT_LIST"
    print_error "NBE SWIFT list for LC returned no messages"
fi
MSG_COUNT=$(echo "$SWIFT_LIST" | jq '.data | length')
print_success "SWIFT messages for $LC_NUMBER: $MSG_COUNT"

# ============================================================================
# SUPPLEMENTARY WORKFLOW: ECX LOT INTAKE, GRADING, ASSIGNMENT, AND RELEASE
# ============================================================================
print_header "SUPPLEMENTARY WORKFLOW: ECX LOT LIFECYCLE"

ensure_exporter_fee_paid "ECX_LOT_INTAKE" "$ECX_LOT_NUMBER"
ECX_INTAKE=$(curl -s -X POST "$API_BASE/ecx/lots" \
  -H "Authorization: Bearer $ECX_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"ecxLotNumber\": \"$ECX_LOT_NUMBER\",
    \"exporterId\": \"$EXPORTER_ID\",
    \"exporterName\": \"$COMPANY_NAME\",
    \"warehouseId\": \"WH-ADDIS-01\",
    \"origin\": \"Yirgacheffe\",
    \"subRegion\": \"Gedeb\",
    \"quantity\": 50000,
    \"bags\": 833,
    \"processingMethod\": \"Washed\",
    \"harvestSeason\": \"2026/2027\"
  }")
ECX_LOT_ID=$(echo "$ECX_INTAKE" | jq -r '.data.lotId // empty')
if [ -z "$ECX_LOT_ID" ] || ! json_api_ok "$ECX_INTAKE"; then
    echo "$ECX_INTAKE" | jq '.' 2>/dev/null || echo "$ECX_INTAKE"
    print_error "ECX lot intake failed"
fi
print_success "ECX lot received: $ECX_LOT_NUMBER"

ensure_exporter_fee_paid "ECX_GRADING" "$ECX_LOT_ID"
ECX_GRADE=$(curl -s -X POST "$API_BASE/ecx/lots/$ECX_LOT_ID/grade" \
  -H "Authorization: Bearer $ECX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"grade":"Grade 1","qualityScore":88,"moistureContent":11,"defectCount":2,"gradingOfficer":"E2E ECX Grader"}')
require_api_success "ECX lot graded Grade 1" "$ECX_GRADE"

ensure_exporter_fee_paid "ECX_CONTRACT_ASSIGNMENT" "$ECX_LOT_ID"
ECX_ASSIGN=$(curl -s -X POST "$API_BASE/ecx/lots/$ECX_LOT_ID/assign" \
  -H "Authorization: Bearer $ECX_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"contractId\":\"$CONTRACT_ID\",\"pricePerKg\":8.5}")
require_api_success "ECX lot assigned to approved contract" "$ECX_ASSIGN"

ensure_exporter_fee_paid "ECX_LOT_RELEASE" "$ECX_LOT_ID"
ECX_RELEASE=$(curl -s -X POST "$API_BASE/ecx/lots/$ECX_LOT_ID/release" \
  -H "Authorization: Bearer $ECX_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"note":"Released for canonical E2E shipment"}')
require_api_success "ECX lot released for export" "$ECX_RELEASE"

# ============================================================================
# STAGE 7: SHIPMENT WITH DOCUMENT MANAGEMENT
# ============================================================================
print_header "STAGE 7: SHIPMENT WITH DOCUMENT MANAGEMENT"

print_step "1. Creating shipment..."
SHIPMENT_RESPONSE=$(curl -s -X POST "$API_BASE/shipments" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"shipmentID\": \"$SHIPMENT_ID\",
    \"contractID\": \"$CONTRACT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"buyerID\": \"$BUYER_ID\",
    \"quantity\": 50000,
    \"origin\": \"Yirgacheffe\",
    \"destination\": \"Hamburg\",
    \"coffeeType\": \"Arabica\",
    \"grade\": \"Grade 1\",
    \"channel\": \"coffeechannel\",
    \"ecxLotNumber\": \"$ECX_LOT_NUMBER\",
    \"forexRate\": ${NBE_EXCHANGE_RATE},
    \"valueUSD\": 425000,
    \"eudrCompliant\": false,
    \"icoNumber\": \"$ICO_NUMBER\"
  }")
if echo "$SHIPMENT_RESPONSE" | jq -e '.success' > /dev/null 2>&1; then
    print_success "Shipment created: $SHIPMENT_ID"
else
    print_error "Shipment creation failed"
    echo "$SHIPMENT_RESPONSE" | jq '.'
    exit 1
fi

print_step "1a. Submit EUDR plot and due-diligence evidence..."
EUDR_SUBMIT=$(curl -s -X POST "$API_BASE/eudr/due-diligence" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"dueDiligenceID\": \"$EUDR_ID\",
    \"shipmentID\": \"$SHIPMENT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"geoCoordinates\": [[6.1622, 38.204], [6.1631, 38.2048]],
    \"plotSize\": 2.4,
    \"farmName\": \"E2E Yirgacheffe Cooperative\",
    \"farmLocation\": \"Gedeb, Gedeo Zone, Ethiopia\",
    \"deforestationFree\": true,
    \"legalHarvest\": true,
    \"harvestDate\": \"$(date -u +'%Y-%m-%d')\",
    \"landRights\": \"DOCUMENTED\",
    \"documents\": [\"LAND_RIGHTS:E2E-$TIMESTAMP\", \"FARM_POLYGON:E2E-$TIMESTAMP\"]
  }")
require_api_success "EUDR due diligence submitted on ledger" "$EUDR_SUBMIT"

EUDR_VERIFY=$(curl -s -X POST "$API_BASE/eudr/$EUDR_ID/verify" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"verified":true,"verificationNotes":"E2E plot coordinates and harvest evidence verified"}')
require_api_success "ECTA verified EUDR due diligence" "$EUDR_VERIFY"

EUDR_READ=$(curl -s "$API_BASE/eudr/$EUDR_ID" \
  -H "Authorization: Bearer $ECTA_TOKEN")
if ! echo "$EUDR_READ" | jq -e '.success == true and .data.verified == true' > /dev/null 2>&1; then
    echo "$EUDR_READ" | jq '.' 2>/dev/null || echo "$EUDR_READ"
    print_error "EUDR verification did not persist on ledger"
fi
print_success "EUDR record read back as verified"

EUDR_SHIPMENT_READ=$(curl -s "$API_BASE/shipments/$SHIPMENT_ID?fresh=true" \
  -H "Authorization: Bearer $EXPORTER_TOKEN")
if ! echo "$EUDR_SHIPMENT_READ" | jq -e '.success == true and .data.eudrCompliant == true' > /dev/null 2>&1; then
    echo "$EUDR_SHIPMENT_READ" | jq '.' 2>/dev/null || echo "$EUDR_SHIPMENT_READ"
    print_error "Verified EUDR status did not propagate to the shipment"
fi
print_success "Verified EUDR status synchronized to the canonical shipment"

print_step "1b. Registering insurance policy for the canonical shipment..."
INSURANCE_REGISTER=$(curl -s -X POST "$API_BASE/insurance/register" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"policyNumber\":\"$INSURANCE_POLICY_NUMBER\",
    \"shipmentID\":\"$SHIPMENT_ID\",
    \"contractId\":\"$CONTRACT_ID\",
    \"insuranceCompany\":\"E2E Ethiopian Insurance Corporation\",
    \"coverageAmount\":467500,
    \"currency\":\"USD\",
    \"policyType\":\"MARINE_CARGO\",
    \"effectiveDate\":\"$(date -u +'%Y-%m-%d')\",
    \"expiryDate\":\"2029-12-31\",
    \"beneficiary\":\"$BUYER_ID\",
    \"coverageDetails\":\"Isolated E2E marine cargo policy for workflow verification\",
    \"goodsDescription\":\"Yirgacheffe Arabica Grade 1 coffee\",
    \"incoterm\":\"CIF\",
    \"quantity\":50000,
    \"vesselName\":\"E2E Coffee Vessel\",
    \"voyageNumber\":\"VOY-E2E-$TIMESTAMP\",
    \"containerNumber\":\"CONT-E2E-$TIMESTAMP\",
    \"portOfLoading\":\"Djibouti\",
    \"portOfDischarge\":\"Hamburg\"
  }")
require_api_success "E2E marine cargo policy registered for canonical shipment" "$INSURANCE_REGISTER"

INSURANCE_READ=$(curl -s "$API_BASE/insurance/$INSURANCE_POLICY_NUMBER" \
  -H "Authorization: Bearer $EXPORTER_TOKEN")
if ! echo "$INSURANCE_READ" | jq -e --arg policy "$INSURANCE_POLICY_NUMBER" '.success == true and ((.data.policyNumber // .data.insuranceID) == $policy)' > /dev/null 2>&1; then
    echo "$INSURANCE_READ" | jq '.' 2>/dev/null || echo "$INSURANCE_READ"
    print_error "Registered insurance policy could not be read back"
fi
print_success "Insurance policy read back for canonical shipment"

print_step "1b. Auxiliary shipment for customs rejection test..."
SHIP_REJECT_RESP=$(curl -s -X POST "$API_BASE/shipments" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"shipmentID\": \"$SHIPMENT_REJECT_ID\",
    \"contractID\": \"$CONTRACT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"buyerID\": \"$BUYER_ID\",
    \"quantity\": 1000,
    \"origin\": \"Sidama\",
    \"destination\": \"Test Port\",
    \"coffeeType\": \"Arabica\",
    \"grade\": \"Grade 2\",
    \"channel\": \"coffeechannel\",
    \"forexRate\": ${NBE_EXCHANGE_RATE},
    \"valueUSD\": 10000,
    \"eudrCompliant\": false,
    \"icoNumber\": \"ICO-REJ-${TIMESTAMP}\"
  }")
require_api_success "Auxiliary shipment created ($SHIPMENT_REJECT_ID)" "$SHIP_REJECT_RESP"

EUDR_REJECT_SUBMIT=$(curl -s -X POST "$API_BASE/eudr/due-diligence" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"dueDiligenceID\":\"$EUDR_REJECT_ID\",
    \"shipmentID\":\"$SHIPMENT_REJECT_ID\",
    \"exporterID\":\"$EXPORTER_ID\",
    \"geoCoordinates\":[[6.1622,38.204],[6.1631,38.2048]],
    \"plotSize\":1.2,
    \"farmName\":\"E2E Sidama Cooperative\",
    \"farmLocation\":\"Sidama, Ethiopia\",
    \"deforestationFree\":true,
    \"legalHarvest\":true,
    \"harvestDate\":\"$(date -u +'%Y-%m-%d')\",
    \"landRights\":\"DOCUMENTED\",
    \"documents\":[\"LAND_RIGHTS:REJECT-$TIMESTAMP\"]
  }")
require_api_success "Auxiliary shipment EUDR evidence submitted" "$EUDR_REJECT_SUBMIT"

EUDR_REJECT_VERIFY=$(curl -s -X POST "$API_BASE/eudr/$EUDR_REJECT_ID/verify" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"verified":true,"verificationNotes":"E2E auxiliary shipment traceability verified"}')
require_api_success "Auxiliary shipment EUDR evidence verified" "$EUDR_REJECT_VERIFY"

print_step "2. Uploading Bill of Lading..."
# Create PNG file for Bill of Lading
echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/bill_of_lading.png
BL_DOC=$(curl -s -X POST "$API_BASE/documents/upload" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -F "file=@/tmp/bill_of_lading.png" \
  -F "documentType=BILL_OF_LADING" \
  -F "entityType=SHIPMENT" \
  -F "entityId=$SHIPMENT_ID")
BL_DOC_ID=$(echo "$BL_DOC" | jq -r '.data.documentId // .data.documentID // empty')
if [ -z "$BL_DOC_ID" ]; then echo "$BL_DOC" | jq '.'; print_error "Bill of Lading upload failed"; fi
print_success "Bill of Lading uploaded: $BL_DOC_ID"

print_step "3. Uploading Commercial Invoice..."
# Create PNG file for Commercial Invoice
echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/invoice.png
INV_DOC=$(curl -s -X POST "$API_BASE/documents/upload" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -F "file=@/tmp/invoice.png" \
  -F "documentType=COMMERCIAL_INVOICE" \
  -F "entityType=SHIPMENT" \
  -F "entityId=$SHIPMENT_ID")
INV_DOC_ID=$(echo "$INV_DOC" | jq -r '.data.documentId // .data.documentID // empty')
if [ -z "$INV_DOC_ID" ]; then echo "$INV_DOC" | jq '.'; print_error "Commercial Invoice upload failed"; fi
print_success "Commercial Invoice uploaded: $INV_DOC_ID"

print_step "4. Uploading Certificate of Origin..."
# Create PNG file for Certificate of Origin
echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/coo.png
COO_DOC=$(curl -s -X POST "$API_BASE/documents/upload" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -F "file=@/tmp/coo.png" \
  -F "documentType=CERTIFICATE_OF_ORIGIN" \
  -F "entityType=SHIPMENT" \
  -F "entityId=$SHIPMENT_ID")
COO_DOC_ID=$(echo "$COO_DOC" | jq -r '.data.documentId // .data.documentID // empty')
if [ -z "$COO_DOC_ID" ]; then echo "$COO_DOC" | jq '.'; print_error "Certificate of Origin upload failed"; fi
print_success "Certificate of Origin uploaded: $COO_DOC_ID"

print_step "4a. Uploading Insurance Certificate..."
echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/insurance.png
INS_DOC=$(curl -s -X POST "$API_BASE/documents/upload" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -F "file=@/tmp/insurance.png" \
  -F "documentType=INSURANCE_CERTIFICATE" \
  -F "entityType=SHIPMENT" \
  -F "entityId=$SHIPMENT_ID")
INS_DOC_ID=$(echo "$INS_DOC" | jq -r '.data.documentId // .data.documentID // empty')
if [ -z "$INS_DOC_ID" ]; then echo "$INS_DOC" | jq '.'; print_error "Insurance Certificate upload failed"; fi
print_success "Insurance Certificate uploaded: $INS_DOC_ID"

print_step "4b. Uploading Phytosanitary Certificate..."
echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/phyto.png
PHYTO_DOC=$(curl -s -X POST "$API_BASE/documents/upload" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -F "file=@/tmp/phyto.png" \
  -F "documentType=PHYTOSANITARY_CERTIFICATE" \
  -F "entityType=SHIPMENT" \
  -F "entityId=$SHIPMENT_ID")
PHYTO_DOC_ID=$(echo "$PHYTO_DOC" | jq -r '.data.documentId // .data.documentID // empty')
if [ -z "$PHYTO_DOC_ID" ]; then echo "$PHYTO_DOC" | jq '.'; print_error "Phytosanitary Certificate upload failed"; fi
print_success "Phytosanitary Certificate uploaded: $PHYTO_DOC_ID"

print_step "4c. Uploading Packing List..."
echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/packing_list.png
PACK_DOC=$(curl -s -X POST "$API_BASE/documents/upload" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -F "file=@/tmp/packing_list.png" \
  -F "documentType=PACKING_LIST" \
  -F "entityType=SHIPMENT" \
  -F "entityId=$SHIPMENT_ID")
PACK_DOC_ID=$(echo "$PACK_DOC" | jq -r '.data.documentId // .data.documentID // empty')
if [ -z "$PACK_DOC_ID" ]; then echo "$PACK_DOC" | jq '.'; print_error "Packing List upload failed"; fi
print_success "Packing List uploaded: $PACK_DOC_ID"

print_step "5. Verifying commercial invoice (ECTA /verify)..."
DOC_VERIFY=$(curl -s -X POST "$API_BASE/documents/$INV_DOC_ID/verify" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"verified": true, "remarks": "Commercial invoice verified for export"}')
require_api_success "Commercial invoice verified on ledger" "$DOC_VERIFY"

print_step "6. Rejecting certificate of origin (ECTA /verify verified=false)..."
DOC_REJECT=$(curl -s -X POST "$API_BASE/documents/$COO_DOC_ID/verify" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"verified": false, "remarks": "Certificate of origin missing exporter seal — re-upload required"}')
require_api_success "Certificate of origin rejected on ledger" "$DOC_REJECT"

print_step "7. Re-uploading corrected certificate of origin (exporter)..."
echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/coo_corrected.png
COO_RESUB=$(curl -s -X POST "$API_BASE/documents/upload" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -F "file=@/tmp/coo_corrected.png" \
  -F "documentType=CERTIFICATE_OF_ORIGIN" \
  -F "entityType=SHIPMENT" \
  -F "entityId=$SHIPMENT_ID")
COO_DOC_ID=$(echo "$COO_RESUB" | jq -r '.data.documentId // .data.documentID // empty')
if [ -z "$COO_DOC_ID" ]; then echo "$COO_RESUB" | jq '.'; print_error "Corrected COO upload failed"; fi
print_success "Corrected COO re-uploaded: $COO_DOC_ID"

# ============================================================================
# STAGE 8: DOCUMENT SIGNING WORKFLOW
# ============================================================================
print_header "STAGE 8: DOCUMENT SIGNING WORKFLOW"

print_step "1. Signing Bill of Lading (ECTA APPROVE)..."
BL_SIGN=$(curl -s -X POST "$API_BASE/documents/$BL_DOC_ID/sign" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"signatureType":"APPROVE","remarks":"Approved for export — ECTA Administrator"}')
require_api_success "Bill of Lading signed" "$BL_SIGN"

print_step "2. Verifying document signatures..."
BL_SIG_VERIFY=$(curl -s -X GET "$API_BASE/documents/$BL_DOC_ID/verify-signatures" \
  -H "Authorization: Bearer $BANK_TOKEN")
if ! echo "$BL_SIG_VERIFY" | jq -e '.data.signatures // .signatures' > /dev/null 2>&1; then
    echo "$BL_SIG_VERIFY" | jq '.'
    print_error "Signature verification failed"
fi
SIG_COUNT=$(echo "$BL_SIG_VERIFY" | jq '(.data.signatures // .signatures) | length')
print_success "Signature verification: $SIG_COUNT signature(s)"

print_step "3. Retrieving signature history..."
SIG_HISTORY=$(curl -s -X GET "$API_BASE/documents/$BL_DOC_ID/signature-history" \
  -H "Authorization: Bearer $BANK_TOKEN")
if ! echo "$SIG_HISTORY" | jq -e '.data // .history' > /dev/null 2>&1; then
    echo "$SIG_HISTORY" | jq '.'
    print_error "Signature history failed"
fi
print_success "Signature history retrieved"

# ============================================================================
# STAGE 9: QUALITY INSPECTION WITH REJECTION
# ============================================================================
print_header "STAGE 9: QUALITY INSPECTION AND EXPORT PERMIT"

print_step "1. Requesting quality inspection..."
ensure_exporter_fee_paid "ECTA_QUALITY_INSPECTION" "$INSPECTION_ID"
INSPECTION_RESPONSE=$(curl -s -X POST "$API_BASE/quality/inspections" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"inspectionID\": \"$INSPECTION_ID\",
    \"shipmentID\": \"$SHIPMENT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"contractID\": \"$CONTRACT_ID\",
    \"coffeeType\": \"Arabica\",
    \"quantity\": 50000
  }")
if echo "$INSPECTION_RESPONSE" | jq -e '.success' > /dev/null 2>&1; then
    print_success "Inspection requested: $INSPECTION_ID"
else
    print_error "Quality inspection request failed"
    echo "$INSPECTION_RESPONSE" | jq '.'
    exit 1
fi

print_step "2. Performing inspection..."
INSPECTION_PERFORM=$(curl -s -X POST "$API_BASE/quality/inspections/$INSPECTION_ID/perform" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"moistureContent\": 11.5,
    \"defectCount\": 3,
    \"grade\": \"Grade 1\",
    \"fragrance\": 88,
    \"flavor\": 87,
    \"aftertaste\": 86,
    \"acidity\": 85,
    \"body\": 84,
    \"balance\": 86,
    \"uniformity\": 90,
    \"cleanCup\": 89,
    \"sweetness\": 88,
    \"cuppingScore\": 86.5
  }")
if echo "$INSPECTION_PERFORM" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "Inspection performed"
else
    print_error "Inspection performance failed"
    exit 1
fi

print_step "3. Approving inspection..."
INSPECTION_APPROVE=$(curl -s -X POST "$API_BASE/quality/inspections/$INSPECTION_ID/approve" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"comments":"Quality approved"}')
if echo "$INSPECTION_APPROVE" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "Inspection approved"
else
    print_error "Inspection approval failed"
fi

print_step "3b. Issuing ECTA export permit (required before customs)..."
ensure_exporter_fee_paid "ECTA_EXPORT_PERMIT" "$INSPECTION_ID"
ISSUE_PERMIT=$(curl -s -X POST "$API_BASE/quality/inspections/$INSPECTION_ID/issue-permit" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"exportPermitNo\": \"PERMIT-${TIMESTAMP}\",
    \"issuedBy\": \"ECTA Export Permit Office\",
    \"contractId\": \"$CONTRACT_ID\"
  }")
if echo "$ISSUE_PERMIT" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "Export permit issued"
    INSPECTION_CERT_NO=$(echo "$ISSUE_PERMIT" | jq -r '.data.certificationNumber // .data.certification_number // .data.certificateNo // empty')
    if [ -z "$INSPECTION_CERT_NO" ]; then
        INSPECTION_CERT_NO=$(curl -s "$API_BASE/quality/inspections?shipmentId=$SHIPMENT_ID" \
          -H "Authorization: Bearer $ECTA_TOKEN" | jq -r '.data[0].certificationNumber // .data[0].certification_number // empty')
    fi
else
    echo "$ISSUE_PERMIT" | jq '.' 2>/dev/null || echo "$ISSUE_PERMIT"
    print_error "Export permit issuance failed"
fi

print_step "4. Requesting, inspecting, and issuing phytosanitary certificate..."
ensure_exporter_fee_paid "ECTA_PHYTO_CERTIFICATE" "$PHYTO_CERT_ID"
PHYTO_REQUEST=$(curl -s -X POST "$API_BASE/phytosanitary/request" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"certificateID\":\"$PHYTO_CERT_ID\",
    \"shipmentID\":\"$SHIPMENT_ID\",
    \"exporterID\":\"$EXPORTER_ID\",
    \"plantDescription\":\"Green coffee beans (Coffea arabica)\",
    \"quantity\":50000,
    \"treatmentApplied\":\"Fumigation\",
    \"placeOfOrigin\":\"Yirgacheffe, Ethiopia\",
    \"pointOfEntry\":\"Hamburg, Germany\",
    \"packagingType\":\"GrainPro lined jute bags\",
    \"numberOfPackages\":833,
    \"distinguishingMarks\":\"GC-E2E-$TIMESTAMP\",
    \"meansOfConveyance\":\"Container vessel\",
    \"validityPeriod\":\"60 days\"
  }")
require_api_success "Phytosanitary certificate requested" "$PHYTO_REQUEST"

PHYTO_INSPECT=$(curl -s -X POST "$API_BASE/phytosanitary/$PHYTO_CERT_ID/inspect" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"inspectorName\":\"E2E Plant Health Inspector\",\"inspectionDate\":\"$(date -u +'%Y-%m-%dT%H:%M:%SZ')\",\"pestsDetected\":false,\"diseaseDetected\":false,\"inspectionNotes\":\"No pests or diseases detected\"}")
require_api_success "Phytosanitary inspection passed" "$PHYTO_INSPECT"

PHYTO_ISSUE=$(curl -s -X POST "$API_BASE/phytosanitary/$PHYTO_CERT_ID/issue" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"certificateNumber\":\"$PHYTO_CERT_NUMBER\",
    \"issuingAuthority\":\"Ethiopian Coffee and Tea Authority\",
    \"validUntil\":\"2029-12-31\",
    \"placeOfOrigin\":\"Yirgacheffe, Ethiopia\",
    \"pointOfEntry\":\"Hamburg, Germany\",
    \"packagingType\":\"GrainPro lined jute bags\",
    \"numberOfPackages\":833,
    \"distinguishingMarks\":\"GC-E2E-$TIMESTAMP\",
    \"meansOfConveyance\":\"Container vessel\",
    \"validityPeriod\":\"60 days\",
    \"additionalDeclarations\":\"Coffee inspected and found free of regulated pests and diseases.\"
  }")
require_api_success "Phytosanitary certificate issued" "$PHYTO_ISSUE"

PHYTO_READ=$(curl -s "$API_BASE/phytosanitary/$PHYTO_CERT_ID" \
  -H "Authorization: Bearer $ECTA_TOKEN")
if ! echo "$PHYTO_READ" | jq -e --arg cert "$PHYTO_CERT_NUMBER" '.success == true and (.data.status | ascii_upcase) == "ISSUED" and .data.certificateNumber == $cert' > /dev/null 2>&1; then
    echo "$PHYTO_READ" | jq '.' 2>/dev/null || echo "$PHYTO_READ"
    print_error "Phytosanitary certificate read-back did not match issued state"
fi
print_success "Phytosanitary certificate verified on ledger"

# ============================================================================
# STAGE 10: CUSTOMS CLEARANCE AND REJECTION TEST
# ============================================================================
print_header "STAGE 10: CUSTOMS CLEARANCE AND REJECTION TEST"

print_step "1. Creating customs declaration..."
CUSTOMS_RESPONSE=$(curl -s -X POST "$API_BASE/customs" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"customsID\": \"$CUSTOMS_ID\",
    \"shipmentID\": \"$SHIPMENT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"contractID\": \"$CONTRACT_ID\",
    \"declarationType\": \"STANDARD\",
    \"hsCode\": \"0901.21\",
    \"description\": \"Coffee, not roasted, not decaffeinated\",
    \"quantity\": 50000,
    \"value\": 425000,
    \"currency\": \"USD\",
    \"eudrCompliant\": true,
    \"destinationCountry\": \"Germany\",
    \"declarant\": \"Customs Agent\"
  }")
# Extract customs ID from response
CREATED_CUSTOMS_ID=$(echo $CUSTOMS_RESPONSE | jq -r '.data.customsID // .data.declarationNumber // .data.customsId // empty')
if [ -n "$CREATED_CUSTOMS_ID" ] || echo "$CUSTOMS_RESPONSE" | jq -e '.success' > /dev/null 2>&1; then
    CUSTOMS_ID="${CREATED_CUSTOMS_ID:-$CUSTOMS_ID}"
    print_success "Customs declaration created: $CUSTOMS_ID"
else
    print_error "Customs declaration failed"
    echo "$CUSTOMS_RESPONSE" | jq '.'
    exit 1
fi

print_step "2. Scheduling customs review (ledger)..."
CUSTOMS_REVIEW=$(curl -s -X POST "$API_BASE/customs/declaration/$CUSTOMS_ID/review" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"assignedInspector\": \"$CUSTOMS_INSPECTOR_USERNAME\",
    \"scheduledDate\": \"2026-11-04T10:00:00.000Z\",
    \"inspectionType\": \"STANDARD\",
    \"inspectorNotes\": \"E2E scheduled inspection\"
  }")
if ! echo "$CUSTOMS_REVIEW" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    echo "$CUSTOMS_REVIEW" | jq '.' 2>/dev/null || echo "$CUSTOMS_REVIEW"
    print_error "Customs review failed"
fi
print_success "Customs review recorded on ledger"

print_step "2a. Completing customs inspection (UNDER_REVIEW)..."
CUSTOMS_COMPLETE_INSP=$(curl -s -X POST "$API_BASE/customs/declaration/$CUSTOMS_ID/complete-inspection" \
  -H "Authorization: Bearer $CUSTOMS_INSPECTOR_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"inspectionResult\":\"PASSED\",\"inspectorComments\":\"E2E physical inspection passed\",\"completedDate\":\"2026-11-04T12:00:00.000Z\"}")
if ! echo "$CUSTOMS_COMPLETE_INSP" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    echo "$CUSTOMS_COMPLETE_INSP" | jq '.' 2>/dev/null || echo "$CUSTOMS_COMPLETE_INSP"
    print_error "Customs inspection completion failed"
fi
print_success "Customs inspection completed on ledger"

print_step "2b. Calculating export duty (required before clearance)..."
CUSTOMS_DUTY=$(curl -s -X POST "$API_BASE/customs/declaration/$CUSTOMS_ID/calculate-duty" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"customsValueUSD\": 425000,
    \"hsCode\": \"0901.21\",
    \"origin\": \"Ethiopia\",
    \"destination\": \"Germany\",
    \"exchangeRate\": ${NBE_EXCHANGE_RATE},
    \"applyPreferences\": true
  }")
DUTY_AMOUNT=$(echo "$CUSTOMS_DUTY" | jq -r '.data.amounts.dutyAmount // .data.amounts.totalDuty // .data.totalDuty // .data.dutyAmount // empty')
if [ -z "$DUTY_AMOUNT" ] || [ "$DUTY_AMOUNT" = "null" ]; then
    echo "$CUSTOMS_DUTY" | jq '.' 2>/dev/null || echo "$CUSTOMS_DUTY"
    print_error "Customs duty calculation failed"
fi
print_success "Export duty calculated: USD $DUTY_AMOUNT"

print_step "3. Customs clearance..."
CUSTOMS_CLEAR=$(curl -s -X POST "$API_BASE/customs/declaration/$CUSTOMS_ID/clear" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"clearanceDate\": \"2026-11-04T10:00:00.000Z\",
    \"clearedBy\": \"Customs Admin\",
    \"clearanceNumber\": \"CLR-${TIMESTAMP}\",
    \"clearanceType\": \"FULL\",
    \"exitPoint\": \"DJIBOUTI\",
    \"validityPeriod\": \"30\",
    \"exportDuty\": ${DUTY_AMOUNT}
  }")
if echo "$CUSTOMS_CLEAR" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "Customs cleared"
else
    print_error "Customs clearance failed"
    exit 1
fi

print_step "4. Customs declaration on auxiliary shipment (for rejection test)..."
CUSTOMS2_RESPONSE=$(curl -s -X POST "$API_BASE/customs" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"customsID\": \"$CUSTOMS_REJECT_ID\",
    \"shipmentID\": \"$SHIPMENT_REJECT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"contractID\": \"$CONTRACT_ID\",
    \"declarationType\": \"STANDARD\",
    \"hsCode\": \"0901.21\",
    \"description\": \"Coffee sample for rejection test\",
    \"quantity\": 1000,
    \"value\": 10000,
    \"currency\": \"USD\",
    \"eudrCompliant\": true,
    \"destinationCountry\": \"Ethiopia\",
    \"declarant\": \"Test Agent\"
  }")
CUSTOMS2_ID=$(echo "$CUSTOMS2_RESPONSE" | jq -r '.data.customsID // .data.customsId // empty')
CUSTOMS2_ID="${CUSTOMS2_ID:-$CUSTOMS_REJECT_ID}"
require_api_success "Auxiliary customs declaration created ($CUSTOMS2_ID)" "$CUSTOMS2_RESPONSE"

print_step "5. Rejecting auxiliary customs declaration..."
CUSTOMS_REJECT=$(curl -s -X POST "$API_BASE/customs/declaration/$CUSTOMS2_ID/reject" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "rejectionReason": "Incomplete documentation — certificate of origin missing",
    "rejectedBy": "customs_admin"
  }')
require_api_success "Auxiliary customs declaration rejected" "$CUSTOMS_REJECT"

# Border crossing follows the main shipment's cleared customs declaration
# and must reference that same shipment and declaration on the ledger.
print_step "6. Completing border crossing for the customs-cleared shipment..."
BORDER_INITIATE=$(curl -s -X POST "$API_BASE/bordercrossing/initiate" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"crossingId\":\"$BORDER_CROSSING_ID\",
    \"shipmentId\":\"$SHIPMENT_ID\",
    \"contractId\":\"$CONTRACT_ID\",
    \"exporterId\":\"$EXPORTER_ID\",
    \"borderPost\":\"Galafi Border Post\",
    \"borderCountry\":\"Djibouti\",
    \"crossingType\":\"EXPORT\",
    \"transitCountry\":\"Djibouti\",
    \"finalDestination\":\"Hamburg, Germany\",
    \"exitPermitNumber\":\"EXIT-E2E-$TIMESTAMP\",
    \"customsDeclaration\":\"$CUSTOMS_ID\",
    \"transportMode\":\"TRUCK\",
    \"vehicleNumber\":\"ET-E2E-$TIMESTAMP\",
    \"driverName\":\"E2E Border Driver\",
    \"sealNumber\":\"SEAL-E2E-$TIMESTAMP\",
    \"cargoWeight\":50000,
    \"numberOfBags\":833
  }")
require_api_success "Border crossing initiated for cleared shipment" "$BORDER_INITIATE"

BORDER_INSPECT=$(curl -s -X POST "$API_BASE/bordercrossing/$BORDER_CROSSING_ID/inspect" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"inspectorName\":\"E2E Border Inspector\",\"inspectionDate\":\"$(date -u +'%Y-%m-%dT%H:%M:%SZ')\",\"sealIntact\":true,\"physicalCondition\":\"GOOD\",\"documentationComplete\":true,\"findings\":\"Shipment seal and export documents match\",\"passed\":true}")
require_api_success "Border crossing physical inspection passed" "$BORDER_INSPECT"

BORDER_CLEAR_EXIT=$(curl -s -X POST "$API_BASE/bordercrossing/$BORDER_CROSSING_ID/clear" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"clearanceOfficer\":\"customs_admin\",\"certificateNumber\":\"EXIT-CERT-E2E-$TIMESTAMP\"}")
require_api_success "Border crossing cleared for exit" "$BORDER_CLEAR_EXIT"

BORDER_DEPARTURE=$(curl -s -X POST "$API_BASE/bordercrossing/$BORDER_CROSSING_ID/departure" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"departureDate\":\"$(date -u +'%Y-%m-%d')\"}")
require_api_success "Shipment departure recorded at border" "$BORDER_DEPARTURE"

BORDER_CROSS=$(curl -s -X POST "$API_BASE/bordercrossing/$BORDER_CROSSING_ID/crossing" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"crossingDate\":\"$(date -u +'%Y-%m-%d')\",\"borderCustomsOfficer\":\"E2E Djibouti Border Officer\",\"borderClearanceRef\":\"DJI-E2E-$TIMESTAMP\",\"borderStampURL\":\"https://local.invalid/stamps/E2E-$TIMESTAMP\"}")
require_api_success "Foreign border crossing recorded" "$BORDER_CROSS"

BORDER_LOCATION=$(curl -s -X POST "$API_BASE/bordercrossing/$BORDER_CROSSING_ID/location" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"location":"Djibouti Port","checkpoint":"E2E Port Gate"}')
require_api_success "Border transit checkpoint recorded" "$BORDER_LOCATION"

BORDER_ARRIVAL=$(curl -s -X POST "$API_BASE/bordercrossing/$BORDER_CROSSING_ID/arrival" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"arrivalDate\":\"$(date -u +'%Y-%m-%d')\",\"arrivalLocation\":\"Hamburg, Germany\"}")
require_api_success "Shipment arrival recorded at destination" "$BORDER_ARRIVAL"

BORDER_FINAL_CLEAR=$(curl -s -X POST "$API_BASE/bordercrossing/$BORDER_CROSSING_ID/clear" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"clearanceOfficer\":\"customs_admin\",\"certificateNumber\":\"FINAL-CROSS-E2E-$TIMESTAMP\"}")
require_api_success "Border crossing closed after arrival" "$BORDER_FINAL_CLEAR"

BORDER_READ=$(curl -s "$API_BASE/bordercrossing/$BORDER_CROSSING_ID" \
  -H "Authorization: Bearer $CUSTOMS_TOKEN")
if ! echo "$BORDER_READ" | jq -e '(.data.status // .status | ascii_upcase) == "CLEARED"' > /dev/null 2>&1; then
    echo "$BORDER_READ" | jq '.' 2>/dev/null || echo "$BORDER_READ"
    print_error "Border crossing did not reach final CLEARED state"
fi
print_success "Border crossing read back in final CLEARED state"

# ============================================================================
# STAGE 11: SHIPPING LIFECYCLE
# ============================================================================
print_header "STAGE 11: SHIPPING LIFECYCLE (9 CHAIN STEPS)"

shipping_chain_step() {
    local label="$1"
  local method="$2"
    local path="$3"
    local body="$4"
    print_step "$label"
    local resp
    if [ "$method" = "POST" ]; then
        resp=$(curl -s -X POST "$API_BASE$path" -H "Authorization: Bearer $SHIPPING_TOKEN" -H "Content-Type: application/json" -d "$body")
    else
        resp=$(curl -s -X "$method" "$API_BASE$path" -H "Authorization: Bearer $SHIPPING_TOKEN" -H "Content-Type: application/json" -d "$body")
    fi
    if echo "$resp" | jq -e '.success' > /dev/null 2>&1; then
        print_success "$label"
    else
        echo "$resp" | jq '.' 2>/dev/null || echo "$resp"
        print_error "$label failed"
    fi
}

shipping_chain_step "1. Book freight (CUSTOMS_CLEARED → FREIGHT_BOOKED)" POST "/shipments/$SHIPMENT_ID/book-freight" "{
  \"freightForwarder\": \"Ethiopian Shipping Lines\",
  \"transportMode\": \"SEA\",
  \"vesselName\": \"MV Yirgacheffe Star\",
  \"containerNumber\": \"MSKU${TIMESTAMP}\",
  \"estimatedDepartureDate\": \"2026-12-15T00:00:00.000Z\",
  \"estimatedArrivalDate\": \"2027-01-20T00:00:00.000Z\",
  \"portOfLoading\": \"Djibouti\",
  \"portOfDischarge\": \"Hamburg\"
}"
shipping_chain_step "2. Start land transport" POST "/shipments/$SHIPMENT_ID/land-transport/start" "{
  \"transportCompany\": \"Ethio-Djibouti Transport\",
  \"truckPlateNumber\": \"AA-3-${TIMESTAMP: -4}\",
  \"driverName\": \"Tesfaye Bekele\",
  \"sealNumber\": \"SEAL-LAND-${TIMESTAMP}\"
}"
shipping_chain_step "3. Arrive at port" POST "/shipments/$SHIPMENT_ID/port/arrive" "{\"notes\":\"Arrived Djibouti Port\"}"
shipping_chain_step "4. Stuff container" POST "/shipments/$SHIPMENT_ID/container/stuff" "{
  \"containerNumber\": \"MSKU${TIMESTAMP}\",
  \"containerType\": \"DRY\",
  \"sealNumber\": \"SEAL-STUFF-${TIMESTAMP}\",
  \"stuffedBy\": \"Port Authority\",
  \"location\": \"Djibouti Port\"
}"
shipping_chain_step "5. Load on vessel" POST "/shipments/$SHIPMENT_ID/vessel/load" "{
  \"vesselName\": \"MV Yirgacheffe Star\",
  \"voyageNumber\": \"VY-${TIMESTAMP}\",
  \"notes\": \"Loaded for Hamburg\"
}"
shipping_chain_step "6. Vessel departure" POST "/shipments/$SHIPMENT_ID/vessel/depart" "{
  \"vesselName\": \"MV Yirgacheffe Star\",
  \"voyageNumber\": \"VY-${TIMESTAMP}\",
  \"notes\": \"Departed Djibouti\"
}"
shipping_chain_step "7. In transit" POST "/shipments/$SHIPMENT_ID/in-transit/update" "{\"trackingNumber\":\"TRACK-${TIMESTAMP}\"}"
shipping_chain_step "8. Arrive at destination" POST "/shipments/$SHIPMENT_ID/destination/arrive" "{\"notes\":\"Arrived Hamburg\"}"
shipping_chain_step "9. Complete delivery" POST "/shipments/$SHIPMENT_ID/delivery/complete" "{\"deliveryNotes\":\"E2E delivery complete at Hamburg Coffee Terminal\"}"

print_step "10. Courier dispatch, tracking update, and document receipt..."
COURIER_SEND=$(curl -s -X POST "$API_BASE/courier/$SHIPMENT_ID/send" \
  -H "Authorization: Bearer $SHIPPING_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"courierCompany\":\"E2E Document Courier\",
    \"trackingNumber\":\"COURIER-E2E-$TIMESTAMP\",
    \"documents\":[\"$BL_DOC_ID\",\"$INV_DOC_ID\",\"$COO_DOC_ID\"],
    \"recipient\":\"Global Coffee Importers LLC\",
    \"recipientAddress\":\"Hamburg, Germany\"
  }")
require_api_success "Export documents dispatched by courier" "$COURIER_SEND"

COURIER_UPDATE=$(curl -s -X PUT "$API_BASE/courier/$SHIPMENT_ID/update-status" \
  -H "Authorization: Bearer $SHIPPING_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"status\":\"IN_TRANSIT\",\"location\":\"E2E Addis Ababa dispatch center\",\"notes\":\"Courier tracking smoke test\"}")
require_api_success "Courier tracking update recorded" "$COURIER_UPDATE"

COURIER_RECEIVE=$(curl -s -X POST "$API_BASE/courier/$SHIPMENT_ID/receive" \
  -H "Authorization: Bearer $SHIPPING_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"receivedDate\":\"$(date -u +'%Y-%m-%d')\",\"receivedBy\":\"E2E Buyer Representative\",\"condition\":\"GOOD\",\"notes\":\"Original export documents received\"}")
require_api_success "Buyer receipt of courier documents confirmed" "$COURIER_RECEIVE"

COURIER_STATUS=$(curl -s "$API_BASE/courier/$SHIPMENT_ID/status" \
  -H "Authorization: Bearer $SHIPPING_TOKEN")
if ! echo "$COURIER_STATUS" | jq -e --arg tracking "COURIER-E2E-$TIMESTAMP" '.success == true and .data.status == "DELIVERED" and .data.trackingNumber == $tracking' > /dev/null 2>&1; then
    echo "$COURIER_STATUS" | jq '.' 2>/dev/null || echo "$COURIER_STATUS"
    print_error "Courier status did not reconcile to delivered"
fi
print_success "Courier record reconciled to delivered"

print_step "11. Filing an insurance claim against the canonical shipment after delivery..."
INSURANCE_CLAIM=$(curl -s -X POST "$API_BASE/insurance/$INSURANCE_POLICY_NUMBER/claim" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"claimAmount\":1000,\"claimReason\":\"E2E delivered-shipment claim verification\",\"incidentDate\":\"$(date -u +'%Y-%m-%d')\",\"supportingDocuments\":[]}")
require_api_success "E2E insurance claim recorded before contract closure" "$INSURANCE_CLAIM"

INSURANCE_CLAIM_READ=$(curl -s "$API_BASE/insurance/$INSURANCE_POLICY_NUMBER" \
  -H "Authorization: Bearer $EXPORTER_TOKEN")
if ! echo "$INSURANCE_CLAIM_READ" | jq -e '.success == true and (.data.status | ascii_upcase) == "CLAIMED"' > /dev/null 2>&1; then
    echo "$INSURANCE_CLAIM_READ" | jq '.' 2>/dev/null || echo "$INSURANCE_CLAIM_READ"
    print_error "Insurance claim status did not persist before contract closure"
fi
print_success "Insurance claim recorded against the delivered canonical shipment"

# ============================================================================
# STAGE 12: PAYMENT LIFECYCLE WITH DOCUMENT WORKFLOW
# ============================================================================
print_header "STAGE 12: PAYMENT LIFECYCLE WITH DOCUMENT WORKFLOW"

MT103_FROM_RELEASE=""

print_step "1. Exporter initiates canonical shipment payment (PAY-<shipment>)..."
PAYMENT_RESPONSE=$(curl -s -X POST "$API_BASE/payments/initiate" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"paymentID\": \"$PAYMENT_ID\",
    \"shipmentID\": \"$SHIPMENT_ID\",
    \"contractID\": \"$CONTRACT_ID\",
    \"exporterID\": \"$EXPORTER_ID\",
    \"lcID\": \"$LC_NUMBER\",
    \"amount\": $PAYMENT_AMOUNT,
    \"currency\": \"USD\",
    \"receivingBank\": \"Commercial Bank of Ethiopia\",
    \"receivingBankBIC\": \"CBETETAA\",
    \"beneficiaryName\": \"$COMPANY_NAME\",
    \"beneficiaryAccount\": \"$BANK_ACCOUNT_NUMBER\",
    \"paymentMethod\": \"LC\"
  }")
if echo "$PAYMENT_RESPONSE" | jq -e '.success' > /dev/null 2>&1; then
    print_success "Payment initiated: $PAYMENT_ID"
else
    print_error "Exporter payment initiation failed"
    echo "$PAYMENT_RESPONSE" | jq '.'
    exit 1
fi

print_step "2. Exporter submits payment document bundle..."
PAYMENT_DOCS_JSON=$(jq -nc \
  --arg bl "$BL_DOC_ID" --arg inv "$INV_DOC_ID" --arg coo "$COO_DOC_ID" \
  --arg pack "$PACK_DOC_ID" --arg ins "$INS_DOC_ID" --arg phyto "$PHYTO_DOC_ID" \
  --arg inspCert "${INSPECTION_CERT_NO:-}" --arg permit "$EXPORT_PERMIT_NO" --arg customs "$CUSTOMS_ID" \
  '{documents: [$bl, $inv, $coo, $pack, $ins, $phyto, $inspCert, $permit, $customs] | map(select(length > 0))}')
DOC_SUBMIT=$(curl -s -X POST "$API_BASE/payments/$PAYMENT_ID/documents" \
  -H "Authorization: Bearer $EXPORTER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "$PAYMENT_DOCS_JSON")
if echo "$DOC_SUBMIT" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "Documents submitted on ledger"
else
    print_error "Document submission failed"
    echo "$DOC_SUBMIT" | jq '.'
    exit 1
fi

print_step "3. Bank verifies payment documents..."
ensure_exporter_fee_paid "BANK_DOCUMENT_EXAMINATION" "$PAYMENT_ID"
PAYMENT_VERIFY=$(curl -s -X POST "$API_BASE/payments/$PAYMENT_ID/verify" \
  -H "Authorization: Bearer $BANK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"verifiedBy":"bank_admin","comments":"E2E bank review of shipment-linked documents"}')
if echo "$PAYMENT_VERIFY" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "Payment verified"
else
    echo "$PAYMENT_VERIFY" | jq '.'
    print_error "Payment verification failed"
fi

print_step "4. Bank reconciles verified payment (LC → UTILIZED)..."
LC_UTILIZE=$(curl -s -X POST "$API_BASE/banking/lc/$LC_NUMBER/reconcile-verified-payment" \
  -H "Authorization: Bearer $BANK_CHECKER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"paymentID\":\"$PAYMENT_ID\"}")
if echo "$LC_UTILIZE" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "LC marked UTILIZED after verified-payment reconciliation"
else
    print_error "Verified payment reconciliation failed"
    echo "$LC_UTILIZE" | jq '.'
    exit 1
fi

print_step "5. Bank releases verified exporter payment (LC → PAYMENT_RELEASED)..."
LC_RELEASE=$(curl -s -X POST "$API_BASE/banking/lc/$LC_NUMBER/release-payment" \
  -H "Authorization: Bearer $BANK_APPROVER_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"paymentID\": \"$PAYMENT_ID\",
    \"amount\": $PAYMENT_AMOUNT,
    \"currency\": \"USD\"
  }")
if echo "$LC_RELEASE" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "Payment released for LC $LC_NUMBER"
    MT103_FROM_RELEASE=$(echo "$LC_RELEASE" | jq -r '.swiftMessageID // .data.swiftMessageID // empty')
    SWIFT_REF_FOR_PAY=$(echo "$LC_RELEASE" | jq -r '.swiftReference // .data.swiftReference // empty')
    if [ -n "$MT103_FROM_RELEASE" ]; then
        MT103_ID="$MT103_FROM_RELEASE"
    fi
    if [ -n "$SWIFT_REF_FOR_PAY" ]; then
        SWIFT_REF_PAY="${SWIFT_REF_FOR_PAY}"
    else
        SWIFT_REF_PAY="${SWIFT_REF}-PAY"
    fi
else
    print_error "Bank payment release failed"
    echo "$LC_RELEASE" | jq '.'
    exit 1
fi

SWIFT_REF_PAY="${SWIFT_REF_PAY:-${SWIFT_REF}-PAY}"

print_step "6. Linked MT103 (create if needed, process, settle)..."
if [ -z "$MT103_FROM_RELEASE" ]; then
    SWIFT_MT103=$(curl -s -X POST "$API_BASE/swift/messages/mt103" \
      -H "Authorization: Bearer $BANK_TOKEN" \
      -H "Content-Type: application/json" \
      -d "{
        \"messageID\": \"$MT103_ID\",
        \"swiftReference\": \"${SWIFT_REF_PAY}\",
        \"senderBIC\": \"DEUTDEFF\",
        \"receiverBIC\": \"CBETETAA\",
        \"paymentID\": \"$PAYMENT_ID\",
        \"orderingCustomer\": \"Global Coffee Importers LLC\",
        \"beneficiary\": \"$COMPANY_NAME\",
        \"beneficiaryAccount\": \"$BANK_ACCOUNT_NUMBER\",
        \"amount\": $PAYMENT_AMOUNT,
        \"currency\": \"USD\"
      }")
    if ! echo "$SWIFT_MT103" | jq -e '.success' > /dev/null 2>&1; then
        print_error "MT103 creation failed"
        echo "$SWIFT_MT103" | jq '.'
        exit 1
    fi
    print_success "MT103 created: $MT103_ID"
else
    print_success "Using MT103 from release: $MT103_ID"
fi

for swift_step in approve send receive process; do
    swift_mt103_advance "$swift_step" "$MT103_ID"
done

SWIFT_SETTLE=$(curl -s -X POST "$API_BASE/swift/messages/$MT103_ID/settle" \
  -H "Authorization: Bearer $BANK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}')
if echo "$SWIFT_SETTLE" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "MT103 settled"
else
    print_error "MT103 settlement failed"
    echo "$SWIFT_SETTLE" | jq '.'
    exit 1
fi

print_step "7. Settling canonical payment on ledger (with SWIFT + NBE retention)..."
cat > "$SETTLE_PAYMENT_FILE" <<EOF
{
  "exchangeRate": ${NBE_EXCHANGE_RATE},
  "retentionRate": 40,
  "payingBank": "Deutsche Bank AG",
  "payingBankBIC": "DEUTDEFF",
  "swiftReference": "${SWIFT_REF_PAY}",
  "nbeApprovalRef": "NBE-ALLOC-${TIMESTAMP}"
}
EOF

PAYMENT_SETTLE=$(curl -s -X POST "$API_BASE/payments/$PAYMENT_ID/settle" \
  -H "Authorization: Bearer $BANK_TOKEN" \
  -H "Content-Type: application/json" \
  -d @"$SETTLE_PAYMENT_FILE")

if echo "$PAYMENT_SETTLE" | jq -e '.success // .data.success' > /dev/null 2>&1; then
    print_success "Payment settled"
else
    print_error "Payment settlement failed"
    echo "$PAYMENT_SETTLE" | jq '.'
    exit 1
fi

# ============================================================================
# STAGE 13: NBE PROCEEDS, FOREX REPATRIATION, AND ECTA CONTRACT CLOSURE
# ============================================================================
print_header "STAGE 13: POST-SETTLEMENT AND POST-DELIVERY CLOSURE"

RETENTION_AMOUNT=$(awk -v amount="$PAYMENT_AMOUNT" 'BEGIN { printf "%.2f", amount * 0.40 }')
RELEASE_AMOUNT=$(awk -v amount="$PAYMENT_AMOUNT" 'BEGIN { printf "%.2f", amount * 0.60 }')
RETENTION_AMOUNT_BIRR=$(awk -v amount="$RETENTION_AMOUNT" -v rate="$NBE_EXCHANGE_RATE" 'BEGIN { printf "%.2f", amount * rate }')

print_step "1. NBE confirms the bank-settled payment..."
NBE_CONFIRM=$(curl -s -X PUT "$API_BASE/payments/$PAYMENT_ID/confirm" \
  -H "Authorization: Bearer $NBE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"confirmedBy":"nbe_admin","confirmationType":"NBE_APPROVAL","remarks":"E2E settlement confirmation"}')
if echo "$NBE_CONFIRM" | jq -e '.success == true' > /dev/null 2>&1; then
    print_success "NBE confirmed payment settlement"
else
    print_error "NBE payment confirmation failed"
    echo "$NBE_CONFIRM" | jq '.'
    exit 1
fi

print_step "2. NBE releases the non-retained exporter proceeds..."
NBE_RELEASE=$(curl -s -X POST "$API_BASE/payments/$PAYMENT_ID/release" \
  -H "Authorization: Bearer $NBE_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"exporterID\": \"$EXPORTER_ID\",
    \"amount\": $PAYMENT_AMOUNT,
    \"releaseDate\": \"$(date -u +'%Y-%m-%dT%H:%M:%SZ')\"
  }")
if echo "$NBE_RELEASE" | jq -e '.success == true' > /dev/null 2>&1; then
    print_success "NBE released $RELEASE_AMOUNT USD (60%) to the exporter"
else
    print_error "NBE proceeds release failed"
    echo "$NBE_RELEASE" | jq '.'
    exit 1
fi

print_step "3. NBE converts the retained policy share to ETB..."
RETENTION_CONVERT=$(curl -s -X POST "$API_BASE/payments/$PAYMENT_ID/convert-retention" \
  -H "Authorization: Bearer $NBE_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"exchangeRate\": $NBE_EXCHANGE_RATE,
    \"amountBirr\": $RETENTION_AMOUNT_BIRR,
    \"convertedBy\": \"nbe_admin\",
    \"conversionRef\": \"E2E-CONVERT-$PAYMENT_ID\",
    \"conversionDate\": \"$(date -u +'%Y-%m-%d')\"
  }")
if echo "$RETENTION_CONVERT" | jq -e '.success == true' > /dev/null 2>&1; then
    print_success "NBE converted $RETENTION_AMOUNT USD (40%) to $RETENTION_AMOUNT_BIRR ETB"
else
    print_error "NBE retention conversion failed"
    echo "$RETENTION_CONVERT" | jq '.'
    exit 1
fi

print_step "4. NBE records export-proceeds repatriation..."
NBE_REPATRIATION=$(curl -s -X POST "$API_BASE/payments/$PAYMENT_ID/forex-repatriation" \
  -H "Authorization: Bearer $NBE_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"repatriationAmount\": $RELEASE_AMOUNT,
    \"repatriationCurrency\": \"USD\",
    \"exchangeRate\": $NBE_EXCHANGE_RATE,
    \"swiftReference\": \"E2E-REMIT-$PAYMENT_ID\",
    \"nbeApprovalRef\": \"E2E-NBE-REMIT-$PAYMENT_ID\"
  }")
if echo "$NBE_REPATRIATION" | jq -e '.success == true' > /dev/null 2>&1; then
    print_success "NBE recorded repatriation of $RELEASE_AMOUNT USD"
else
    print_error "NBE forex repatriation failed"
    echo "$NBE_REPATRIATION" | jq '.'
    exit 1
fi

print_step "5. Verifying post-delivery payment, LC, and repatriation milestones..."
POST_DELIVERY_STATUS=$(curl -s "$API_BASE/post-delivery/$SHIPMENT_ID/status" \
  -H "Authorization: Bearer $ECTA_TOKEN")
if echo "$POST_DELIVERY_STATUS" | jq -e '.success == true and .data.paymentReceived == true and .data.lcSettled == true and .data.forexRepatriated == true' > /dev/null 2>&1; then
    print_success "Payment, LC settlement, and forex repatriation milestones reconciled"
else
    print_error "Post-delivery milestones are incomplete"
    echo "$POST_DELIVERY_STATUS" | jq '.'
    exit 1
fi

print_step "6. ECTA records a passing final audit..."
ECTA_AUDIT=$(curl -s -X POST "$API_BASE/post-delivery/$SHIPMENT_ID/ecta-audit" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"auditResult":"PASSED","auditNotes":"E2E final audit after delivery, insurance claim, settlement and repatriation"}')
if echo "$ECTA_AUDIT" | jq -e '.success == true' > /dev/null 2>&1; then
    print_success "ECTA final audit passed"
else
    print_error "ECTA final audit failed"
    echo "$ECTA_AUDIT" | jq '.'
    exit 1
fi

print_step "7. ECTA closes the completed export contract..."
CONTRACT_CLOSE=$(curl -s -X POST "$API_BASE/post-delivery/$SHIPMENT_ID/close-contract" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}')
if echo "$CONTRACT_CLOSE" | jq -e '.success == true and .data.blockchainSynced == true' > /dev/null 2>&1; then
    print_success "Export contract closed on the ledger"
else
    print_error "Post-delivery contract closure failed"
    echo "$CONTRACT_CLOSE" | jq '.'
    exit 1
fi

FINAL_POST_DELIVERY_STATUS=$(curl -s "$API_BASE/post-delivery/$SHIPMENT_ID/status" \
  -H "Authorization: Bearer $ECTA_TOKEN")
if echo "$FINAL_POST_DELIVERY_STATUS" | jq -e '.success == true and .data.overallStatus == "COMPLETED" and .data.contractClosed == true and .data.ectaAuditResult == "PASSED"' > /dev/null 2>&1; then
    print_success "Post-delivery workflow completed"
else
    print_error "Final post-delivery status is incomplete"
    echo "$FINAL_POST_DELIVERY_STATUS" | jq '.'
    exit 1
fi

# ============================================================================
# SUPPLEMENTARY WORKFLOW: EXTENDED MODULE READS
# ============================================================================
print_header "SUPPLEMENTARY WORKFLOW: EXTENDED MODULE SMOKE TESTS"

read_smoke() {
    local path="$1"
    local token="$2"
    local label="$3"
    local response
    response=$(curl -s "$API_BASE$path" -H "Authorization: Bearer $token")
    require_api_success "$label" "$response"
}

read_smoke "/market" "$ECX_TOKEN" "Market overview read"
read_smoke "/market/prices" "$ECX_TOKEN" "Market prices read"
read_smoke "/market/trends" "$ECX_TOKEN" "Market trends read"
read_smoke "/ecx/market" "$ECX_TOKEN" "ECX market read"
read_smoke "/ecx/grading-standards" "$ECX_TOKEN" "ECX grading standards read"
read_smoke "/ecx/lots" "$ECX_TOKEN" "ECX lot inventory read"
read_smoke "/warehouse/inventory" "$ECX_TOKEN" "Warehouse inventory read"
read_smoke "/warehouse/receipts" "$ECX_TOKEN" "Warehouse receipts read"
read_smoke "/land-transport" "$SHIPPING_TOKEN" "Land transport list read"
read_smoke "/land-transport/$SHIPMENT_ID/status" "$SHIPPING_TOKEN" "Shipment land transport status read"
read_smoke "/bordercrossing" "$CUSTOMS_TOKEN" "Border crossing list read"
read_smoke "/certificates/phyto" "$ECTA_TOKEN" "Phytosanitary certificate list read"
read_smoke "/eudr/statements" "$ECTA_TOKEN" "EUDR statements read"

PERMITS_READ=$(curl -s "$API_BASE/permits/outstanding/all" \
  -H "Authorization: Bearer $BANK_TOKEN")
if ! echo "$PERMITS_READ" | jq -e 'type == "array"' > /dev/null 2>&1; then
    echo "$PERMITS_READ" | jq '.' 2>/dev/null || echo "$PERMITS_READ"
    print_error "Outstanding permits read did not return the documented array response"
fi
print_success "Outstanding export permits read ($(echo "$PERMITS_READ" | jq 'length') records)"

# ============================================================================
# FINAL SUMMARY
# ============================================================================
print_header "COMPREHENSIVE E2E TEST COMPLETE"

echo ""
echo -e "${BOLD}${CYAN}Test Coverage Summary:${NC}"
echo -e "${MAGENTA}═══════════════════════════════════════════════════════════${NC}"
echo ""
echo -e "${GREEN}✓${NC} Stage 1:  Individual public apply, docs, ECTA approve"
echo -e "${GREEN}✓${NC} Stage 2:  Reject → applicant resubmit → update → re-upload → approve"
echo -e "${GREEN}✓${NC} Stage 3:  Contracts (approve #1; reject/correct/supersede #2)"
echo -e "${GREEN}✓${NC} Stage 4:  Payment LC (approve, issue)"
echo -e "${GREEN}✓${NC} Stage 5:  Forex allocate + secondary LC amend"
echo -e "${GREEN}✓${NC} Stage 6:  SWIFT MT700 (create, approve, send, reject)"
echo -e "${GREEN}✓${NC} Stage 7:  Shipment with Document Management"
echo -e "${GREEN}✓${NC} Stage 8:  Document Signing Workflow"
echo -e "${GREEN}✓${NC} Stage 9:  Quality inspection and export permit"
echo -e "${GREEN}✓${NC} Stage 10: Customs clearance and auxiliary rejection"
echo -e "${GREEN}✓${NC} Stage 11: Shipping lifecycle (9 chain steps)"
echo -e "${GREEN}✓${NC} Stage 12: Payment with Document Workflow and bank settlement"
echo -e "${GREEN}✓${NC} Stage 13: NBE confirmation, proceeds release, retention conversion, repatriation, ECTA audit and contract closure"
echo -e "${GREEN}✓${NC} Extended: ECX lot intake, grading, contract assignment, release"
echo -e "${GREEN}✓${NC} Extended: EUDR submission and ECTA verification"
echo -e "${GREEN}✓${NC} Extended: Phytosanitary request, inspection, issuance and ledger read-back"
echo -e "${GREEN}✓${NC} Extended: Border inspection, exit, transit, arrival and final clearance"
echo -e "${GREEN}✓${NC} Extended: Courier dispatch, tracking, document receipt and status reconciliation"
echo -e "${GREEN}✓${NC} Extended: Isolated insurance policy registration, read-back and claim"
echo -e "${GREEN}✓${NC} Extended: Market, warehouse, logistics, permits and compliance read-only endpoints"
echo ""
echo -e "${BOLD}${CYAN}Workflows Tested:${NC}"
echo -e "${MAGENTA}═══════════════════════════════════════════════════════════${NC}"
echo -e "  → SWIFT message generation (MT700, MT103)"
echo -e "  → Exporter: apply, check-by-email, applicant login, upload, approve"
echo -e "  → Exporter: ECTA reject, resubmit (update), doc re-upload, re-approve"
echo -e "  → Contract: ECTA reject + exporter superseding correction"
echo -e "  → Document upload, /verify (approve & reject), re-upload, /sign APPROVE"
echo -e "  → LC amendment; bank payment document review in Stage 12"
echo -e "  → Rejection workflows (application, contract, document, customs, SWIFT)"
echo -e "  → Multiple buyers/contracts per exporter"
echo -e "  → Complete shipping lifecycle"
echo -e "  → Payment settlement with SWIFT, NBE proceeds/repatriation, and post-delivery contract closure"
echo -e "  → ECX lot, EUDR, phytosanitary, border crossing, courier and insurance workflows"
echo -e "  → Read-only market, warehouse, land-transport, permits and compliance endpoint checks"
echo ""
echo -e "${BOLD}${CYAN}Test Result:${NC}"
echo -e "${MAGENTA}═══════════════════════════════════════════════════════════${NC}"
echo -e "  ${GREEN}${BOLD}✓ All workflow stages completed${NC}"
echo ""

echo -e "${GREEN}${BOLD}🎉 COMPREHENSIVE E2E TEST COMPLETE!${NC}"
echo ""
