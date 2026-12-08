# AssetMon → box-ratnesh: deploy plan

Written 2026-12-04, after read-only checks only. **Nothing has been changed on the box.**
Awaiting an explicit "yes" before step C.

Decisions taken by the owner: hostnames `assetm` + `assetm-api`; email via Brevo/SendGrid
(not SES, not Resend); Razorpay **paused**.

---

## What the read-only pass found

| | |
|---|---|
| RAM | 3824 MB total, **2828 available**. Committed limits today: Bosster 768m + Caddy 256m = **1024m**. Actual use: 132 + 18 MiB |
| Disk | 24 G free of 38 G |
| Arch | `aarch64` · Docker 29.10.1 · Compose v5.8.1 · network `web` exists |
| Caddyfile | one block (`task.cinuteinfomedia.com → bosster:3000`) |
| `/srv/apps/assetmon` | **only `.env.db`** (600, ratnesh, key `DATABASE_URL`). No checkout, no `.env` |

**The RDS database is already provisioned.** No admin request is needed for it — the original
brief assumed otherwise.

**Two corrections to the master prompt:**
1. The repo moved on 2026-11-30. It is now **`github.com/TestriqQA/Asset-Mon`**, not
   `TestriqQA-Lab`. The deploy key goes on the new repo.
2. Node: the master prompt says pick 22 LTS. Today the Dockerfile says 20, CI says 22,
   `engines` says `>=20.19`. **Standardising on 22.**

---

## Facts that drive the design

- **The browser calls the API directly.** The session is in `localStorage` and every dashboard
  page is `'use client'`. So the API needs its own public hostname and certificate — one
  subdomain is not enough.
- **`NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SITE_URL` are baked into the web bundle at build
  time.** The hostnames must be final before the web image is built; changing them later means
  a full rebuild.
- **Five secrets are fail-closed in production** (`apps/api/src/main.ts:45`): `JWT_ACCESS_SECRET`,
  `JWT_REFRESH_SECRET`, `JWT_MFA_TICKET_SECRET`, `OTP_PEPPER`, `ENCRYPTION_KEY`. Each must be
  ≥32 chars and all five must be **distinct**. `openssl rand -hex 32` satisfies both.
- **Razorpay and SMTP are optional at boot.** Razorpay sits behind an `enabled` flag; the mailer
  behind `if (SMTP_HOST)`. The app starts and works without either — billing and email are just
  inert. So pausing Razorpay is safe.
- **Login does NOT need email.** Tenant MFA is off by default, so the first admin can sign up and
  log in with no working mailer. Email only gates MFA enrolment, invites and notifications.
- `output: 'standalone'` is already set in `apps/web/next.config.js`.
- The API already serves `/api/health`. **The web app has no health endpoint** — one is needed
  for the compose healthcheck.

---

## A. Changes made locally, on a branch (no box involvement)

Branch: `deploy/aws-box`.

1. **`apps/web/Dockerfile`** — new. Multi-stage, `node:22-bookworm-slim` (multi-arch, so arm64 is
   fine), builds with the standalone output and copies only `.next/standalone`, `.next/static`
   and `public`. Takes `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SITE_URL` as build args, because
   they bake in.
2. **`apps/api/Dockerfile`** — change `node:20-bookworm-slim` → `node:22-bookworm-slim` in both
   stages, so there is one Node version across the repo. Also pin CI to the same.
3. **`apps/web/src/app/api/health/route.ts`** — new, returns 200. Only so compose can health-check
   the web container.
4. **`compose.yaml`** at the repo root — new, for the box. Detailed below.
5. **`.dockerignore`** — check the existing one also excludes what the web build does not need.
6. **`.env.example`** — add the five secrets it is currently missing (`ENCRYPTION_KEY`,
   `JWT_MFA_TICKET_SECRET`, `OTP_PEPPER`, `OTP_PEPPER_VERSION`, `TRUST_PROXY_HOPS`). This gap is
   pre-existing and would bite anyone cloning fresh.
7. **`DEPLOY.md`** — run/deploy/rollback steps, as the master prompt requires.

Nothing here touches the box. All of it is reviewable as a diff before anything is deployed.

### compose.yaml shape

```yaml
name: assetmon                 # fixed, and not bosster*
services:
  api:
    build: { context: ., dockerfile: apps/api/Dockerfile }
    restart: unless-stopped
    env_file: [.env, .env.db]  # .env.db is the admin's, untouched
    mem_limit: 512m
    networks: { web: { aliases: [assetmon-api] } }
    volumes: [uploads:/app/uploads]
    healthcheck: curl -fsS http://localhost:4000/api/health
    logging: json-file, max-size 10m, max-file 3
  web:
    build:
      context: .
      dockerfile: apps/web/Dockerfile
      args: { NEXT_PUBLIC_API_URL, NEXT_PUBLIC_SITE_URL }
    restart: unless-stopped
    mem_limit: 512m
    networks: { web: { aliases: [assetmon-web] } }
    healthcheck: curl -fsS http://localhost:4001/api/health
    logging: json-file, max-size 10m, max-file 3
volumes: { uploads: }
networks: { web: { external: true } }
```

