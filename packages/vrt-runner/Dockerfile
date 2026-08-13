# syntax=docker/dockerfile:1.25

# Base: Microsoft Playwright container — pre-installed Chromium/Firefox/WebKit,
# system fonts, and the Linux deps required for deterministic screenshots.
# Pin EXACTLY matches the version the create-gco-app frontend template uses
# (templates/components/frontend/package.json.eta `@playwright/test` catalog
# entry). Renovate bumps this in lock-step with the template via the `docker`
# manager on FROM lines.
FROM mcr.microsoft.com/playwright:v1.61.1

# pnpm via corepack — pinned to the EXACT version the scaffold root pins in
# `tools/create-gco-app/templates/root/package.json.eta` `packageManager` field.
# Renovate's built-in dockerfile manager tracks the ARG annotation below.
# renovate: datasource=npm depName=pnpm
ARG PNPM_VERSION=11.1.2
RUN corepack enable \
 && corepack prepare pnpm@${PNPM_VERSION} --activate \
 && pnpm --version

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

# pnpm 11 runs a "deps status check" before `pnpm exec` / `pnpm run` that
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
# No `USER` — deliberate. Two reasons, the first decisive.
#
# 1. A non-root USER cannot reach the pnpm pinned above. `corepack prepare`
#    caches into root's `/root/.cache/node/corepack`, and `/root` is `drwx------`.
#    Measured in this exact base image: as root, `pnpm --version` is `11.1.2`; as
#    `pwuser` the cache is unreachable, corepack falls back to the NETWORK and
#    resolves `11.21.0`. That silently defeats the version pin this file documents
#    as exactly matching the scaffold root, and the "the container should NEVER
#    reinstall" intent stated ten lines above. Baking in a USER would ship an
#    image that downloads a different pnpm at run time.
#
# 2. The right uid is a property of the CALL SITE, not of the image. Every
#    invocation bind-mounts the caller's workspace at /work and writes back into
#    it — playwright's `.vrt/html-report/` and `.vrt/test-artifacts/` on
#    `vrt:check`, the committed baseline PNGs on `vrt:update` — and no caller
#    passes `--user`: see the `vrt:check` / `vrt:update` scripts in
#    `tools/create-gco-app/templates/components/frontend/package.json.eta` and the
#    `Run Visual Regression Tests` step in `.github/workflows/gco-frontend-ci.yml`.
#    Measured: `pwuser` is uid 1001, which happens to match a GitHub-hosted
#    runner's checkout owner but not a Linux workstation's usual 1000, and Docker
#    Desktop on macOS maps ownership and is insensitive either way. So a baked-in
#    uid is correct only for the hosts that happen to match it.
#
# The cost of getting either wrong is not local: this image ships on a floating
# `v2` tag that consuming projects resolve at run time, so it lands in THEIR CI,
# which devkit's own checks cannot see.
#
# What is left exposed, stated honestly rather than minimised: the container
# publishes no port and is `--rm` per run, but both call sites pass `--ipc=host`,
# which deliberately shares the host's IPC namespace — so this is not an isolated
# container running as root, it is a partly-isolated one. The hardening that fits
# is `--user "$(id -u):$(id -g)"` at the call site, where the uid IS known and the
# corepack cache can be seeded for it; `$VRT_DOCKER_EXTRA_ARGS` in those scripts
# is the existing hook. Moving every caller onto it is its own change with its own
# blast radius, not a side effect of a scanner finding.
#
# nosemgrep: dockerfile.security.missing-user.missing-user
CMD ["pnpm", "--version"]
