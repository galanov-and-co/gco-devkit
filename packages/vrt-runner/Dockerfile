# syntax=docker/dockerfile:1.25

# Base: Microsoft Playwright container — pre-installed Chromium/Firefox/WebKit,
# system fonts, and the Linux deps required for deterministic screenshots.
# Pin EXACTLY matches the version the create-gco-app frontend template uses
# (templates/components/frontend/package.json.eta `@playwright/test` catalog
# entry). Renovate bumps this in lock-step with the template via the `docker`
# manager on FROM lines.
FROM mcr.microsoft.com/playwright:v1.59.1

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
CMD ["pnpm", "--version"]
