#!/bin/bash

echo "=== Testing Blockchain Query with Authentication ==="
echo ""

# Login as admin
echo "1. Logging in as admin..."
LOGIN_RESPONSE=$(curl -s -X POST http://localhost:3001/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin123"}')

TOKEN=$(echo $LOGIN_RESPONSE | python3 -c "import sys, json; print(json.load(sys.stdin).get('token', ''))" 2>/dev/null)

if [ -z "$TOKEN" ]; then
  echo "❌ Login failed"
  echo "$LOGIN_RESPONSE" | python3 -m json.tool
  exit 1
fi

echo "✅ Login successful, token obtained"
echo ""

# Query contracts without blockchain
echo "2. Querying contracts (fast mode - PostgreSQL only)..."
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:3001/api/v1/contracts?limit=1" | \
  python3 -c "import sys, json; d=json.load(sys.stdin); print(f\"Success: {d.get('success')}, Count: {len(d.get('data', []))}\")"
echo ""

# Query contracts WITH blockchain
echo "3. Querying contracts (with blockchain verification)..."
echo "   This may take 10-30 seconds..."
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:3001/api/v1/contracts?blockchain=true&limit=1" | \
  python3 -c "import sys, json; d=json.load(sys.stdin); print(f\"Success: {d.get('success')}, Count: {len(d.get('data', []))}\")"
echo ""

# Check the logs for blockchain query
echo "4. Checking API logs for blockchain query..."
docker logs cecbs-api 2>&1 | grep -A 3 "🔗 Blockchain" | tail -10
echo ""

echo "=== Test Complete ==="
