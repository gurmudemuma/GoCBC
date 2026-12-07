# Deployment

Production layout for CECBS: **Next.js UI (3000)**, **Node API (3001)**, **IPFS (5001 API / 8080 gateway)**, optional **Hyperledger Fabric** from `docker-compose-fabric.yml`, fronted by **nginx**.

## Local and demo stack

```bash
node scripts/run-script.js start-all.sh
bash scripts/verify-cross-platform.sh
```

`start-all.sh` brings up Fabric (when configured), database migrations, API, UI, and supporting services. Environment variables are documented in `api/.env.example` and `docs/development.md`.
The dispatcher supports Linux/macOS Bash and Windows Git Bash/WSL2; native PowerShell can invoke it with `.\scripts\run-script.ps1 start-all.sh`.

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