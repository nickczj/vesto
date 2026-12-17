# Vesto NAS runbook

Operational procedures for the `vesto-v2` stack on the UGREEN NAS.
Deploy path in this estate: `/home/nick/services/vesto` (the GitHub Actions
secret `NAS_DEPLOY_PATH` points at it).

## Layout

| Path | Contents |
| --- | --- |
| `data/vesto-v2.db` (+ `-wal`, `-shm`) | Live SQLite database, mounted into the app |
| `backups/vesto-v2-<timestamp>.db` | Consistent snapshots, written by the `backup` service |
| `data/restore-archive/` | Automatic copy of the database taken before a restore |
| `.env` | Runtime secrets and ports (not in git) |
| `.env.offsite` | R2 credentials and the Home Assistant webhook (not in git) |
| `deploy/restic-password` | Restic repository password, 0600 (not in git) |
| `deploy/offsite.sh` | The off-site job, synced by the deploy |

## Image references

The deploy workflow passes `IMAGE_REPO` and `IMAGE_TAG=sha-<commit>` to
`deploy.sh`; those values take precedence over `.env`. The compose files fall
back to `ghcr.io/nickczj/vesto-v2:main` and `ghcr.io/nickczj/vesto-go:main`, so
the manual commands in this runbook work without exporting the image reference.
A manual `up -d` therefore uses the `main` tag; CI deployments still pin the
commit tag. The NAS `.env` may carry the same values for manual commands; CI
passes the commit tag and overrides them either way.

## Why not `cp`

SQLite runs in WAL mode. On 2026-11-16 the live `vesto-v2.db` was 4 KB while
`vesto-v2.db-wal` held 811 KB — copying only the `.db` file would have produced
an empty portfolio. The `backup` service uses SQLite's online backup API
(`better-sqlite3` `db.backup()`), verifies `PRAGMA integrity_check` and row
counts, then converts the snapshot to a single non-WAL file.

## Snapshots

The `backup` sidecar runs on the app image and takes one snapshot immediately on
start, then every `BACKUP_INTERVAL_SECS` (default 86400). It keeps
`BACKUP_RETENTION_DAYS` (default 14) of history.

```sh
cd /home/nick/services/vesto/deploy
docker compose --project-name vesto-v2 --env-file ../.env -f docker-compose.nas.yml logs --tail=20 backup
ls -lh ../backups
```

Manual snapshot without waiting for the timer:

```sh
cd /home/nick/services/vesto
docker compose --project-name vesto-v2 --env-file .env -f deploy/docker-compose.nas.yml \
  run --rm --no-deps backup node /app/scripts/backup-db.mjs --once
```

## Valuation history

The `snapshot` sidecar runs on the app image and calls authenticated
`POST /api/snapshots` once per SGT date at 08:00 (00:00 UTC). It retries for up
to `SNAPSHOT_RETRY_MINUTES` (default 120) while FX or a provider is unavailable,
and it catches up on startup if today's row is missing or incomplete. The app
owns the valuation logic; the sidecar owns no data and has no volume.

- One row per `as_of_date` in `valuation_history`. A complete day is final; an
  incomplete day may be improved by retries. `?force=always` overwrites.
- There is no backfill. A missed day stays missing.
- The chart and portfolio drawdown use complete days only; incomplete days are
  stored and counted but excluded.

```sh
cd /home/nick/services/vesto/deploy
docker compose --project-name vesto-v2 --env-file ../.env -f docker-compose.nas.yml logs --tail=30 snapshot

cd /home/nick/services/vesto
sqlite3 data/vesto-v2.db "SELECT as_of_date, net_worth_sgd, unpriced, is_complete FROM valuation_history ORDER BY as_of_date DESC LIMIT 7;"
```

Manual capture (runs one attempt with retries, useful after a restart):

```sh
cd /home/nick/services/vesto
docker compose --project-name vesto-v2 --env-file .env -f deploy/docker-compose.nas.yml \
  run --rm --no-deps snapshot node /app/scripts/valuation-snapshot.mjs --once
```

## Restore

Pick a snapshot and run the restore script from the deploy directory. It
verifies the snapshot, stops the app and backup containers, archives the current
database (all three files), installs the snapshot, starts the stack and waits
for `/api/healthz`.

```sh
cd /home/nick/services/vesto/deploy
./restore-db.sh /home/nick/services/vesto/backups/vesto-v2-2026-11-16T08-40-20-248Z.db
```

