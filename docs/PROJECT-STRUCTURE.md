# GoCBC Project Structure

## Overview
Ethiopian Coffee Export Consortium Blockchain System (CECBS) - Complete project organization and directory structure.

---

## Root Directory Files

### Configuration Files
- `.env` - Root environment variables (gitignored)
- `.env.example` - Example environment configuration
- `.gitignore` - Git ignore rules
- `.cleanupignore` - Cleanup script exclusion rules
- `package.json` - Root package configuration
- `go.mod`, `go.sum` - Go module dependencies
- `docker-compose-fabric.yml` - Main Hyperledger Fabric network configuration
- `docker-compose-complete.yml` - Complete system docker compose

### Main Scripts
- `start-all.sh` - **Main startup script** - starts entire system (blockchain + API + UI)
- `stop-all.sh` - **Stop script** - stops all services
- `start-system.sh` - Alternative startup script
- `start-api-only.sh` - Start only the API service
- `README.md` - Main project documentation

### Deployment & Management Scripts
- `deploy-chaincode.sh` - Deploy chaincode to blockchain network
- `redeploy-chaincode.sh` - Redeploy chaincode after updates
- `reinstall-chaincode.sh` - Reinstall chaincode
- `chaincode.sh` - Chaincode management utilities
- `prepare-deployment.sh` / `.bat` - Deployment preparation scripts
- `deploy-to-coffeex-cbe.sh` - Production deployment script

### Blockchain Management Scripts
- `clean-and-redeploy.sh` - Clean volumes and redeploy
- `complete-rebuild.sh` - Complete system rebuild
- `fresh-start.sh` - Fresh start (clean slate)
- `diagnose-blockchain.sh` - Blockchain diagnostics
- `diagnose-chaincode.sh` - Chaincode diagnostics
- `generate-chaincode-tls.sh` - Generate TLS certificates for chaincode

### API Management Scripts
- `restart-api.sh` - Restart API service
- `restart-api-only.sh` - Restart only API (no dependencies)
- `restart-chaincode-fixed.sh` - Restart chaincode with fixes

### Verification Scripts
- `verify-setup.sh` - Verify system setup
- `verify-migrations.sh` - Verify database migrations
- `verify-peer-config.sh` - Verify peer configuration

### Utility Scripts
- `cleanup-unnecessary.sh` - Clean up unnecessary files
- `sync-chaincode-ccid.sh` - Sync chaincode container IDs
- `rejoin-channel.sh` - Rejoin blockchain channel
- `reupload-documents.sh` - Re-upload documents to IPFS

---

## Directory Structure

### `/api` - Backend API
Node.js/Express REST API gateway for the blockchain network.

**Key Files:**
- `src/server.ts` - Main API server
- `src/services/fabricService.ts` - Hyperledger Fabric integration
- `src/services/databaseService.ts` - PostgreSQL integration
- `src/routes/` - API route handlers
- `package.json` - API dependencies
- `.env` - API environment configuration (gitignored)
- `.env.blockchain.fixed` - Fabric connection configuration
- `docker-dev-entrypoint.sh` - Docker container entrypoint

**Subdirectories:**
- `src/routes/` - API endpoints (contracts, banking, customs, etc.)
- `src/services/` - Business logic services
- `src/middleware/` - Express middleware (auth, RBAC, etc.)
- `src/models/` - Data models
- `src/migrations/` - Database migrations
- `wallet/` - Fabric identity wallet (gitignored)

### `/ui` - Frontend Application
Next.js React application providing portal interfaces.

**Key Files:**
- `src/app/page.tsx` - Main landing page
- `src/components/portals/` - Portal components (ECTA, Banks, NBE, Customs, Shipping)
- `src/utils/certificateGenerator.ts` - **Certificate generation utility**
- `src/components/shared/CertificateDownloadButton.tsx` - **Certificate download button**
- `package.json` - UI dependencies

**Subdirectories:**
- `src/components/portals/` - Organization-specific portals
- `src/components/shared/` - Shared/reusable components
- `src/contexts/` - React contexts (Auth, Theme, WebSocket)
- `src/utils/` - Utility functions
- `src/app/` - Next.js app router pages
- `public/` - Static assets

