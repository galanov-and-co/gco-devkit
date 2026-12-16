# syntax=docker/dockerfile:1.29

# Base: Microsoft Playwright container — pre-installed Chromium/Firefox/WebKit,
# system fonts, and the Linux deps required for deterministic screenshots.
# Pin EXACTLY matches the version the create-gco-app website template uses
# (templates/components/website/package.json.eta `@playwright/test` catalog
# entry). Renovate bumps this in lock-step with the template via the `docker`
# manager on FROM lines.
FROM mcr.microsoft.com/playwright:v1.65.2

# pnpm via corepack — pinned to the EXACT version every scaffold takes its
# `packageManager` from, `tools/create-gco-app/dependencies/package-manager/package.json`;
# create-gco-app's `package-manager-alignment.test.ts` fails when they differ.
# Renovate's dockerfile manager does not read an ARG: the regex manager in this
# repository's `renovate.json` reads the annotated ARG below, and its `pnpm`
# group moves it in the same pull request as that pin.
#
# Corepack's cache lives in COREPACK_HOME under /opt, not in root's
# `/root/.cache/node/corepack`: `/root` is `drwx------`, and the create-gco-app
# scripts run this image as the caller's uid (`--user "$(id -u):$(id -g)"`),
# which could not reach a cache under it.
# `a+rwX` lets any uid run the pnpm baked here offline AND lets corepack add
# another version when the project's `packageManager` pins a different pnpm
# (Renovate bumps each product's pin on its own schedule). Every run is
# `--rm`, so a write lands in that container's layer only.
# `pnpm --version` comes before the `chmod`: the package corepack prepares is a
# wrapper that downloads pnpm's native binary beside itself on its first run, so
# without that run here every container would download it, and none offline.
#
# The base's Node (26 from Playwright 1.65) no longer bundles corepack, so it is
# installed explicitly, pinned like create-gco-app's `COREPACK_VERSION`. The base's
# global yarn 1 goes first: corepack ships its own `yarn` shim, and npm refuses to
# overwrite the base's `/usr/bin/yarn`. Nothing in a VRT run uses yarn.
# renovate: datasource=npm depName=corepack
ARG COREPACK_VERSION=0.36.0
# renovate: datasource=npm depName=pnpm
ARG PNPM_VERSION=12.27.0
ENV COREPACK_HOME=/opt/corepack
RUN npm uninstall --global yarn \
 && npm install --global corepack@${COREPACK_VERSION} \
 && corepack enable \
 && corepack prepare pnpm@${PNPM_VERSION} --activate \
 && pnpm --version \
 && chmod -R a+rwX "$COREPACK_HOME"

# A tiny static file server used by playwright.vrt.config.ts as the
# `webServer.command`. Bundled in the image so the VRT run NEVER touches
# the host's node_modules' platform-specific native binaries (e.g.
# rollup's `@rollup/rollup-linux-*` optional dep), which a macOS host's
# pnpm install wouldn't have populated.
#
# Globally installed via the base image's bundled `npm` (NOT via pnpm —
# we don't want a workspace-aware install here).
RUN npm install --global serve@14.2.5 \
 && serve --version

# pnpm runs a "deps status check" before `pnpm exec` / `pnpm run` that
# triggers `pnpm install` if it thinks node_modules is stale. The host is
# responsible for `pnpm install` — the container should NEVER reinstall.
# It also avoids needing the host's npm.pkg.github.com auth inside the image.
ENV PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false
# Avoid pnpm interactively prompting to purge node_modules when it sees
# arch/platform skew between host and container.
ENV PNPM_CONFIG_CONFIRM_MODULES_PURGE=false
# Force pnpm into non-interactive mode (a belt-and-suspenders for CI=true).
ENV CI=true

# /work is the mount point user scripts target; create-gco-app's `vrt:check`
# script mounts the scaffold workspace ROOT here so pnpm symlinks resolve.
WORKDIR /work

# The image has no entrypoint of its own — scaffold scripts invoke
# `pnpm exec playwright test --config=playwright.vrt.config.ts` directly.
#
# The caller supplies the uid; the image bakes in no `USER`. Every invocation
# bind-mounts the caller's workspace at /work and writes back into it
# (`.vrt/html-report/` and `.vrt/test-artifacts/` on `vrt:check`, the baseline
# PNGs on `vrt:update`), so the container must run as the uid that owns that
# workspace, which only the call site knows. The create-gco-app scripts pass
# `--user "$(id -u):$(id -g)"`: see `vrt:check` / `vrt:update` in
# `tools/create-gco-app/templates/components/website/package.json.eta`. On a
# Linux host a run as root left root-owned files the user could not delete
# (gco-devkit#1306); Docker Desktop on macOS maps every write to the host user
# either way, so there the flag changes no file ownership. Projects whose scripts
# predate the flag still run as root, which this image also supports.
#
# Any uid works, including one with no passwd entry (HOME=/): pnpm comes from
# the COREPACK_HOME cache above, writable by all, the browsers sit in the
# world-readable /ms-playwright, and nothing else writes outside /work and /tmp.
#
# nosemgrep: dockerfile.security.missing-user.missing-user
CMD ["pnpm", "--version"]
