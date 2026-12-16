#!/bin/bash
# Set initial NBE exchange rate and retention policy
# This needs to be done once so banks can allocate forex
#
# IDEMPOTENT: before posting anything, the script GETs
# the currently active rate / policy from the ledger and SKIPS the POST when
# the active values already equal the targets below. A second run therefore
# creates zero new rows. This is the only correct shape here because there
# is NO upsert endpoint: POST /forex/exchange-rate and POST /forex/retention-
# policy are create-only, and the chaincode rejects a duplicate ID
# (SetExchangeRate / SetRetentionPolicy: "already exists", forex.go).
# A fresh timestamped ID is therefore used ONLY when a new row is genuinely
# needed (no active record, or the active values differ from the targets);
# re-using a fixed ID would fail with "already exists" on the update path.
#
# The USD buying and selling rates are never hard-coded. Supply the current,
# approved rates as NBE_USD_BUYING_RATE and NBE_USD_SELLING_RATE. The midpoint
# is calculated from those inputs. NBE's daily indicative rate is a reference
# weighted average, not a guaranteed transaction buy/sell quote; use the
# current NBE-approved or relevant bank quote for this ledger update.
#
# FAIL-LOUD: every curl is checked for transport failure AND for its HTTP
# status AND for the API's .success flag. A failed login, a failed POST, or
# a failed final verification exits non-zero. (The old script captured curl
# output in variables, which defeated `set -e`, and only echoed failures.)

set -euo pipefail

API_BASE="${API_BASE:-http://${API_HOST:-localhost}:${API_PORT:-3001}/api/v1}"
NBE_USERNAME="${NBE_USERNAME:-}"
NBE_PASSWORD="${NBE_PASSWORD:-}"

# Current approved rates supplied by the operator; do not replace them with
# a stale example or a single indicative rate treated as both buy and sell.
TARGET_CURRENCY="USD"
TARGET_BUYING="${NBE_USD_BUYING_RATE:-}"
TARGET_SELLING="${NBE_USD_SELLING_RATE:-}"
TARGET_COMMODITY="COFFEE"
TARGET_RETENTION="40"

command -v curl >/dev/null 2>&1 || { echo "❌ curl is required but not installed" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "❌ Node.js is required but not installed" >&2; exit 1; }

COOKIE_JAR="$(mktemp)" || { echo "❌ Could not create temporary cookie jar" >&2; exit 1; }
trap 'rm -f "$COOKIE_JAR"' EXIT

die() {
  echo "❌ $*" >&2
  exit 1
}

# Use the Node.js runtime already required by CECBS rather than making jq an
# undocumented prerequisite for forex initialization.
pretty_json() {
  printf '%s' "$1" | node -e '
    const fs = require("fs");
    const text = fs.readFileSync(0, "utf8");
    try { process.stdout.write(JSON.stringify(JSON.parse(text), null, 2)); }
    catch { process.stdout.write(text); }
  '
}

json_field() {
  local json="$1"
  shift
  printf '%s' "$json" | node -e '
    const fs = require("fs");
    let value;
    try { value = JSON.parse(fs.readFileSync(0, "utf8")); }
    catch { process.exit(0); }
    for (const path of process.argv.slice(1)) {
      let current = value;
      for (const key of path.split(".")) current = current?.[key];
      if (current !== undefined && current !== null && current !== "") {
        value = current;
        break;
      }
    }
    if (value !== undefined && value !== null && typeof value !== "object") process.stdout.write(String(value));
  ' "$@"
}

rate_fields_match() {
  local json="$1"
  printf '%s' "$json" | node -e '
    const fs = require("fs");
    const targetBuying = Number(process.argv[1]);
    const targetSelling = Number(process.argv[2]);
    try {
      const data = JSON.parse(fs.readFileSync(0, "utf8")).data || {};
      process.exit(Number(data.buyingRate) === targetBuying && Number(data.sellingRate) === targetSelling ? 0 : 1);
    } catch { process.exit(1); }
  ' "$TARGET_BUYING" "$TARGET_SELLING"
}

mid_field_matches() {
  local json="$1"
  printf '%s' "$json" | node -e '
    const fs = require("fs");
    const expected = Number(process.argv[1]);
    try {
      const data = JSON.parse(fs.readFileSync(0, "utf8")).data || {};
      const actual = Number(data.midRate ?? data.MidRate);
      process.exit(Number.isFinite(actual) && Math.abs(actual - expected) <= 0.000001 ? 0 : 1);
    } catch { process.exit(1); }
  ' "$TARGET_MID"
}

