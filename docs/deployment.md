# Deployment

The checked-in `docker-compose-fabric.yml` is a local development/demo stack, not a production topology. It runs one orderer, keeps all member peers in one Compose network, and uses generated local cryptogen identities. CCAAS peer-to-chaincode traffic uses TLS with a local-only trust root. Production must be deployed under consortium members' operational control with independent failure domains, managed identity, secrets, storage, and network boundaries.

## Local and demo stack

```bash
node scripts/run-script.js start-all.sh --mode dev
node scripts/run-script.js start-all.sh --mode production  # strict local test only
bash scripts/verify-cross-platform.sh
```

`start-all.sh` prepares the local Fabric/supporting services and prints the
API/UI launch commands; it does not launch those host processes. Select
`--mode dev` for local development or `--mode production` for strict
production-like local workflow testing. The latter is not production: it
retains `NODE_ENV=development` and the local one-orderer Fabric stack so the
API does not mistake the test environment for an actual deployment. CBE Birr
and SWIFT are simulated locally under an explicit test-only opt-in; these
flows do not connect to either provider. Real production still requires the
consortium-controlled topology and managed identities/secrets described below.
Environment variables are documented in `api/.env.example` and
`docs/development.md`.
The dispatcher supports Linux/macOS Bash and Windows Git Bash/WSL2; native PowerShell can invoke it with `.\scripts\run-script.ps1 start-all.sh`.

## Production payment integration status

- Bank transfer can be used as the initial real payment method; the system
  records submitted references and receipts for staff verification.
- The SWIFT Alliance Cloud adapter supports MT103 transmission. Live use still
  requires the bank's approved subscription, credentials, certificates, BIC
  mappings, and explicit live configuration; it does not itself confirm buyer
  bank settlement.
- CBE Birr has no real provider adapter yet. Its available USSD push flow is a
  local simulation only, now behind a provider-adapter interface. Keep the
  simulation disabled in actual production; implementing a live adapter
  requires CBE's official merchant API contract, including authentication,
  push, callback/status, and signature requirements. The interface itself
  does not send real payments or make CBE a configuration-only integration.
- Mobile banking is also simulation-only and is disabled in strict production
  mode. Its confirmed prompts remain pending staff verification and must not
  be treated as evidence of a real bank transfer.

## Docker / Fabric

The Fabric peers and CouchDB containers require one shared CouchDB password.
Before starting the stack, set a strong, unique `COUCHDB_PASSWORD` in the
project-root `.env` file (ignored by Git):

```dotenv
COUCHDB_PASSWORD=<your-strong-secret>
```

`docker-compose-fabric.yml` fails configuration if this value is missing. For
an existing deployment with persistent CouchDB volumes, changing this value
alone does not rotate the password stored in CouchDB; coordinate the CouchDB
password update with the peer configuration before restarting the network.
Standalone CouchDB maintenance and diagnostic scripts also require
`COUCHDB_PASSWORD`; root-level scripts read it from the process environment.

| Artifact | Role |
|----------|------|
| `docker-compose-fabric.yml` | Orderer, org peers, CouchDB, CCAAS chaincode service, optional app containers |
| `blockchain/` | Crypto, `configtx`, connection profiles for gateway |
| `scripts/generate-crypto.sh`, `generate-artifacts.sh`, `create-channel.sh`, `join-peers-to-channel.sh` | Network bootstrap |

Chaincode build and deploy targets `chaincodes/coffee/` on channel `coffeechannel` (see `docs/chaincode.md`).

### Production Fabric requirements

