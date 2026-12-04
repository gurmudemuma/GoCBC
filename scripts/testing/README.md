# Testing Scripts

This directory contains test scripts for verifying GoCBC system functionality.

## Available Scripts

### test-blockchain.sh
**Purpose:** Comprehensive blockchain connectivity test

**What it tests:**
- Docker container status (all peers and orderer)
- API health endpoint
- Blockchain connection status
- Contract query functionality

**Usage:**
```bash
./scripts/testing/test-blockchain.sh
```

**Expected Output:**
- List of running blockchain containers
- API health status showing "Blockchain Connected: True"
- Contract query results (with or without ?blockchain=true parameter)
- Recent API logs showing Fabric connection messages

---

### test-blockchain-auth.sh
**Purpose:** Test blockchain queries with authentication

**What it tests:**
- User authentication (login)
- PostgreSQL-only contract queries (fast mode)
- Blockchain-verified contract queries (with ?blockchain=true)
- API log verification for blockchain operations

**Usage:**
```bash
./scripts/testing/test-blockchain-auth.sh
```

**Prerequisites:**
- API must be running on port 3001
- Valid user credentials (currently configured for 'admin' user)

**Expected Output:**
- Successful login with JWT token
- Contract counts from both PostgreSQL and blockchain queries
- Blockchain query log entries showing Fabric interaction

---

### test-api.sh
**Purpose:** Simple API health check

**What it tests:**
- API availability on port 3001
- Health endpoint response

**Usage:**
```bash
./scripts/testing/test-api.sh
```

**Expected Output:**
- API health status JSON response

---

## Common Issues and Solutions

### Issue: "API not responding"
**Solution:** 
1. Check if API container is running: `docker ps | grep cecbs-api`
2. Check API logs: `docker logs cecbs-api --tail 50`
3. Restart API: `docker compose -f docker-compose-fabric.yml restart cecbs-api`

### Issue: "Blockchain Connected: False"
**Solution:**
1. Check if all peer containers are running: `docker ps | grep peer0`
2. Verify peer connectivity: `docker logs peer0.ecta.cecbs.et --tail 30`
3. Restart blockchain network: `docker compose -f docker-compose-fabric.yml restart`

### Issue: "Invalid credentials" in auth test
**Solution:**
1. Check available users: `docker exec cecbs-postgres psql -U cecbs -d cecbs -c "SELECT username, role FROM users LIMIT 10;"`
2. Update credentials in test-blockchain-auth.sh
3. Default passwords are typically: `admin123`, `Admin@123`, or similar

### Issue: "Query returned 0 contracts"
**Solution:**
- This may be normal if no contracts exist in the system
- Check PostgreSQL: `docker exec cecbs-postgres psql -U cecbs -d cecbs -c "SELECT COUNT(*) FROM contracts;"`
- Blockchain queries with `?blockchain=true` may time out if chaincode is not responding

---

## Performance Notes

**PostgreSQL-only queries:** ~100ms (default, fast)
**Blockchain-verified queries:** ~10-30 seconds (use `?blockchain=true` parameter)

The system is optimized to use PostgreSQL by default for performance. Blockchain verification is only performed when explicitly requested or for write operations.

---

## Related Documentation

- Main system documentation: `/docs/`
- Certificate feature documentation: `/docs/certificates/`
- Deployment scripts: `/` (root directory - start-all.sh, stop-all.sh, etc.)

---

*Last Updated: December 4, 2026*
