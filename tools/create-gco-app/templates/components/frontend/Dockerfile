# syntax=docker/dockerfile:1
# Build context: project root (required for pnpm workspace package resolution)

# --- Base stage: install dependencies ---
FROM node:24-slim AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable

WORKDIR /app

# Copy workspace manifests needed for dependency resolution
COPY pnpm-workspace.yaml ./
COPY package.json pnpm-lock.yaml ./

# Copy internal package manifests (workspace:* dependencies)
COPY packages/ ./packages/

# Copy frontend manifest
COPY frontend/package.json ./frontend/package.json

# Install all workspace dependencies
RUN pnpm install --frozen-lockfile --filter ./frontend...

# --- Dev stage: run Astro dev server with HMR ---
FROM base AS dev

COPY frontend/ ./frontend/

# Re-link node_modules after source copy (fast — packages already in store from base)
RUN pnpm install --frozen-lockfile --filter ./frontend...

WORKDIR /app/frontend

EXPOSE 4321

# Give the node user ownership so Vite and Astro can write their caches
RUN chown -R node:node /app/frontend

USER node

CMD ["pnpm", "dev", "--host"]

# --- Build stage: compile for production ---
FROM base AS build

COPY frontend/ ./frontend/
RUN pnpm install --frozen-lockfile --filter ./frontend...

WORKDIR /app/frontend

RUN pnpm build