- Use a Raft ordering service with at least three consenters on independent hosts/failure domains. Five consenters are appropriate where the consortium requires tolerance of two unavailable nodes.
- Each member operates and controls its own peer, MSP and CouchDB; do not copy member private keys, production ledger data, or admin wallets into the development network.
- Use organization-operated Fabric CAs and approved registrar identities. Do not use locally generated cryptogen development identities or expose CA private keys to the API.
- Require authenticated per-user Fabric identities, encrypted wallet storage, TLS for peer/orderer/CCAAS connections, and secrets from the deployment secret manager. Production chaincode startup now fails if TLS is disabled or its certificate/key are missing.
- Keep database, CouchDB, Redis, IPFS admin APIs, Fabric peer/orderer admin ports, and chaincode ports on private networks. The API must fail startup/readiness if Fabric is unavailable or fewer than the configured consenters are reachable.
- Production API startup requires `FABRIC_REQUIRED=true`, `FABRIC_REQUIRE_USER_IDENTITIES=true`, `FABRIC_DEV_LOCAL_MSP_IDENTITIES=false`, `FABRIC_MIN_ORDERER_CONSENTERS >= 3`, an explicit non-local PostgreSQL `DATABASE_URL`, a fresh `KEY_PASSPHRASE`, and a fresh 64-hex-character `DOCUMENT_ENCRYPTION_KEY`. JWT, wallet encryption, CA, TLS, and database secrets must come from the deployment secret manager; example values are rejected.

The local HA acceptance script `scripts/run-local-raft-ha.sh` uses the isolated
`docker-compose-fabric-ha-local.yml` overlay to exercise a three-consenter
Raft channel and commit a channel update with one orderer offline. It does not
change `coffeechannel`, production identities, or simulate independent physical
failure domains. Treat it as a development acceptance test, not production
certification. Run it with the regular development Fabric network already
started:

```bash
bash scripts/run-local-raft-ha.sh
```

The regular development `coffeechannel` can exercise encrypted CCAAS
connections. `start-all.sh` ensures the dedicated local chaincode TLS
certificate exists before starting the development stack. For a standalone
chaincode deployment, generate or verify the local certificate first; the
deployment packages the matching public root:

```bash
bash scripts/generate-local-chaincode-tls.sh
bash deploy-chaincode.sh
```

The private development keys and generated HA state are ignored by Git. Never
use those local keys in production; production lifecycle packages must carry
the owning consortium's approved CCAAS server trust root, while the service
receives its matching certificate/key from the production secret manager.

Production deployment remains a coordinated consortium operation: each member
must provision its own hosts, CA-issued identities, TLS roots, firewall rules,
backups, monitoring, and lifecycle approvals. The local Compose files are not
a production deployment mechanism.

## Nginx reverse proxy

**Config and scripts** (not duplicated here in full):

| Path | Purpose |
|------|---------|
| `nginx-configs/cecbs-production.conf` | Upstreams for UI, API, IPFS; rate limits; WebSocket `/ws/` |
| `nginx-configs/deploy-cecbs-nginx.sh` | Install nginx, deploy config, optional Let’s Encrypt |

**Traffic flow**

```
Internet :80/:443 → nginx → UI :3000
                          → API :3001 (/api/v1)
                          → IPFS gateway :8080 (where exposed)
```

**Deploy (typical)**

```bash
scp nginx-configs/cecbs-production.conf root@<host>:/root/
scp nginx-configs/deploy-cecbs-nginx.sh root@<host>:/root/
ssh root@<host> 'chmod +x deploy-cecbs-nginx.sh && ./deploy-cecbs-nginx.sh --ip <host-ip>'
```

Optional TLS: `--domain <name> --ssl letsencrypt`.

**Before nginx**

- UI responds on `http://localhost:3000/`
- API health: `http://localhost:3001/api/v1/health` (or app `GET /health` per your build)
- Firewall allows 80/443

**Verify**

```bash
sudo nginx -t && sudo systemctl status nginx
curl -sS http://localhost/api/v1/health
```

**Operations**

- Access/error logs: paths set in `cecbs-production.conf` (e.g. `cecbs-access.log`, `cecbs-error.log`)
- After config edits: `sudo nginx -t && sudo systemctl reload nginx`
- UI WebSocket path must match `location /ws/` in nginx (see `ui/src/services/liveSocket.ts`)

## Other deploy helpers

| Script | Role |
|--------|------|
| `deploy-to-coffeex-cbe.sh` | Packages `ui`, `api`, `nginx-configs` for remote install |
| `scripts/start.sh` / `scripts/stop.sh` | Service lifecycle helpers |

## Production checklist

1. Secrets in `api/.env` only; rotate JWT and DB credentials.
2. TLS on nginx for external users.
3. Restrict IPFS admin API to localhost; expose only the gateway paths you need.
4. Run `bash test/e2e/complete-e2e-test.sh` against the target environment after deploy.
5. Swagger at `/api-docs` should be disabled or protected if exposed publicly.