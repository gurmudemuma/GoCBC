# Linux development

GoCBC is developed and tested on **Linux** (Ubuntu/Debian cloud agents and bare metal). **Windows** workflows use Git Bash or WSL to run the same bash entry points.

## Prerequisites

| Tool | Notes |
|------|--------|
| Docker + Compose | Fabric network (`docker-compose-fabric.yml`) |
| Node.js 20+ | `api/` and `ui/` |
| Go 1.21+ | `chaincodes/coffee/` builds |
| `jq`, `curl`, `openssl` | E2E and readiness scripts |

Optional: PostgreSQL and IPFS on the host if not using Docker-only mode (see `start-all.sh`).

## Start the stack

From the **repository root** (any clone path):

```bash
chmod +x start-all.sh start-system.sh
./start-system.sh          # wrapper → start-all.sh
# or
./start-all.sh
bash .cursor/verify-system-ready.sh
bash test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh
```

Cloud agents: `bash .cursor/cloud-agent-install.sh` then `bash .cursor/cloud-agent-start.sh` (see [development.md](./development.md)).

## Portable paths

Shell scripts resolve the repo root via `GO_CBC_ROOT` (see `scripts/lib/repo-root.sh`). **Do not hard-code** host paths such as `/home/<user>/GoCBC` in new scripts.

In bash, after the shebang:

```bash
_gocbc_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
while [ "$_gocbc_here" != "/" ]; do
  [ -f "$_gocbc_here/scripts/lib/repo-root.sh" ] && . "$_gocbc_here/scripts/lib/repo-root.sh" && break
  _gocbc_here="$(dirname "$_gocbc_here")"
done
```

Then use `"${GO_CBC_ROOT}/api"` etc.

In Node, use `path.join(__dirname, …)` relative to the script file.

## Windows parity

| Linux / Git Bash | Windows (optional) |
|------------------|-------------------|
| `./start-system.sh` | `scripts\run-*.bat` wrappers calling Git Bash |
| `bash scripts/upgrade-seq2.sh` | `scripts/run-upgrade-seq2.bat` |
| `scripts/operations/start-system.sh` | Same as `./start-all.sh` |

The application **API and UI** are platform-neutral; only shell automation differs.

## Docker group

If `docker` requires group membership:

```bash
sudo usermod -aG docker "$USER"
# new login required
```

Readiness uses `sg docker` when available (see `.cursor/verify-system-ready.sh`).

## Troubleshooting

| Issue | Action |
|-------|--------|
| Port 3000/3001 in use | `./start-all.sh` cleans stale processes; or `stop-all.sh` |
| Fabric peers not up | `docker compose -f docker-compose-fabric.yml ps` |
| Permission on chaincode package | `start-all.sh` fixes ownership where needed |
| JWT missing | `api/.env` from `api/.env.example`; install script rotates weak secrets |

See [deployment.md](./deployment.md) for nginx and production hosts.

## Confirm both Linux and Windows (Git Bash)

After checkout, run:

```bash
bash scripts/verify-cross-platform.sh
bash .cursor/verify-system-ready.sh   # requires ./start-system.sh first
```

**Linux:** `./start-system.sh` at the repo root.

**Windows:** same commands in **Git Bash**, or double-click `scripts\run-*.bat` wrappers (they `cd` to the repo via `%~dp0` — any clone path). Chaincode scripts use `GO_CBC_ROOT` and `gocbc_docker_host_path` for `docker cp` on both platforms.