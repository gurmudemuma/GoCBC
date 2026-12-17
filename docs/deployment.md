# Deployment

The checked-in `docker-compose-fabric.yml` is a local development/demo stack, not a production topology. It runs one orderer, keeps all member peers in one Compose network, and uses generated local cryptogen identities. CCAAS peer-to-chaincode traffic uses TLS with a local-only trust root. Production must be deployed under consortium members' operational control with independent failure domains, managed identity, secrets, storage, and network boundaries.

`docker-compose-complete.yml` is a legacy single-host integration template,
not a consortium production deployment. It now refuses to start without
explicit production secrets and configuration, but supplying those values
does not make its colocated services or local Fabric mounts production-ready.
Do not treat a successful Compose startup as evidence of a production rollout.

## Local and demo stack

```bash
node scripts/run-script.js start-all.sh --mode dev
node scripts/run-script.js start-all.sh --mode production  # strict local test only
bash scripts/verify-cross-platform.sh
```

`start-all.sh` starts the local Fabric/supporting services, verifies the
chaincode, and launches the API and UI when their readiness checks pass.
Both `--mode dev` and `--mode production` use the `dev-mirror` workflow profile:
the former runs the development servers, while the latter builds and runs
the compiled API and Next.js production server locally. Both use local test
simulations for CBE Birr and SWIFT and are **not production deployments**.
Production mode requires both build artifacts; `--skip-build` is accepted only
when the API `dist/server.js` and UI `.next/BUILD_ID` already exist. A healthy
already-running API or UI is preserved, so stop it before switching modes.

On a checkout whose existing `coffeechannel` still has one orderer, use this
one-time migration to preserve the channel and existing orderer volume while
adding two local orderers signed by the current OrdererMSP. Fabric Raft only
allows one consenter to be added per config update, so the script joins and
verifies each orderer before submitting the next update. Preview first, then
apply:

```bash
bash scripts/migrate-coffeechannel-to-raft-ha.sh --dry-run
bash scripts/migrate-coffeechannel-to-raft-ha.sh --apply
```

The script saves the current channel configuration block before applying its
update, never recreates `coffeechannel`, and never deletes ledger volumes.
Keep the existing orderer running until the script confirms both added
orderers are active and caught up. After migration, `start-all.sh` starts the
HA overlay automatically. The separate three-consenter acceptance script
below still exercises an independent test channel.
`dev-mirror` requires per-user Fabric identities, which `start-all.sh`
provisions with the local MSP CA when local identity provisioning is enabled.
This mirrors the identity-policy behavior, not production certificate
operations. These colocated local orderers validate topology shape, not
independent physical failure domains. Real production still requires the
consortium-controlled topology and managed identities/secrets described below.
Environment variables are documented in `api/.env.example` and
[`development.md`](./development.md).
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
When `start-all.sh` launches the host API, it passes that same password to the
API. The host API's direct-query defaults use
`http://127.0.0.1:5985` and the local `admin` username, matching the Compose
host-port mapping; `api/.env` can override the URL and username. These are
development defaults only. Production should use private networking, a
dedicated least-privilege API identity, and managed credentials rather than
the CouchDB administrator account. When starting the host API manually instead
of through `start-all.sh`, set the same password in `api/.env` or export
`COUCHDB_PASSWORD` in the API process environment.

| Artifact | Role |
|----------|------|
| `docker-compose-fabric.yml` | Original orderer, org peers, CouchDB, CCAAS chaincode service, optional app containers |
| `docker-compose-fabric-ha.yml` (`main-ha` profile) | Two added `coffeechannel` consenters, started after their identities are provisioned |
| `blockchain/` | Crypto, `configtx`, connection profiles for gateway |
| `scripts/generate-crypto.sh`, `generate-artifacts.sh`, `create-channel.sh`, `join-peers-to-channel.sh` | Network bootstrap |

Chaincode build and deploy targets `chaincodes/coffee/` on channel `coffeechannel` (see [`chaincode.md`](./chaincode.md)).

### Production Fabric requirements

- Use a Raft ordering service with at least three consenters on independent hosts/failure domains. Five consenters are appropriate where the consortium requires tolerance of two unavailable nodes.
- Each member operates and controls its own peer, MSP and CouchDB; do not copy member private keys, production ledger data, or admin wallets into the development network.
- Use organization-operated Fabric CAs and approved registrar identities. Do not use locally generated cryptogen development identities or expose CA private keys to the API.
- Require authenticated per-user Fabric identities, encrypted wallet storage, TLS for peer/orderer/CCAAS connections, and secrets from the deployment secret manager. Production chaincode startup now fails if TLS is disabled or its certificate/key are missing.
- Keep database, CouchDB, Redis, IPFS admin APIs, Fabric peer/orderer admin ports, and chaincode ports on private networks. The API must fail startup/readiness if Fabric is unavailable or fewer than the configured consenters are reachable.
- Production API startup requires `FABRIC_REQUIRED=true`, `FABRIC_REQUIRE_USER_IDENTITIES=true`, `FABRIC_DEV_LOCAL_MSP_IDENTITIES=false`, `FABRIC_MIN_ORDERER_CONSENTERS >= 3`, an explicit non-local PostgreSQL `DATABASE_URL` with credentials and `sslmode=verify-full`, explicit HTTPS `ALLOWED_ORIGINS`, a fresh `KEY_PASSPHRASE`, and a fresh 64-hex-character `DOCUMENT_ENCRYPTION_KEY`. JWT, wallet encryption, CA, TLS, and database secrets must come from the deployment secret manager; example values are rejected.

The local HA acceptance script `scripts/run-local-raft-ha.sh` uses the isolated
`docker-compose-fabric-ha.yml` with the `local-ha` profile to exercise a three-consenter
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