# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
# AssetMon web (Next.js) — multi-stage build for the monorepo.
# Build context MUST be the repo root:  docker build -f apps/web/Dockerfile .
# ---------------------------------------------------------------------------

# ---- build stage ----
FROM node:22-bookworm-slim AS builder
WORKDIR /app
# OpenSSL is required by Prisma, which the root postinstall generates.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

# Manifests first, for layer caching. The Prisma schema and config come along
# because the root package.json runs `prisma generate` as a postinstall, so
# `npm install` fails outright without them.
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/prisma.config.ts packages/db/
COPY packages/db/prisma packages/db/prisma
COPY packages/shared/package.json packages/shared/
RUN npm install

COPY . .

# NEXT_PUBLIC_* are compiled INTO the bundle by `next build`, so they have to be
# present at build time and cannot be supplied at runtime. That is why they are
# ARGs here rather than ENVs in the runner stage: changing either of these means
# rebuilding this image, not restarting the container.
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_SITE_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL

# The generated Prisma client is .dockerignore'd, so it must be produced here or
# the type-check inside `next build` fails on the missing @assetmon/db module.
RUN npm -w @assetmon/db run generate
RUN npm -w @assetmon/web run build

# ---- runtime stage ----
FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
# Next's own server reads PORT; 4001 keeps it the same inside and outside.
ENV PORT=4001
# The standalone server takes its BIND ADDRESS from HOSTNAME, and Docker sets
# HOSTNAME to the container id. Left alone it therefore binds only the container's
# own address — measured: `- Local: http://2fd980b8a0a8:4001`, one listener on
# 172.18.0.5:4001 and nothing on 127.0.0.1. Other containers still reach it by
# network alias, so the app works and only the loopback probe fails, which is the
# worst shape for this: compose reports the service unhealthy forever while it is
# in fact serving. 0.0.0.0 is not a wider exposure here — this image publishes no
# host port, so it is reachable on the compose network either way.
ENV HOSTNAME=0.0.0.0

# `output: "standalone"` (apps/web/next.config.js) emits a self-contained server
# with only the modules actually reached — so no npm install here, and no full
# dependency tree in the image. Static assets and public/ are NOT included in
# that trace and have to be copied alongside it.
COPY --from=builder /app/apps/web/.next/standalone ./
COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder /app/apps/web/public ./apps/web/public

EXPOSE 4001
CMD ["node", "apps/web/server.js"]