### `/blockchain` - Hyperledger Fabric Network
Blockchain network configuration and cryptographic materials.

**Subdirectories:**
- `organizations/` - Cryptographic materials for all organizations
  - `peerOrganizations/` - Peer organization certificates (ECTA, Banks, NBE, Customs, Shipping, ECX)
  - `ordererOrganizations/` - Orderer certificates
- `channel-artifacts/` - Channel configuration artifacts
- `configtx/` - Channel configuration templates
- `scripts/` - Blockchain network scripts

### `/chaincodes` - Smart Contracts
Blockchain smart contracts (chaincode).

**Key Directory:**
- `coffee/` - Main coffee export chaincode (Go)
  - `main.go` - Chaincode entry point
  - `contracts.go` - Contract management functions
  - `licenses.go` - License management
  - `payments.go` - Payment tracking
  - `shipments.go` - Shipment management
  - `customs.go` - Customs clearance

### `/docs` - Documentation
Project documentation and guides.

**Subdirectories:**
- `certificates/` - **Certificate feature documentation** (5 files)
  - Implementation guides
  - Professional branding documentation
  - Consortium signatures guide
  - README with overview

**Files in /docs:**
- Various architecture and implementation documents

### `/scripts` - Utility Scripts
Additional utility scripts organized by purpose.

**Subdirectories:**
- `testing/` - **Test scripts** (3 files)
  - `test-blockchain.sh` - Blockchain connectivity test
  - `test-blockchain-auth.sh` - Authenticated blockchain query test
  - `test-api.sh` - API health check
  - `README.md` - Testing guide

### `/logs` - System Logs
Application and system log files.

**Files:**
- `CgoCBCscriptscc-status.txt` - Chaincode status logs
- Various application logs (created at runtime)

### `/tests` - Test Suites
Automated test suites and test data.

### `/test` - Additional Tests
Additional test files and utilities.

### `/builders` - External Builders
Chaincode external builder configurations for CCAAS (Chaincode as a Service).

### `/nginx-configs` - Nginx Configuration
Nginx reverse proxy configuration files for production deployment.

### `/kubo` - IPFS Kubo
IPFS node configuration for document storage.

### `/archive` - Archived Files
Archived/deprecated files and configurations.

### `/cleanup` - Cleanup Utilities
Scripts and utilities for system cleanup.

---

## Hidden Directories (Development)

- `.git/` - Git repository
- `.github/` - GitHub workflows and configuration
- `.cache-go/` - Go build cache
- `.codex-verify-go-cache/` - Codex verification cache
- `.codex-verify-go-mod-cache/` - Go module cache
- `.backup-docs/` - Backup documentation
- `.claude/` - Claude AI session data
- `.cursor/` - Cursor IDE data
- `.devrun/` - Development runtime data

---

## Quick Reference

### Starting the System
```bash
./start-all.sh
```

### Stopping the System
```bash
./stop-all.sh
```

### Testing Blockchain Connectivity
```bash
./scripts/testing/test-blockchain.sh
```

### Accessing Services
- **UI:** http://localhost:3000
- **API:** http://localhost:3001
- **API Health:** http://localhost:3001/health
- **WebSocket:** ws://localhost:3002

### Viewing Logs
```bash
# API logs
docker logs cecbs-api --tail 50

# Blockchain peer logs
docker logs peer0.ecta.cecbs.et --tail 50

# UI logs (if running in background)
# Check the terminal where npm run dev was started
```

### Database Access
```bash
docker exec -it cecbs-postgres psql -U cecbs -d cecbs
```

---

## Recent Additions

### Certificate Download Feature (December 2026)
- **Implementation:** 5 comprehensive documentation files in `/docs/certificates/`
- **Code Changes:** 
  - `/ui/src/utils/certificateGenerator.ts` - New file
  - `/ui/src/components/shared/CertificateDownloadButton.tsx` - New file
  - 5 portal components updated with download functionality
- **Features:**
  - Professional HTML certificates with organization branding
  - Official seals and digital signatures
  - Consortium multi-signatures from blockchain members
  - Print-to-PDF capability
  - Ethiopian flag watermark

---

*Last Updated: December 4, 2026*