policy_field_matches() {
  local json="$1"
  printf '%s' "$json" | node -e '
    const fs = require("fs");
    const expected = Number(process.argv[1]);
    try {
      const data = JSON.parse(fs.readFileSync(0, "utf8")).data || {};
      const actual = Number(data.retentionRate ?? data.RetentionRate);
      process.exit(actual === expected ? 0 : 1);
    } catch { process.exit(1); }
  ' "$TARGET_RETENTION"
}

if [ -z "$TARGET_BUYING" ] || [ -z "$TARGET_SELLING" ]; then
  die "Set NBE_USD_BUYING_RATE and NBE_USD_SELLING_RATE to current approved USD buy/sell rates before running this script; no exchange rate was posted."
fi
if ! node -e 'const b=Number(process.argv[1]),s=Number(process.argv[2]);process.exit(Number.isFinite(b)&&Number.isFinite(s)&&b>0&&s>0&&b<=s?0:1)' \
    "$TARGET_BUYING" "$TARGET_SELLING" >/dev/null 2>&1; then
  die "USD rates must be positive numbers, with selling rate greater than or equal to buying rate; no exchange rate was posted."
fi
TARGET_MID="$(node -e 'process.stdout.write(String((Number(process.argv[1])+Number(process.argv[2]))/2))' "$TARGET_BUYING" "$TARGET_SELLING")"

# api_call <METHOD> <URL> [JSON_BODY]
# On success sets API_CODE (HTTP status) and API_BODY (response body) and
# returns 0. On a curl transport failure it dies immediately (non-zero exit,
# never a silent empty body). HTTP status is left for the caller to check so
# a 404 can mean "no active record yet" instead of a fatal error.
API_CODE=""
API_BODY=""
api_call() {
  local method="$1" url="$2" body="${3:-}"
  local tmpfile http_code curl_rc
  tmpfile="$(mktemp)" || die "could not create temp file"
  if [ -n "$body" ]; then
    curl --noproxy '*' -sS -o "$tmpfile" -w "%{http_code}" -X "$method" "$url" \
      -b "$COOKIE_JAR" -c "$COOKIE_JAR" \
      -H "Authorization: Bearer ${TOKEN:-}" \
      -H "Content-Type: application/json" \
      -d "$body" > "$tmpfile.code" 2>"$tmpfile.err" || curl_rc=$?
  else
    curl --noproxy '*' -sS -o "$tmpfile" -w "%{http_code}" -X "$method" "$url" \
      -b "$COOKIE_JAR" -c "$COOKIE_JAR" \
      -H "Authorization: Bearer ${TOKEN:-}" > "$tmpfile.code" 2>"$tmpfile.err" || curl_rc=$?
  fi
  curl_rc="${curl_rc:-0}"
  http_code="$(cat "$tmpfile.code")"
  API_CODE="$http_code"
  API_BODY="$(cat "$tmpfile")"
  rm -f "$tmpfile" "$tmpfile.code" "$tmpfile.err"
  if [ "$curl_rc" -ne 0 ]; then
    die "curl failed (exit $curl_rc) for $method $url — is the API up at $API_BASE?"
  fi
  if [ -z "$http_code" ]; then
    die "no HTTP status received for $method $url"
  fi
}

# require_success <what> — dies unless the last api_call was HTTP 2xx with
# .success == true. Prints the raw response body so the failure is visible.
require_success() {
  local what="$1"
  case "$API_CODE" in
    2*) ;;
    *) pretty_json "$API_BODY"; die "$what failed: HTTP $API_CODE";;
  esac
  if [ "$(json_field "$API_BODY" success)" != "true" ]; then
    pretty_json "$API_BODY"
    die "$what failed: API returned success=false (HTTP $API_CODE)"
  fi
}

# rate_matches_target <response-body> — 0 when the active rates match inputs.
rate_matches_target() {
  rate_fields_match "$1"
}

mid_matches_target() {
  mid_field_matches "$1"
}

# policy_matches_target <response-body> — 0 when .data.retentionRate is 40.
policy_matches_target() {
  policy_field_matches "$1"
}

echo ""
echo "🔐 Logging in as NBE Admin..."

if { [ -z "$NBE_USERNAME" ] || [ -z "$NBE_PASSWORD" ]; } && [ ! -t 0 ]; then
  die "Set NBE_USERNAME and NBE_PASSWORD for non-interactive runs; no built-in credentials are used."
fi
if [ -z "$NBE_USERNAME" ]; then
  read -r -p "NBE username: " NBE_USERNAME || die "Could not read NBE username."
fi
if [ -z "$NBE_PASSWORD" ]; then
  read -r -s -p "NBE password: " NBE_PASSWORD || die "Could not read NBE password."
  printf '\n'
