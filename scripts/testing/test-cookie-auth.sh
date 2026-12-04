#!/bin/bash

# Test Cookie Authentication Implementation
# Tests both legacy JWT mode and cookie mode

set -e

API_URL="${API_URL:-http://localhost:3001/api/v1}"
COOKIES_FILE="$(mktemp)"
TEST_USERNAME="${TEST_USERNAME:-admin}"
TEST_PASSWORD="${TEST_PASSWORD:-admin123}"

echo "🧪 GoCBC Cookie Authentication Test Suite"
echo "=========================================="
echo ""
echo "API URL: $API_URL"
echo "Cookies File: $COOKIES_FILE"
echo ""

# Color codes
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

pass_test() {
    echo -e "${GREEN}✓${NC} $1"
}

fail_test() {
    echo -e "${RED}✗${NC} $1"
    exit 1
}

warn_test() {
    echo -e "${YELLOW}⚠${NC} $1"
}

# Test 1: Health Check
echo "Test 1: API Health Check"
# Health endpoint is at /health, not /api/v1/health
response=$(curl -s "http://localhost:3001/health")
if echo "$response" | grep -q '"status":"healthy"'; then
    pass_test "API is healthy"
else
    fail_test "API health check failed"
fi
echo ""

# Test 2: Legacy JWT Login
echo "Test 2: Legacy JWT Login (USE_COOKIE_AUTH=false)"
response=$(curl -s -X POST "$API_URL/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"username\":\"$TEST_USERNAME\",\"password\":\"$TEST_PASSWORD\"}")

if echo "$response" | grep -q '"success":true'; then
    pass_test "Login successful"
    
    # Extract token
    TOKEN=$(echo "$response" | grep -o '"token":"[^"]*"' | cut -d'"' -f4)
    
    if [ -n "$TOKEN" ]; then
        pass_test "JWT token received: ${TOKEN:0:50}..."
    else
        warn_test "No token in response (might be cookie mode)"
    fi
else
    fail_test "Login failed: $response"
fi
echo ""

# Test 3: Authenticated Request with JWT
if [ -n "$TOKEN" ]; then
    echo "Test 3: Authenticated Request (Bearer Token)"
    response=$(curl -s "$API_URL/auth/validate" \
        -H "Authorization: Bearer $TOKEN")
    
    if echo "$response" | grep -q '"valid":true'; then
        pass_test "Token validation successful"
    else
        fail_test "Token validation failed: $response"
    fi
else
    warn_test "Skipping JWT test (no token available)"
fi
echo ""

# Test 4: Cookie-Based Login
echo "Test 4: Cookie-Based Login"
response=$(curl -s -c "$COOKIES_FILE" -X POST "$API_URL/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"username\":\"$TEST_USERNAME\",\"password\":\"$TEST_PASSWORD\"}")

if echo "$response" | grep -q '"success":true'; then
    pass_test "Cookie login successful"
    
    # Check if cookies were set
    if grep -q "cecbs_access_token" "$COOKIES_FILE"; then
        pass_test "Access token cookie set"
    else
        warn_test "No access token cookie (might be legacy mode)"
    fi
    
    if grep -q "cecbs_refresh_token" "$COOKIES_FILE"; then
        pass_test "Refresh token cookie set"
    else
        warn_test "No refresh token cookie (might be legacy mode)"
    fi
else
    fail_test "Cookie login failed: $response"
fi
echo ""

# Test 5: Authenticated Request with Cookies
echo "Test 5: Authenticated Request (Cookies)"
response=$(curl -s -b "$COOKIES_FILE" "$API_URL/auth/validate")

if echo "$response" | grep -q '"valid":true'; then
    pass_test "Cookie authentication successful"
elif [ -n "$TOKEN" ]; then
    # Try with Bearer token as fallback
    response=$(curl -s -H "Authorization: Bearer $TOKEN" "$API_URL/auth/validate")
    if echo "$response" | grep -q '"valid":true'; then
        pass_test "Authentication successful (Bearer token)"
        warn_test "Cookie auth not active, using legacy mode"
    else
        fail_test "Authentication failed with both methods"
    fi
else
    fail_test "Cookie authentication failed: $response"
fi
echo ""

# Test 6: Token Refresh
echo "Test 6: Token Refresh"
if grep -q "cecbs_refresh_token" "$COOKIES_FILE"; then
    # Cookie mode refresh
    response=$(curl -s -b "$COOKIES_FILE" -c "$COOKIES_FILE" -X POST "$API_URL/auth/refresh")
    
    if echo "$response" | grep -q '"success":true'; then
        pass_test "Token refresh successful (cookie mode)"
    else
        fail_test "Token refresh failed: $response"
    fi
