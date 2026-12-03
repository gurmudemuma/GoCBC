# Frontend (UI)

The UI is **Next.js** under `ui/` (default dev port **3000**). It talks to the API at `NEXT_PUBLIC_API_URL` (typically `http://localhost:3001/api/v1`).

## Structure

| Area | Path | Notes |
|------|------|--------|
| Portals | `ui/src/pages/portals/*` | One entry per stakeholder org (ECTA, bank, NBE, customs, shipping, exporter, ECX, …) |
| Public onboarding | `register-exporter`, `application-status`, `resubmit-application` | No bank JWT; applicant flow |
| Shared components | `ui/src/components/` | Forms, tables, document panels, SWIFT widgets |
| API client | `ui/src/services/` | HTTP helpers, live socket (`liveSocket.ts`) |
| Auth | Login pages per portal; applicant login for exporters |

Role-specific dashboards often load consolidated data from `GET /api/v1/portals/...` (see `docs/api-overview.md`).

## Public exporter application flow

1. **Apply** — individual/corporate application forms submit to `/exporters` public routes.
2. **Check status** — email/reference lookup without staff login.
3. **Applicant login** — `POST /auth/applicant/login` for document upload and resubmit after rejection.

Behavior and API alignment: `docs/workflows.md` and `docs/portals-and-roles.md`.

## Documents in the UI

Upload widgets call `/documents` routes; hashes are reflected on-chain after successful API handling. B/L signing, COO re-upload, and verification flows are exercised in `test/e2e/COMPLETE-E2E-TEST-ALL-WORKFLOWS.sh`.

## SWIFT and real-time

When enabled, SWIFT message state updates use the API WebSocket URL (`NEXT_PUBLIC_SWIFT_WS_URL`). Behind nginx, the `/ws/` location must proxy to the API.

## Sample document templates

`api/public/samples/*.md` are downloadable examples (certificate of origin, export permit, quality) — not project documentation.

## Local dev

```bash
cd ui && npm install && npm run dev
```

Full stack: `docs/development.md` and `./start-all.sh`.