fi
if [ -z "$NBE_USERNAME" ] || [ -z "$NBE_PASSWORD" ]; then
  die "NBE username and password are required; no login was attempted."
fi

# Login supports both legacy bearer-token mode and HttpOnly cookie mode.
login_body="$(mktemp)" || die "could not create temp file"
login_code_file="$(mktemp)" || die "could not create temp file"
if ! curl --noproxy '*' -sS -o "$login_body" -w "%{http_code}" -X POST "$API_BASE/auth/login" \
    -c "$COOKIE_JAR" \
    -H "Content-Type: application/json" \
    -d "{\"username\":\"$NBE_USERNAME\",\"password\":\"$NBE_PASSWORD\"}" \
    > "$login_code_file" 2>"$login_body.err"; then
  rm -f "$login_body" "$login_code_file" "$login_body.err"
  die "login request failed (curl error) — is the API up at $API_BASE?"
fi
login_code="$(cat "$login_code_file")"
login_response="$(cat "$login_body")"
rm -f "$login_body" "$login_code_file" "$login_body.err"
if [ "$login_code" != "200" ]; then
  pretty_json "$login_response"
  die "NBE login failed: HTTP $login_code"
fi
TOKEN="$(json_field "$login_response" data.token token)"
COOKIE_AUTH="$(json_field "$login_response" data.cookieAuth cookieAuth)"
if { [ -z "$TOKEN" ] || [ "$TOKEN" = "null" ]; } && [ "$COOKIE_AUTH" != "true" ]; then
  pretty_json "$login_response"
  die "NBE login failed: response contained neither a bearer token nor cookieAuth=true (HTTP $login_code)"
fi
if [ "$COOKIE_AUTH" = "true" ] && [ ! -s "$COOKIE_JAR" ]; then
  pretty_json "$login_response"
  die "NBE cookie login failed: server reported cookieAuth=true but did not set a cookie"
fi

echo "✅ NBE login successful"

# --- USD exchange rate: skip when the active ledger rate already matches ---
echo ""
echo "💱 Checking USD exchange rate..."
api_call GET "$API_BASE/forex/rates/USD/current"
case "$API_CODE" in
  200)
    if [ "$(json_field "$API_BODY" success)" != "true" ]; then
      pretty_json "$API_BODY"
      die "could not read current USD rate: API returned success=false (HTTP 200)"
    fi
    if rate_matches_target "$API_BODY"; then
      echo "✅ Exchange rate already set: USD buying $TARGET_BUYING / selling $TARGET_SELLING (mid $TARGET_MID) — skipping, no new row created"
      echo "   Rate ID: $(json_field "$API_BODY" data.rateId data.RateID)"
    else
      echo "ℹ️  Active USD rate differs from target (buying $(json_field "$API_BODY" data.buyingRate), selling $(json_field "$API_BODY" data.sellingRate)) — posting the target rate (old row is superseded on-ledger)"
      rate_id="RATE-USD-$(date +%s)"
      api_call POST "$API_BASE/forex/exchange-rate" "{
        \"rateID\": \"$rate_id\",
        \"currency\": \"$TARGET_CURRENCY\",
        \"buyingRate\": \"$TARGET_BUYING\",
        \"sellingRate\": \"$TARGET_SELLING\",
        \"setBy\": \"$NBE_USERNAME\",
        \"justification\": \"Initial system configuration - Official NBE rate\"
      }"
      require_success "Setting exchange rate"
      echo "✅ Exchange rate set successfully"
      echo "   Rate ID: $rate_id"
      echo "   USD Buying: $TARGET_BUYING ETB"
      echo "   USD Selling: $TARGET_SELLING ETB"
      echo "   Mid Rate: $TARGET_MID ETB"
    fi
    ;;
  404)
    echo "ℹ️  No active USD rate on the ledger — posting the initial rate"
    rate_id="RATE-USD-$(date +%s)"
    api_call POST "$API_BASE/forex/exchange-rate" "{
      \"rateID\": \"$rate_id\",
      \"currency\": \"$TARGET_CURRENCY\",
      \"buyingRate\": \"$TARGET_BUYING\",
      \"sellingRate\": \"$TARGET_SELLING\",
      \"setBy\": \"$NBE_USERNAME\",
      \"justification\": \"Initial system configuration - Official NBE rate\"
    }"
    require_success "Setting exchange rate"
    echo "✅ Exchange rate set successfully"
    echo "   Rate ID: $rate_id"
    echo "   USD Buying: $TARGET_BUYING ETB"
    echo "   USD Selling: $TARGET_SELLING ETB"
    echo "   Mid Rate: $TARGET_MID ETB"
    ;;
  *)
    pretty_json "$API_BODY"
    die "could not read current USD rate: HTTP $API_CODE"
    ;;
