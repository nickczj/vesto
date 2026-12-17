# Vesto v2

Balance-sheet-first personal finance tracker built with Nuxt 4.

## Highlights
- One ledger-style balance sheet: net-worth headline, section subtotals, sorted table.
- Dual-currency valuation (native, USD, SGD) on every row; `unpriced` rows are excluded, never zeroed.
- Nightly valuation history with a trend chart and read-time drawdown.
- Local SQLite record ownership for assets/liabilities.
- `vesto-go` integration for live quotes, provider health and FX for every held
  currency, with USD/SGD as the headline pair.
- Manual CRUD dialogs, an Excel export, and per-device view settings.
- 45-second auto-refresh while the tab is visible, plus manual refresh.
- Consistent daily SQLite snapshots, an encrypted off-site copy, and passkey sign-in with a
  password fallback in production.

## Documentation
- [AGENTS.md](./AGENTS.md)
- [Requirements](./docs/requirements.md)
- [Architecture](./docs/architecture.md)
- [API Gaps](./docs/api-gaps.md)

## Prerequisites
- Node.js 26 (`.nvmrc`)
- npm 10+
- Optional: running `vesto-go` backend for live prices (`NUXT_VESTO_GO_BASE_URL`)

## Setup
```bash
nvm use
npm ci
npm run dev
```

