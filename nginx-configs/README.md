# Nginx configs for CECBS

Operational nginx assets only. Full deployment steps, architecture, and checklists are in **[docs/deployment.md](../docs/deployment.md)**.

| File | Purpose |
|------|---------|
| `cecbs-production.conf` | Reverse proxy: UI `:3000`, API `:3001`, IPFS, `/ws/` |
| `deploy-cecbs-nginx.sh` | Install and deploy config (optional Let’s Encrypt) |

```bash
./deploy-cecbs-nginx.sh --ip <server-ip> [--domain <fqdn> --ssl letsencrypt]
```

Customize `SERVER_NAME_PLACEHOLDER` in the conf before manual install.