**No `ports:` on either service** — Caddy is the only thing publishing. Memory ceiling added:
**1024m**, taking the box's committed total to 2048m of 3824m. Measured steady use will be far
lower (API 155 MiB under light load).

---

## B. DNS — you do this in Hostinger

Two A records, both to `43.205.227.193`. Name field without the domain suffix:

| Type | Name | Value | TTL |
|---|---|---|---|
| A | `assetm` | `43.205.227.193` | default |
| A | `assetm-api` | `43.205.227.193` | default |

Touch nothing else — `task`, `storycraft`, `trendly`, the Resend records, MX and the root stay
as they are.

Caddy only issues certificates once DNS resolves, so do this **before** step C6.

---

## C. Box commands — in order, after your "yes"

Each is shown so you can read it before it runs. Nothing before C2 writes anything.

**C1. Pre-flight (read-only).** Confirm no Bosster build is in flight before we compete for CPU:
```bash
docker ps
systemctl is-active actions.runner.TestriqQA-bosster0.1.box-ratnesh
free -m; df -h /
```

**C2. Deploy key** (read-only key, new repo):
```bash
ssh-keygen -t ed25519 -f ~/.ssh/deploy_assetmon -N "" -C "box-ratnesh deploy assetmon"
cat ~/.ssh/deploy_assetmon.pub
```
The public key then goes into **`TestriqQA/Asset-Mon` → Settings → Deploy keys → Add**, read-only.
Then append to `~/.ssh/config` (append, never replace):
```
Host github-assetmon
    HostName github.com
    IdentityFile ~/.ssh/deploy_assetmon
    IdentitiesOnly yes
```

**C3. Checkout without clobbering `.env.db`.** The directory is not empty, so clone elsewhere and
move the git data in:
```bash
git clone --branch deploy/aws-box git@github-assetmon:TestriqQA/Asset-Mon.git /tmp/assetmon-src
mv /tmp/assetmon-src/.git /srv/apps/assetmon/
cd /srv/apps/assetmon && git checkout -- . && git status
rm -rf /tmp/assetmon-src
```
`.env.db` is untracked, so it survives. `git status` must show a clean tree and the file still there.

**C4. `.env`** — generated on the box, never printed:
```bash
cd /srv/apps/assetmon
cp .env.production.example .env && chmod 600 .env

# Six generated secrets, not five. BREAKGLASS_TOKEN is in the template as the
# literal string CHANGE_ME_openssl_rand_hex_32, and assertSecretsOrWarn does not
# check it — only the five auth secrets. Left as shipped it is a committed, public
# value, and it is the one control that is supposed to make DB access alone
# insufficient to clear a locked-out operator's MFA.
for k in JWT_ACCESS_SECRET JWT_REFRESH_SECRET JWT_MFA_TICKET_SECRET OTP_PEPPER ENCRYPTION_KEY BREAKGLASS_TOKEN; do
  sed -i "s|^$k=.*|$k=$(openssl rand -hex 32)|" .env
done

sed -i "s|^NODE_ENV=.*|NODE_ENV=production|"              .env
sed -i "s|^API_PORT=.*|API_PORT=4000|"                    .env
sed -i "s|^WEB_ORIGIN=.*|WEB_ORIGIN=https://assetm.cinuteinfomedia.com|" .env
sed -i "s|^UPLOAD_DIR=.*|UPLOAD_DIR=/app/uploads|"        .env
sed -i "s|^TRUST_PROXY_HOPS=.*|TRUST_PROXY_HOPS=1|"       .env
sed -i "s|^OTP_PEPPER_VERSION=.*|OTP_PEPPER_VERSION=1|"   .env
sed -i '/^RAZORPAY_/d' .env        # paused
sed -i '/^SMTP_/d'     .env        # added once a working key exists

# The template's DATABASE_URL placeholder points at localhost. Compose loads
# .env before .env.db, so the real value would win on env_file ordering alone —
# but that is a silent dependency on load order, and reordering the two lines in
# compose.yaml would point the API at a database that must never exist on this
# box. Delete the placeholder so .env.db is the only source.
sed -i '/^DATABASE_URL=/d' .env

# CATALOG_DATABASE_URL is left over from the two-database era. Nothing in the
# running app reads it (global-prisma.service.ts), and main.ts only warns when it
# is absent. But platform-bootstrap-admin.js REQUIRES it, and that CLI loads
# repoRoot/.env alone — it never sees .env.db. Left as the placeholder it would
# dial localhost:5432 and fail on a connection error rather than the clear
# "is not set" message, and the first platform operator could not be created.
# Derive it from .env.db so the two cannot diverge, printing neither.
sed -i '/^CATALOG_DATABASE_URL=/d' .env
grep -m1 '^DATABASE_URL=' .env.db | tr -d '\r' \
  | sed 's|^DATABASE_URL=|CATALOG_DATABASE_URL=|' >> .env
```
Then these three checks, which print counts and never values:
```bash
grep -c . .env                                      # non-empty lines
grep -c '^CATALOG_DATABASE_URL=postgresql://' .env  # must be 1
grep -cE 'CHANGE_ME|USER:PASS|DBNAME' .env          # must be 0
grep -c $'\r' .env                                  # must be 0
```
The template ships eight placeholder lines; the third check is what proves none of
them survived.