If the health check fails, the previous database is in
`../data/restore-archive/vesto-v2.db.<timestamp>`. Stop the stack, copy those
files back, and start it again.

Test the restore path on a copy before relying on it: run a snapshot, copy the
whole `data/` directory to `/tmp`, restore the snapshot, open the app and check
the asset count. Do this at least once per quarter and after any schema change.

## Post-deploy smoke test

Run after any deploy that touches money math, auth, data, or the container layout.

1. `curl -s -o /dev/null -w '%{http_code}\n' https://finance.nickczj.com/api/healthz` → `200`.
2. `/api/assets` without credentials → `401` with no `WWW-Authenticate` header;
   with `-u vesto:<password>` → `200`. `/` without a session → `302` to `/login`
   (see [Auth](#auth)).
3. Load the page. Net worth should match the Excel export or a manual sum.
4. No unexpected `unpriced` badges; if FX is deliberately unavailable, the banner appears.
5. Create, edit and delete a test liability; refresh; the change persists.
6. `docker compose ... logs --tail=20 backup` shows a snapshot with asset/liability counts.
7. `docker compose ... logs --tail=20 snapshot` shows a capture or an `unchanged` day, and the history card renders without an error.
8. After a schema change: restore the pre-deploy snapshot to a scratch copy and compare row counts.

## Off-host copy

The snapshots above live on the same NAS. That protects against app bugs and
bad migrations, not against NAS loss. The Mac mini pulls a second copy twice
daily with `deploy/backup-pull.sh` (launchd label
`com.nick.vesto-backup-pull`), keeping 30 days in `~/Backups/vesto`.

The pull runs on the Mac on purpose: it starts when the Mac is awake, and
launchd runs a missed calendar job on wake. Each file is checked with
`PRAGMA integrity_check` before it is installed, and only snapshots at least two
minutes old are transferred, so a file cannot be caught mid-write. The transfer
uses tar over SSH because macOS openrsync cannot talk to the NAS's rsync 3.4.1.

The job logs in with its own key, `~/.ssh/vesto_pull_ecdsa`, through the
`nas-vesto-pull` alias: port 2224, user `pull`, home-lab's `vesto-backup-ssh`
container. The container mounts the snapshots read-only and answers every
login with the same `find | tar`, so the key can do nothing else. The plist
sets `NAS_HOST`, `NAS_PORT` and `NAS_USER` because the script passes the port
and user on the command line, which beats the alias. The Mac's other SSH keys
ask for Touch ID, so the job can't use them.

Install on the Mac mini. The key has no passphrase; its public half goes in
home-lab's `vesto-backup-ssh/authorized_keys`, and the alias in
`~/.ssh/config`:

```sh
ssh-keygen -t ecdsa -b 384 -N '' -C vesto-backup-pull@nick-mini-m4 -f ~/.ssh/vesto_pull_ecdsa
```

```text
Host nas-vesto-pull
  HostName 192.168.0.228
  Port 2224
  User pull
  IdentityFile ~/.ssh/vesto_pull_ecdsa
  IdentitiesOnly yes
  IdentityAgent none
  ControlPath none
  BatchMode yes
```

Then load the job:

```sh
cp deploy/com.nick.vesto-backup-pull.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.nick.vesto-backup-pull.plist
launchctl kickstart -k gui/$(id -u)/com.nick.vesto-backup-pull
```

Verify:

```sh
tail ~/Library/Logs/vesto-backup-pull.log
ls -lh ~/Backups/vesto
sqlite3 -readonly ~/Backups/vesto/<newest>.db 'PRAGMA integrity_check;'
```

Restore from the Mac copy: copy the chosen file back to the NAS and run
`restore-db.sh` as above.

This is an off-host copy, not an off-site one: both machines are in the same
home. The off-site copy is the `offsite` service below. Never point any backup
job at the live `data/vesto-v2.db`: it runs in WAL mode.

## Off-site backup (Cloudflare R2)

The `offsite` compose service copies `backups/` to a private Cloudflare R2
bucket with restic. It reads only the sidecar snapshots, so it can never catch
the database mid-write, and restic encrypts client-side: R2 stores ciphertext.

- **Cadence:** immediately on start, then every 24 hours.
- **Retention:** 7 daily, 4 weekly, 12 monthly, pruned by restic. Do not add an
  R2 lifecycle rule; it can delete pack files restic still references.
- **Integrity:** `restic check` runs after every backup.
- **Monitoring:** every run posts to a Home Assistant webhook. Failure raises a
  notification immediately; no success for 54 hours raises a stale alert.

### One-time setup

1. Cloudflare dashboard → R2 → create a private bucket, e.g. `vesto-backups`.
2. R2 → Manage API tokens → create a token scoped to that bucket with
   **Object Read & Write**. Keep the Access Key ID and Secret Access Key.
3. On the NAS:

```sh
cd /home/nick/services/vesto
cp deploy/offsite.env.example .env.offsite
chmod 600 .env.offsite
# fill in RESTIC_REPOSITORY, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
# AWS_DEFAULT_REGION=auto and HA_VESTO_WEBHOOK

# repository password: long, random, and also in the password manager
openssl rand -base64 32 > deploy/restic-password
chmod 600 deploy/restic-password
```

The endpoint is `https://<account_id>.r2.cloudflarestorage.com` and the
repository is `s3:` followed by that URL and `/vesto-backups`.

4. Start it. `--force-recreate` matters if the container is already running
   with the empty env file, because compose reads `env_file` only at creation:

```sh
cd deploy
docker compose --project-name vesto-v2 --env-file ../.env \
  -f docker-compose.nas.yml up -d --force-recreate offsite
docker compose --project-name vesto-v2 --env-file ../.env \
  -f docker-compose.nas.yml logs -f offsite
```

Before the config is filled in the log says `not configured ... idling`. After
it, the first run initialises the repository and logs `backup finished`.

### Verify

From `deploy/` on the NAS. `$COMPOSE` keeps the commands copy-pasteable:

```sh
cd /home/nick/services/vesto/deploy
COMPOSE="docker compose --project-name vesto-v2 --env-file ../.env -f docker-compose.nas.yml"

# one run by hand, outside the loop
$COMPOSE exec offsite sh /usr/local/bin/offsite.sh --once

# the repository holds snapshots
$COMPOSE exec offsite restic snapshots

# restore the newest snapshot and check it on the host
$COMPOSE exec offsite restic restore latest --target /tmp/restore
SNAPSHOT=$($COMPOSE exec -T offsite sh -c 'ls /tmp/restore/backups/*.db | tail -1')
docker cp "$($COMPOSE ps -q offsite):${SNAPSHOT}" /tmp/restored-vesto.db
sqlite3 -readonly /tmp/restored-vesto.db \
  'PRAGMA integrity_check; select count(*) from asset_entries;'
rm -f /tmp/restored-vesto.db
```

The `restore` target is inside the container, so the file has to be copied out
before the host's `sqlite3` can open it. Verified 2026-11-17: `ok`, 20 assets,
0 liabilities, latest history row 2026-11-17.

Compare the row count with the live database. Do this once when the service is
set up and again whenever the retention policy changes.

### When the alert fires

| Alert | Meaning | First checks |
| --- | --- | --- |
| Backup failed | The last run could not reach R2, upload, or initialise | `docker compose logs --tail=100 offsite`; R2 token revoked or bucket renamed |
| Backup is stale | No successful run for 54 hours | Is the container running? Is the NAS up? Did the webhook URL change? |

The webhook id is a secret in `.env.offsite` and in the HA automation. The
automation is `local_only`, so the NAS must be on the same LAN.

Losing `deploy/restic-password` makes the off-site copy unreadable. It is the
one secret that must also exist outside this NAS.


## Auth

Browsers sign in at `/login`: with a passkey first, or with the
`NUXT_AUTH_USER` / `NUXT_AUTH_PASSWORD` password as the fallback. A sign-in
sets a sealed, HttpOnly, Secure, SameSite=Lax session cookie. It lasts 30 days
from the last use: the app reseals it at most once a day while it is used.
Scripts keep HTTP Basic on `/api/*`, so the `snapshot` sidecar and the
`curl -u` checks in this runbook work unchanged. The app never sends
`WWW-Authenticate`, so a browser never shows the Basic dialog.

`/api/healthz` and static assets stay public. In production a missing
`NUXT_AUTH_PASSWORD`, or a `NUXT_APP_SECRET` shorter than 32 characters,
returns 503 rather than serving the balance sheet, and `deploy/deploy.sh`
refuses to deploy.

### Rollout: passkeys and the session cookie

1. Before merging, add the session secret to `.env` in the NAS deploy path:
   ```sh
   NUXT_APP_SECRET=<output of: openssl rand -base64 32>
   ```
   nuxt-auth-utils 0.6 derives the cookie key from `NUXT_APP_SECRET`; it does
   not read `NUXT_SESSION_PASSWORD`. Keep `NUXT_AUTH_USER` and
   `NUXT_AUTH_PASSWORD` as they are.
2. Merge. The deploy workflow ships it; the deploy script refuses to run while
   the secret is missing or short.
3. Open https://finance.nickczj.com. It redirects to `/login`. Sign in with the
   password, then open **Account › Passkeys**, choose **Add a passkey**, and
   save it in 1Password.
4. Choose **Account › Sign out**, then **Sign in with passkey** to check it.
5. Run the smoke tests below.

Rollback: redeploy the previous image. It ignores `NUXT_APP_SECRET` and the
`passkeys` table, and asks for Basic auth again.

### Smoke tests

```sh
curl -sS -o /dev/null -w '%{http_code}\n' https://finance.nickczj.com/api/healthz                     # 200
curl -sS -D - -o /dev/null https://finance.nickczj.com/api/assets | grep -iE '^(HTTP|www-authenticate)' # 401, and no WWW-Authenticate line
curl -sS -u vesto:<password> -o /dev/null -w '%{http_code}\n' https://finance.nickczj.com/api/assets  # 200
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://finance.nickczj.com/                 # 302 https://finance.nickczj.com/login
```

### Signing every device out

Sessions live only in the sealed cookie; there is no server-side list to
revoke. To end every session, replace `NUXT_APP_SECRET` in `.env` and
recreate the app container from the deploy path:

```sh
docker compose --project-name vesto-v2 --env-file .env -f deploy/docker-compose.nas.yml \
  up -d --no-deps vesto-v2
```

Passkeys and the password keep working. Removing a passkey under
**Account › Passkeys** stops it signing in, but does not end a session it
already started. Delete it from 1Password as well.

### Lost passkey

Sign in with the password, remove the old passkey under **Account › Passkeys**,
and add a new one.

### Locked out of the password

Five wrong passwords from one address lock password sign-in, on the form and in
Basic headers, for 30 seconds, doubling up to 15 minutes. Behind Traefik every
browser shares Traefik's address, so the lock covers all browsers; the
`snapshot` sidecar connects directly and keeps its own count. A passkey still
signs in. Restarting the app clears the count.

### Passkeys behind the proxy

The RP ID is the hostname the browser used (`finance.nickczj.com`), and the
expected origin is built from the `Host` and `X-Forwarded-Proto` headers
Traefik sends (`https://finance.nickczj.com`). Traefik passes both by default.
If adding or using a passkey fails with "This address cannot use passkeys" or
"Passkey verification failed", check
`docker compose ... logs --tail=50 vesto-v2` for `[auth] passkey ... rejected`
and confirm the router passes the original `Host` header. `NUXT_WEBAUTHN_RP_ID`
pins the RP ID; changing it later strands every passkey registered under the
old one.

## Port binding (done 2026-11-16)

Both apps publish only on loopback, and Traefik reaches them over the `traefik`
Docker network. The LAN can no longer bypass Traefik.

| App | Published | Traefik URL |
| --- | --- | --- |
| `vesto-v2` | `127.0.0.1:42001` | `http://vesto-v2:3000` |
| `vesto-api` | `127.0.0.1:42000` | `http://vesto-api:8080` |
| Postgres | `127.0.0.1:55432` | n/a |

`APP_BIND_IP=127.0.0.1` is set in both `.env` files. The Traefik entries are in
`/home/nick/services/traefik/config/dynamic.yaml`; the file provider watches for
changes. The pre-change config is backed up next to it as
`dynamic.yaml.bak-<timestamp>`.

Verify:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' https://finance.nickczj.com/api/healthz  # 200
curl -sS -o /dev/null -w '%{http_code}\n' https://vesto-go.nickczj.com/healthz     # 200
curl -sS --connect-timeout 3 http://192.168.0.228:42001/api/healthz                # must fail
curl -sS --connect-timeout 3 http://192.168.0.228:42000/healthz                    # must fail
```

Rollback: set `APP_BIND_IP=0.0.0.0` in the affected `.env`, then recreate that
service (`docker compose ... up -d --no-deps <service>`). Restore the old
Traefik URL only if Traefik cannot reach the container by name. A manual
recreate needs the current image reference:

```sh
IMG=$(docker inspect <container> --format '{{.Config.Image}}')
IMAGE_REPO=${IMG%:*} IMAGE_TAG=${IMG##*:} docker compose ... up -d --no-deps <service>
```
