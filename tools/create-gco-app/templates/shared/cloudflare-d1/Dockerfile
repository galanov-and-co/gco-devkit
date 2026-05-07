# syntax=docker/dockerfile:1
# Build context: project root (required for pnpm workspace package resolution)
# Lightweight image for running D1 migrations via wrangler.

FROM node:24-slim

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable

WORKDIR /app

# Copy workspace manifests needed for dependency resolution
COPY pnpm-workspace.yaml ./
COPY package.json pnpm-lock.yaml ./

# Copy internal package manifests (workspace:* dependencies)
COPY packages/ ./packages/
COPY cloudflare/d1/ ./cloudflare/d1/

# Install D1 dependencies (wrangler is a devDependency of @d1/main)
RUN pnpm install --frozen-lockfile --filter ./cloudflare/d1/main...

WORKDIR /app/cloudflare/d1/main

RUN mkdir -p /app/cloudflare/.wrangler && chown node:node /app/cloudflare/.wrangler

USER node

CMD ["pnpm", "wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", "../../.wrangler"]