The `tr -d '\r'` above is not defensive padding. `.env.db` is written by hand, and a
Windows paste has put a CR in a file here before. Linux `grep` keeps that CR and it
would be appended into `CATALOG_DATABASE_URL`, making the bootstrap CLI dial a
hostname with a trailing carriage return — which resolves to nothing and reports a
connection error that says nothing about the cause. This could not be reproduced
locally: Git Bash's GNU grep 3.0 strips the CR itself, so a local test passes whether
the guard is there or not. Hence the fourth check, which runs on the box where it
means something. `DATABASE_URL` is deliberately absent from `.env` — it comes from
`.env.db`, which stays untouched.

**C5. Migrate, then build and start:**
```bash
cd /srv/apps/assetmon
docker compose run --rm api npm -w @assetmon/db run migrate:deploy </dev/null
docker compose up -d --build
docker compose ps
```
The build is the slow part on 2 burstable arm cores. One build, nothing else running.

**C6. Caddy — back up first, then add below the existing block:**
```bash
cp /srv/caddy/conf/Caddyfile /srv/caddy/conf/Caddyfile.bak-$(date +%Y%m%d-%H%M)
```
Append:
```
assetm.cinuteinfomedia.com {
	encode zstd gzip
	reverse_proxy assetmon-web:4001
}

assetm-api.cinuteinfomedia.com {
	encode zstd gzip
	reverse_proxy assetmon-api:4000
}
```
Then:
```bash
docker compose -f /srv/caddy/compose.yaml exec caddy caddy validate --config /etc/caddy/Caddyfile
docker compose -f /srv/caddy/compose.yaml exec caddy caddy reload   --config /etc/caddy/Caddyfile
```

**C7. Verify BOTH apps:**
```bash
curl -fsS https://task.cinuteinfomedia.com/api/health   # Bosster must still be fine
curl -fsS https://assetm-api.cinuteinfomedia.com/api/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://assetm.cinuteinfomedia.com/
free -m; docker stats --no-stream
```

---

## D. Rollback

- App only: `cd /srv/apps/assetmon && docker compose down` (no `-v` — that would destroy uploads).
  Bosster and Caddy are untouched by this.
- Caddy: restore the `.bak-*` file and reload. The backup is taken in C6 for exactly this.
- Nothing in this plan modifies Bosster, its images, its volume, the runner, or the crontab.

---

## E. Still open

1. **The Brevo key is probably dead.** It was last rotated 2026-08-14, and Brevo expires SMTP keys
   after 90 days of **inactivity** regardless of their stated expiry. AssetMon has sent nothing
   since October. Expect to generate a fresh key (or a SendGrid one) before email works. Not a
   deploy blocker — login does not need email.
2. **One admin request is still needed**, and only one: **backups for the `uploads` volume.**
   RDS is backed up by AWS; this volume is not. Draft below.
3. **Auto-deploy** stays out of scope. First deploy is manual, as the rules require.
4. **Razorpay** paused — billing pages will be inert until the keys are added.

### Draft message for Prakash

> Hi Prakash — AssetMon is going live on box-ratnesh at `assetm.cinuteinfomedia.com` (web) and
> `assetm-api.cinuteinfomedia.com` (API). The RDS database and `.env.db` you set up are in place,
> thank you — nothing more needed there.
>
> One request: AssetMon stores user-uploaded files (asset photos, workspace logos) in a Docker
> named volume, `assetmon_uploads`, on the box. RDS covers the database but not this volume.
> Could we get it into a backup schedule? It will be small to begin with — the app has no real
> data yet.
>
> Not urgent, and no cost impact expected beyond the storage itself. No other AWS changes are
> needed: no new ports, no SES (we are using an external SMTP provider for now), and no runner —
> the first deploy is manual.
