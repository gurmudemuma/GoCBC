#!/bin/bash

echo "=== Testing Blockchain Connectivity ==="
echo ""
echo "1. Checking Docker containers..."
docker ps --format "table {{.Names}}\t{{.Status}}" | grep -E "(cecbs-api|peer0|orderer)"
echo ""

echo "2. Testing API health endpoint..."
curl -s http://localhost:3001/health 2>/dev/null | python3 -c "import sys, json; data=json.load(sys.stdin); print('API Status:', data.get('status')); print('Blockchain Connected:', data.get('services', {}).get('blockchain', False))" || echo "API not responding"
echo ""

echo "3. Testing blockchain query with ?blockchain=true..."
curl -s "http://localhost:3001/api/v1/contracts?blockchain=true&limit=1" 2>/dev/null | python3 -c "import sys, json; data=json.load(sys.stdin); print('Success:', data.get('success', False)); print('Contract count:', len(data.get('data', [])))" || echo "Query failed"
echo ""

echo "4. Checking API logs for blockchain connection..."
docker logs cecbs-api 2>&1 | tail -20 | grep -i "fabric\|blockchain\|connected"
echo ""

echo "=== Test Complete ==="