App runs on [http://localhost:3000](http://localhost:3000).

The SQLite schema is migrated automatically on server start. After editing
`server/database/schema.ts`, run `npm run db:generate` and commit the generated
migration under `server/database/migrations/`.

## Environment Variables
- `NUXT_DATABASE_PATH` (default: `./data/vesto-v2.db`)
- `NUXT_VESTO_GO_BASE_URL` (default: `http://localhost:8080`)
- `NUXT_AUTH_USER` (default: `vesto`) and `NUXT_AUTH_PASSWORD` — the owner's password:
  the fallback on the `/login` form, and HTTP Basic on `/api/*` for scripts such as the
  snapshot sidecar.
- `NUXT_APP_SECRET` — 32+ random characters; seals the 30-day sign-in session cookie.
  Rotating it signs every device out. Production returns 503 until both it and the
  password are configured; `/api/healthz` stays public.
- `NUXT_WEBAUTHN_RP_ID` (optional) — pins the passkey relying party ID. By default it is
  the request's hostname (`finance.nickczj.com` behind the proxy, `localhost` in dev).
- `BACKUP_RETENTION_DAYS` (default: `14`) and `BACKUP_INTERVAL_SECS` (default: `86400`)
  for the NAS backup service.
- `SNAPSHOT_APP_URL` (default: `http://vesto-v2:3000`), `SNAPSHOT_HOUR_SGT`
  (default: `8`), `SNAPSHOT_RETRY_MINUTES` (default: `120`),
  `SNAPSHOT_RETRY_INTERVAL_SECS` (default: `600`) and
  `SNAPSHOT_REQUEST_TIMEOUT_SECS` (default: `30`) for the valuation snapshot
  sidecar.

## Main APIs
- `GET /api/balance-sheet?refresh=never|stale|always`
- `GET/POST/PATCH/DELETE /api/assets`
- `GET/POST/PATCH/DELETE /api/liabilities`
- `GET /api/sources?refresh=stale|always` — proxy for vesto-go provider health
- `GET /api/instruments/resolve?symbol=&market=` — ticker lookup for the add/edit dialog
- `GET /api/history?days=365` — daily valuation history and read-time drawdown
- `POST /api/snapshots` — authenticated, idempotent daily capture
- `POST /api/auth/login`, `POST /api/webauthn/authenticate` — password and passkey sign-in
- `POST /api/webauthn/register`, `GET /api/passkeys`, `DELETE /api/passkeys/:id` — passkeys
- `GET /api/healthz`

## Backups
The NAS stack runs a `backup` service that writes consistent daily snapshots
with SQLite's online backup API (a plain file copy is unsafe in WAL mode), and an
`offsite` service that copies those snapshots to Cloudflare R2 with restic. The
off-site service reads `../.env.offsite` and reports every run to Home Assistant.
See [deploy/RUNBOOK.md](./deploy/RUNBOOK.md) for setup, the restore procedure and
the alert meanings.

## History
The `snapshot` sidecar calls the authenticated `POST /api/snapshots` endpoint
once per SGT day at 08:00 and retries for up to two hours. The app computes the
same balance sheet the page shows and writes one `valuation_history` row per
date; repeated calls are idempotent. Complete days are final unless
`?force=always` is used. There is no backfill, so the series starts on the first
day the sidecar runs. Portfolio drawdown is computed read-time from the series
and is never stored.

## Testing
```bash
npm test          # unit
npm run typecheck
npm run test:e2e  # builds, then runs Playwright against ./data/e2e.db
```

## Build
```bash
npm run build
npm run preview
```

## Deploy To NAS (GitHub Actions)
This repo includes an automated deploy workflow at `.github/workflows/deploy-nas.yml`:
- Trigger: push to `main` (and manual `workflow_dispatch`)
- Pipeline: `npm test` -> build/push image to GHCR -> SSH to NAS over Tailscale -> run `deploy/deploy.sh`

### Required GitHub secrets
- `NAS_HOST`
- `NAS_PORT`
- `NAS_USER`
- `NAS_SSH_KEY` (a deploy-only key; see below)
- `NAS_DEPLOY_PATH` (absolute path only, for example `/srv/vesto-v2`)
- `GHCR_USERNAME`
- `GHCR_TOKEN`
- `TS_OAUTH_CLIENT_ID`
- `TS_OAUTH_SECRET`

`NAS_HOST` should be the NAS Tailscale hostname/IP (for example `my-nas.your-tailnet.ts.net`), not a public internet IP.

`NAS_SSH_KEY` is the private half of a key that only this deploy uses (ECDSA
P-384, made Dec 2026); no other copy exists. The NAS user trusts it only from
tailnet addresses, with this line in `~/.ssh/authorized_keys`:
`restrict,from="100.64.0.0/10,fd7a:115c:a1e0::/48" ecdsa-sha2-nistp384 … vesto-deploy@github-actions-2026-12`.
To rotate it, make a new key, swap that line, run
`gh secret set NAS_SSH_KEY -R nickczj/vesto < key`, and delete the local copy.
Don't put a personal key here.

### One-time NAS bootstrap
1. Install Docker Engine + Docker Compose plugin.
2. Create deploy, data and backup directories:
   ```bash
   mkdir -p /srv/vesto-v2/deploy /srv/vesto-v2/data /srv/vesto-v2/backups
   ```
3. Place runtime env file at `/srv/vesto-v2/.env` (copy from `.env.example` and fill real values).
   `NUXT_AUTH_PASSWORD` and `NUXT_APP_SECRET` are required; the deploy script refuses to run
   while the password is unset or `change_me`, or the secret is shorter than 32 characters.
4. Ensure deploy user can run Docker and SSH login from GitHub Actions key is allowed.
5. Configure your existing NAS reverse proxy to route `finance.nickczj.com` to `${APP_PORT}` and keep Tailscale/private access policy enabled.

Important runtime env notes:
- `APP_PORT` is host/NAS port exposed to the reverse proxy (for example `43000`).
- `APP_CONTAINER_PORT` is the container port Docker maps to (default `3000`).
- `APP_BIND_IP` defaults to `0.0.0.0`. Set it to `127.0.0.1` only after the reverse proxy
  reaches the container over the shared `traefik` Docker network; otherwise the route breaks.
- `SHARED_DOCKER_NETWORK` should match `vesto-go` (default `vesto-shared`) for container-to-container DNS.
- `HOST` should be `0.0.0.0` and `PORT` should match `APP_CONTAINER_PORT`.
- `NUXT_DATABASE_PATH` should be `/data/vesto-v2.db` for persistent SQLite storage.
- `NUXT_VESTO_GO_BASE_URL` can use shared Docker DNS (`http://vesto-api:8080`) when both stacks are on `SHARED_DOCKER_NETWORK`.
- Every route except `/api/healthz`, static assets and the sign-in page and endpoints needs a
  sign-in: a session from `/login` (passkey or `NUXT_AUTH_USER` / `NUXT_AUTH_PASSWORD`), or HTTP
  Basic on `/api/*`. `NUXT_APP_SECRET` seals the session cookie. See
  [deploy/RUNBOOK.md](./deploy/RUNBOOK.md#auth).
- `BACKUP_RETENTION_DAYS` (default `14`) and `BACKUP_INTERVAL_SECS` (default `86400`) control snapshots.
  The off-site copy reads R2 credentials from `.env.offsite`; see `deploy/offsite.env.example`.

### Deploy behavior
- Pulls and starts `ghcr.io/<owner>/vesto-v2:sha-<commit>` plus the `backup`, `snapshot` and `offsite` sidecars.
- Persists SQLite data under `${NAS_DEPLOY_PATH}/data` and snapshots under `${NAS_DEPLOY_PATH}/backups`.
- Performs bounded health check on `http://127.0.0.1:${APP_PORT}/api/healthz` (public).
- Automatically rolls back to previous image tag if health check fails.
- Restore procedure: [deploy/RUNBOOK.md](./deploy/RUNBOOK.md).
