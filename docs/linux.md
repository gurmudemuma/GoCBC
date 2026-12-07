# Linux and macOS development

GoCBC's core startup, chaincode, and test workflows target **Linux and macOS**. Host-administration utilities that depend on nginx, systemd, apt, or Linux process tools remain Linux-specific. **Windows** workflows use Git Bash or WSL2 for Bash scripts; native PowerShell can use the repository dispatcher.

## Prerequisites

| Tool | Notes |
|------|--------|
| Docker + Compose | Fabric network (`docker-compose-fabric.yml`) |
| Node.js 20+ | `api/` and `ui/` |
| Go 1.21+ | `chaincodes/coffee/` builds |
| Bash 4+ | macOS ships Bash 3.2; install a current Bash (for example with Homebrew) and ensure `bash` resolves to it |
| `jq`, `curl`, `openssl` | E2E and readiness scripts |

Optional: PostgreSQL and IPFS on the host if not using Docker-only mode (see `start-all.sh`).

## Start the stack

From any directory in the checkout, use the Node dispatcher:

```bash
node scripts/run-script.js start-all.sh
bash scripts/verify-cross-platform.sh
```

Direct Bash invocation also works for entry points that source their own helpers:

```bash
bash start-all.sh
```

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

## Windows and PowerShell

```powershell
.\scripts\run-script.ps1 start-all.sh
.\scripts\run-script.ps1 deploy-chaincode.sh
```

The PowerShell launcher uses Git Bash when installed and falls back to WSL2. Command Prompt can use `scripts\run-script.bat start-all.sh`. The application API and UI are platform-neutral; shell utilities still require their documented tools and Bash 4+.

## Docker group

If `docker` requires group membership:

```bash
sudo usermod -aG docker "$USER"
# new login required
```

## Troubleshooting

| Issue | Action |
|-------|--------|
| Port 3000/3001 in use | `node scripts/run-script.js start-all.sh` cleans stale processes; or run `stop-all.sh` |
| Fabric peers not up | `docker compose -f docker-compose-fabric.yml ps` |
| Permission on chaincode package | `start-all.sh` fixes ownership where needed |
| JWT missing | `api/.env` from `api/.env.example`; install script rotates weak secrets |

See [deployment.md](./deployment.md) for nginx and production hosts.

## Cross-platform checks

Run on Linux, macOS, or Windows with Git Bash/WSL:

```bash
bash scripts/verify-cross-platform.sh
```

The cross-platform verifier syntax-checks tracked Bash scripts and exercises the shared portable helpers and dispatcher. Runtime startup has not been validated on every Linux distribution or macOS release; run it in the target environment before deployment.