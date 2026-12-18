# Deploying AssetMon

Two deployables from one monorepo: a NestJS **API** (port 4000) and a Next.js **web**
app (port 4001). The database is PostgreSQL — managed, not on the app host.

Target today is `box-ratnesh`, a shared AWS box that also runs another app behind one
Caddy. The rules that follow from sharing it are in `docs/aws-deploy-plan.md`; the
short version is: **publish no host ports, prune nothing globally, and never touch the
other app.**

---

## Local

```bash
docker compose -f docker-compose.dev.yml -f docker-compose.local.yml up -d db
npm -w @assetmon/db run migrate:deploy
npm run api:dev          # :4000
npm run web:dev          # :4001
```

Before any deploy: `npm run verify` — tenant-safety guards, TypeScript for both apps,
and the unit tests. It must be green.

---

## What has to be true before a deploy

1. **Hostnames are final.** `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SITE_URL` are compiled
   into the web bundle by `next build`. They are build args, not runtime env. Changing
   either means rebuilding the web image — restarting it does nothing.
2. **The browser calls the API directly.** The session lives in `localStorage` and the
   dashboard is client-rendered, so the API needs its own public hostname and
   certificate. One subdomain is not enough.
3. **Five secrets are fail-closed in production** (`apps/api/src/main.ts`):
   `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_MFA_TICKET_SECRET`, `OTP_PEPPER`,
   `ENCRYPTION_KEY`. Each ≥32 chars, all five distinct, or the API refuses to start.
   `openssl rand -hex 32` satisfies both.
4. **The database must be case-sensitive.** Search asks for case-insensitivity per query
   (`mode: 'insensitive'`). A case-insensitive collation would silently change matching
   and unique enforcement. The Postgres default is correct — do not override it.
5. Razorpay and SMTP are **optional**: both sit behind presence checks, so the app runs
   without them with billing and email inert. Login does not need email — tenant MFA is
   off by default.

---

## Deploy to the box

```bash
cd /srv/apps/assetmon
git pull
docker compose run --rm api npm -w @assetmon/db run migrate:deploy </dev/null
docker compose up -d --build
docker compose ps          # wait for both healthy
```

`.env` (app secrets) and `.env.db` (DATABASE_URL, written by the admin) both live in that
directory at mode 600 and are not in git. `compose.yaml` loads both.

The web image needs its URLs at build time:

```bash
NEXT_PUBLIC_API_URL=https://assetm-api.cinuteinfomedia.com \
NEXT_PUBLIC_SITE_URL=https://assetm.cinuteinfomedia.com \
docker compose up -d --build
```

Caddy routes to the containers by network alias — `assetmon-web:4001` and
`assetmon-api:4000` — over the external `web` network. After editing the Caddyfile:

```bash
docker compose -f /srv/caddy/compose.yaml exec caddy caddy validate --config /etc/caddy/Caddyfile
docker compose -f /srv/caddy/compose.yaml exec caddy caddy reload   --config /etc/caddy/Caddyfile
```

### Verify both apps, not just this one

```bash
curl -fsS https://task.cinuteinfomedia.com/api/health      # the other app must still be fine
curl -fsS https://assetm-api.cinuteinfomedia.com/api/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://assetm.cinuteinfomedia.com/
free -m; docker stats --no-stream
```

---

## Rollback

```bash
cd /srv/apps/assetmon
docker compose down          # NEVER -v: that destroys the uploads volume
git checkout <previous-sha>
NEXT_PUBLIC_API_URL=… NEXT_PUBLIC_SITE_URL=… docker compose up -d --build
```

Caddy is rolled back separately: restore the `Caddyfile.bak-*` taken before the edit and
reload. Nothing in this app's deploy touches the other app, its images, its volume or the
shared Caddy container itself.

A schema change cannot be rolled back by redeploying old code. Migrations are forward-only
here, and **a column drop needs the new code deployed first** — Prisma selects an explicit
column list, and `jwt-auth.guard.ts` reads `Tenant` on every authenticated request, so
dropping a column under old code takes the whole API down rather than one route.

---

## Things that have bitten before

- **`docker compose up -d` without `--build` reuses whatever image is tagged for the
  project**, across branches and sessions. It has silently run month-old code. Always
  `--build`, and confirm from inside the container if a result looks wrong.
- **`docker compose exec -T` reads stdin.** In a script piped to a shell it swallows the
  rest of the script and exits 0 with no output. Pass the script as a file, or add
  `</dev/null` to each exec.
- **Never run `docker compose config` on the box.** It expands `env_file` and prints every
  secret in `.env` and `.env.db` to the terminal — which is recorded. Use it locally only,
  and only against throwaway values.
- **This repo has two compose files and Compose prefers the wrong one.** `compose.yaml` is
  the box's; `docker-compose.dev.yml` + `docker-compose.local.yml` are for local development.
  A bare `docker compose` in the repo root picks `compose.yaml`. Locally it then fails on
  the required `NEXT_PUBLIC_*` build args or the missing external `web` network — loudly,
  not silently — but the fix is to keep passing the files explicitly:
  `docker compose -f docker-compose.dev.yml -f docker-compose.local.yml …`. `run-local.sh` and
  `verify-deploy.sh` already do.
- **Uploads live on a volume** (`UPLOAD_DIR`, `/app/uploads`). RDS backups do not cover it.
- Memory ceilings are 512m per service. The box budget assumes the whole machine stays
  under ~3 GB.
