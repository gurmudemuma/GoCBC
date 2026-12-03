#!/bin/bash
# Focused test: individual exporter self-service (public apply → applicant docs → ECTA approve).
set -eo pipefail

API_BASE="${API_BASE:-http://localhost:3001/api/v1}"
export CECBS_E2E_TEST=1

TIMESTAMP=$(date +%s)
TIN_NUMBER=$(printf '%010d' $((TIMESTAMP % 10000000000)))
BANK_ACCOUNT_NUMBER=$(printf '1000%09d' $((TIMESTAMP % 1000000000)))
EXPORTER_ID="EXP-IND-${TIMESTAMP}"
LICENSE_NUM="ECTA_IND_${TIMESTAMP}"
EMAIL="individual-${TIMESTAMP}@e2e.test"

ECTA_TOKEN=$(curl -s -X POST "$API_BASE/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"ecta_admin","password":"password123"}' | jq -r '.token // .data.token // empty')
if [ -z "$ECTA_TOKEN" ]; then
  echo "ECTA login failed — start the API stack first"
  exit 1
fi

echo "== Capital below minimum (individual) =="
REJ=$(curl -s -o /tmp/ind-cap-rej.json -w "%{http_code}" -X POST "$API_BASE/exporters/exporter-applications" \
  -H "Content-Type: application/json" \
  -d "{
    \"companyName\": \"Low Capital Individual\",
    \"businessLicenseNumber\": \"BL-LOW-${TIMESTAMP}\",
    \"tinNumber\": \"$(printf '%010d' $(((TIMESTAMP + 1) % 10000000000)))\",
    \"email\": \"rej-${TIMESTAMP}@test.local\",
    \"phone\": \"+251911222333\",
    \"contactPerson\": \"A Applicant\",
    \"address\": \"Addis Ababa\",
    \"city\": \"Addis Ababa\",
    \"exporterType\": \"individual\",
    \"capitalRequirement\": 1,
    \"professionalTaster\": \"N/A\",
    \"bankName\": \"Commercial Bank of Ethiopia\",
    \"bankAccountNumber\": \"$BANK_ACCOUNT_NUMBER\"
  }")
if [ "$REJ" != "400" ] || ! jq -e '.error.code == "CAPITAL_BELOW_MINIMUM"' /tmp/ind-cap-rej.json > /dev/null 2>&1; then
  echo "FAIL: expected HTTP 400 CAPITAL_BELOW_MINIMUM, got HTTP $REJ"
  jq '.' /tmp/ind-cap-rej.json
  exit 1
fi

echo "== Public individual apply =="
APP_JSON=$(curl -s -X POST "$API_BASE/exporters/exporter-applications" \
  -H "Content-Type: application/json" \
  -d "{
    \"companyName\": \"Individual Exporter ${TIMESTAMP}\",
    \"businessLicenseNumber\": \"BL-${TIMESTAMP}\",
    \"tinNumber\": \"$TIN_NUMBER\",
    \"email\": \"$EMAIL\",
    \"phone\": \"+251911334455\",
    \"contactPerson\": \"Solo Exporter\",
    \"address\": \"Hawassa\",
    \"city\": \"Hawassa\",
    \"exporterType\": \"individual\",
    \"capitalRequirement\": 10000000,
    \"professionalTaster\": \"Solo Exporter\",
    \"bankName\": \"Commercial Bank of Ethiopia\",
    \"bankAccountNumber\": \"$BANK_ACCOUNT_NUMBER\",
    \"bankBranchName\": \"Main\"
  }")
APP_ID=$(echo "$APP_JSON" | jq -r '.data.applicationId')
USER=$(echo "$APP_JSON" | jq -r '.data.credentials.username')
PASS=$(echo "$APP_JSON" | jq -r '.data.credentials.tempPassword')
test -n "$APP_ID" && test -n "$USER" && test -n "$PASS"

echo "== Check by email =="
ENC_EMAIL=$(python3 -c "import urllib.parse; print(urllib.parse.quote('$EMAIL'))")
CHECK=$(curl -s "$API_BASE/exporters/exporter-applications/check/$ENC_EMAIL")
DB_ID=$(echo "$CHECK" | jq -r '.data.id')
test "$(echo "$CHECK" | jq -r '.data.status')" = "pending"

echo "== Applicant login + upload =="
TOKEN=$(curl -s -X POST "$API_BASE/auth/applicant/login" \
  -H "Content-Type: application/json" \
  -d "{\"username\":\"$USER\",\"password\":\"$PASS\"}" | jq -r '.data.token')
echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" | base64 -d > /tmp/ind_license.png
UP=$(curl -s -X POST "$API_BASE/documents/upload" \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@/tmp/ind_license.png" \
  -F "documentType=BUSINESS_LICENSE" \
  -F "entityType=EXPORTER_APPLICATION" \
  -F "entityId=$DB_ID")
test -n "$(echo "$UP" | jq -r '.data.documentId // .data.documentID // empty')"

echo "== ECTA approve =="
FUTURE=$(date -d "+2 years" +%Y-%m-%d 2>/dev/null || date -v +2y +%Y-%m-%d 2>/dev/null || echo "2028-12-31")
APR=$(curl -s -X POST "$API_BASE/exporters/exporter-applications/$APP_ID/approve" \
  -H "Authorization: Bearer $ECTA_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"exporterId\":\"$EXPORTER_ID\",\"ectaLicenseNumber\":\"$LICENSE_NUM\",\"licenseExpiryDate\":\"$FUTURE\",\"bankName\":\"Commercial Bank of Ethiopia\",\"bankAccountNumber\":\"$BANK_ACCOUNT_NUMBER\"}")
test -n "$(echo "$APR" | jq -r '.data.exporterId // empty')"

echo "PASS: individual exporter application workflow ($APP_ID → $EXPORTER_ID)"