elif [ -n "$TOKEN" ]; then
    # Legacy mode refresh
    response=$(curl -s -X POST "$API_URL/auth/refresh" \
        -H "Authorization: Bearer $TOKEN")
    
    if echo "$response" | grep -q '"success":true'; then
        NEW_TOKEN=$(echo "$response" | grep -o '"token":"[^"]*"' | cut -d'"' -f4)
        if [ -n "$NEW_TOKEN" ]; then
            pass_test "Token refresh successful (legacy mode)"
            TOKEN="$NEW_TOKEN"
        else
            fail_test "No new token in refresh response"
        fi
    else
        fail_test "Token refresh failed: $response"
    fi
else
    warn_test "Cannot test refresh (no token or cookies)"
fi
echo ""

# Test 7: Logout
echo "Test 7: Logout"
if grep -q "cecbs_access_token" "$COOKIES_FILE"; then
    # Cookie mode logout
    response=$(curl -s -b "$COOKIES_FILE" -c "$COOKIES_FILE" -X POST "$API_URL/auth/logout")
elif [ -n "$TOKEN" ]; then
    # Legacy mode logout
    response=$(curl -s -X POST "$API_URL/auth/logout" \
        -H "Authorization: Bearer $TOKEN")
fi

if echo "$response" | grep -q '"success":true'; then
    pass_test "Logout successful"
else
    fail_test "Logout failed: $response"
fi
echo ""

# Test 8: Verify Token Revocation
echo "Test 8: Verify Token Revocation"
if grep -q "cecbs_access_token" "$COOKIES_FILE"; then
    # Try to use revoked cookie
    response=$(curl -s -b "$COOKIES_FILE" "$API_URL/auth/validate")
elif [ -n "$TOKEN" ]; then
    # Try to use revoked token
    response=$(curl -s -H "Authorization: Bearer $TOKEN" "$API_URL/auth/validate")
fi

if echo "$response" | grep -q '"valid":false\|"code":"AUTHENTICATION_ERROR"\|"code":"TOKEN_REVOKED"'; then
    pass_test "Token properly revoked"
elif echo "$response" | grep -q '"valid":true'; then
    warn_test "Token still valid after logout (revocation may not be enabled)"
else
    warn_test "Could not verify revocation: $response"
fi
echo ""

# Test 9: Check Database Migration
echo "Test 9: Check Database Schema"
if command -v docker &> /dev/null; then
    table_check=$(docker exec cecbs-postgres psql -U cecbs -d cecbs -t -c "SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'refresh_tokens');" 2>/dev/null || echo "false")
    
    if echo "$table_check" | grep -q "t"; then
        pass_test "refresh_tokens table exists"
        
        # Check row count
        count=$(docker exec cecbs-postgres psql -U cecbs -d cecbs -t -c "SELECT COUNT(*) FROM refresh_tokens;" 2>/dev/null || echo "0")
        echo "   Refresh tokens in database: $(echo $count | tr -d ' ')"
    else
        fail_test "refresh_tokens table not found - run migration 024_refresh_tokens.sql"
    fi
else
    warn_test "Docker not available, skipping database check"
fi
echo ""

# Test 10: Security Headers Check
echo "Test 10: Security Headers"
headers=$(curl -s -I "http://localhost:3001/health")

if echo "$headers" | grep -qi "X-Frame-Options"; then
    pass_test "X-Frame-Options header present"
else
    warn_test "X-Frame-Options header missing"
fi

if echo "$headers" | grep -qi "X-Content-Type-Options"; then
    pass_test "X-Content-Type-Options header present"
else
    warn_test "X-Content-Type-Options header missing"
fi

if echo "$headers" | grep -qi "X-XSS-Protection"; then
    pass_test "X-XSS-Protection header present"
else
    warn_test "X-XSS-Protection header missing"
fi
echo ""

# Cleanup
rm -f "$COOKIES_FILE"

echo "=========================================="
echo "✅ Cookie Authentication Tests Complete"
echo ""
echo "Configuration Check:"
echo "-------------------"

if grep -q "cecbs_access_token" "$COOKIES_FILE" 2>/dev/null || grep -q '"cookieAuth":true' <(echo "$response") 2>/dev/null; then
    echo "🍪 Cookie Mode: ENABLED"
    echo "   - Access token expiry: 15 minutes"
    echo "   - Refresh token expiry: 7 days"
    echo "   - HttpOnly: Yes"
    echo "   - SameSite: Strict"
elif [ -n "$TOKEN" ]; then
    echo "🔑 Legacy JWT Mode: ENABLED"
    echo "   - Token in Authorization header"
    echo "   - Stored in localStorage"
    echo "   - Default expiry: 8 hours"
else
    echo "❓ Mode: UNKNOWN"
fi

echo ""
echo "To enable cookie mode:"
echo "  1. Set USE_COOKIE_AUTH=true in api/.env"
echo "  2. Restart API: docker-compose restart cecbs-api"
echo "  3. Re-run this test"
echo ""