esac

# --- COFFEE retention policy: skip when the active policy already matches ---
echo ""
echo "📋 Checking COFFEE retention policy..."
api_call GET "$API_BASE/forex/retention-policy/$TARGET_COMMODITY"
case "$API_CODE" in
  200)
    if [ "$(json_field "$API_BODY" success)" != "true" ]; then
      pretty_json "$API_BODY"
      die "could not read current COFFEE retention policy: API returned success=false (HTTP 200)"
    fi
    if policy_matches_target "$API_BODY"; then
      echo "✅ Retention policy already set: COFFEE $TARGET_RETENTION% retention — skipping, no new row created"
      echo "   Policy ID: $(json_field "$API_BODY" data.policyId data.PolicyID)"
    else
      echo "ℹ️  Active COFFEE policy differs from target (retention $(json_field "$API_BODY" data.retentionRate)%) — posting the target policy (old row is deactivated on-ledger)"
      policy_id="POLICY-COFFEE-$(date +%s)"
      api_call POST "$API_BASE/forex/retention-policy" "{
        \"policyID\": \"$policy_id\",
        \"commodityType\": \"$TARGET_COMMODITY\",
        \"retentionRate\": $TARGET_RETENTION,
        \"setBy\": \"$NBE_USERNAME\",
        \"justification\": \"Initial system configuration - NBE coffee export retention policy\"
      }"
      require_success "Setting retention policy"
      echo "✅ Retention policy set successfully"
      echo "   Policy ID: $policy_id"
      echo "   Commodity: COFFEE"
      echo "   Retention Rate: $TARGET_RETENTION% USD retained"
      echo "   Conversion: 60% converted to ETB"
    fi
    ;;
  404)
    echo "ℹ️  No active COFFEE retention policy on the ledger — posting the initial policy"
    policy_id="POLICY-COFFEE-$(date +%s)"
    api_call POST "$API_BASE/forex/retention-policy" "{
      \"policyID\": \"$policy_id\",
      \"commodityType\": \"$TARGET_COMMODITY\",
      \"retentionRate\": $TARGET_RETENTION,
      \"setBy\": \"$NBE_USERNAME\",
      \"justification\": \"Initial system configuration - NBE coffee export retention policy\"
    }"
    require_success "Setting retention policy"
    echo "✅ Retention policy set successfully"
    echo "   Policy ID: $policy_id"
    echo "   Commodity: COFFEE"
    echo "   Retention Rate: $TARGET_RETENTION% USD retained"
    echo "   Conversion: 60% converted to ETB"
    ;;
  *)
    pretty_json "$API_BODY"
    die "could not read current COFFEE retention policy: HTTP $API_CODE"
    ;;
esac

# --- Verify the final state by reading it back; any mismatch is fatal ---
echo ""
echo "🔍 Verifying NBE data..."

api_call GET "$API_BASE/forex/rates/USD/current"
require_success "Verifying exchange rate"
if ! rate_matches_target "$API_BODY"; then
  pretty_json "$API_BODY"
  die "exchange rate verification failed: active USD rate is buying $(json_field "$API_BODY" data.buyingRate) / selling $(json_field "$API_BODY" data.sellingRate), expected $TARGET_BUYING / $TARGET_SELLING"
fi
mid_rate="$(json_field "$API_BODY" data.midRate data.MidRate)"
if ! mid_matches_target "$API_BODY"; then
  die "exchange rate verification failed: mid rate is $mid_rate, expected $TARGET_MID"
fi
echo "✅ Exchange rate verified: $mid_rate ETB/USD"

api_call GET "$API_BASE/forex/retention-policy/$TARGET_COMMODITY"
require_success "Verifying retention policy"
if ! policy_matches_target "$API_BODY"; then
  pretty_json "$API_BODY"
  die "retention policy verification failed: active COFFEE retention is $(json_field "$API_BODY" data.retentionRate)%, expected $TARGET_RETENTION%"
fi
retention="$(json_field "$API_BODY" data.retentionRate data.RetentionRate)"
echo "✅ Retention policy verified: $retention% retention"

echo ""
echo "✨ NBE initial data setup complete!"
echo ""
echo "📌 Banks can now allocate forex with:"
echo "   Exchange Rate: $TARGET_MID ETB/USD (buying $TARGET_BUYING, selling $TARGET_SELLING)"
echo "   Retention: $TARGET_RETENTION% USD, 60% ETB"
echo ""
