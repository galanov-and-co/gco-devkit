# vrt-runner

Shared Docker image used by `create-gco-app`-scaffolded projects to run
visual regression tests (VRT) deterministically across developer machines
and CI.

## Image

- Registry: `ghcr.io/galanov-and-co/vrt-runner`
- Base: `mcr.microsoft.com/playwright:v1.59.1` (browsers + fonts + libs)
- Adds: `pnpm` via `corepack prepare pnpm@<pinned> --activate`
- Adds: `serve` (a tiny static-file server) for the playwright `webServer`
- Sets: `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false`,
  `PNPM_CONFIG_CONFIRM_MODULES_PURGE=false`, `CI=true` — so `pnpm exec`
  in a mounted workspace never auto-reinstalls or prompts

The image exists because `mcr.microsoft.com/playwright:*` ships only `npm`
and `yarn` corepack shims. Scaffolded projects use pnpm workspaces, and the
plain Playwright image cannot run `pnpm exec playwright test` out of the box.

The `serve` binary lets `playwright.vrt.config.ts`'s `webServer.command`
publish the static `dist/` build without re-importing Vite/Rollup —
otherwise the run would need the host's platform-specific native binaries
(e.g. `@rollup/rollup-linux-arm64-gnu`) which a macOS host's `pnpm install`
won't have populated.

## Versioning

Each release publishes two tags:

- `vX.Y.Z` — immutable; what Renovate pins by digest in scaffolded projects
- `vX` — floating major tag; what the create-gco-app template references as
  the human-readable pin (Renovate then bumps the digest underneath it)

`v0.1.0` is the initial release.

## How a release is cut

The single source of truth for the version is `vrt-runner/VERSION`. To cut a
release:

1. Edit `vrt-runner/Dockerfile` / `vrt-runner/VERSION` as needed.
2. Bump `vrt-runner/VERSION` (e.g. `0.1.0` → `0.2.0`).
3. Merge to `main`.
4. `.github/workflows/publish-vrt-runner.yml` picks up the bump and pushes
   both `vX.Y.Z` and `vX` tags to `ghcr.io/galanov-and-co/vrt-runner`.

The workflow only fires when files under `vrt-runner/` change on `main`,
and only publishes if the tag `vX.Y.Z` does not already exist in the
registry (no-op re-push on infrastructure changes).

## How Renovate keeps things in sync

Two custom regex managers in `configs/renovate/default.json`:

1. **pnpm pin inside `vrt-runner/Dockerfile`** — `corepack prepare pnpm@…`
   is just a `RUN` argument to Renovate's built-in `dockerfile` manager, so
   a custom regex manager with the `npm` datasource picks up new pnpm
   releases and opens a PR against the Dockerfile.

2. **`ghcr.io/galanov-and-co/vrt-runner:vX` references** in both
   `tools/create-gco-app/templates/components/frontend/package.json.eta`
   (Renovate ignores `.eta` files by default) and the `package.json`
   emitted by scaffolded projects. A custom regex manager with the `docker`
   datasource tracks new tags on the image.

When this image bumps the pinned Playwright version, both the FROM line
here and the `@playwright/test` catalog entry in
`configs/playwright/package.json` (or the scaffold catalog) need to move
together — Renovate's `dockerfile` manager handles the FROM line; the
catalog entry is handled by Renovate's `npm` manager. They land in
separate PRs but are typically merged together.

## How scaffolded projects use the image

The `vrt:check` and `vrt:update` scripts in a scaffolded frontend's
`package.json` shell out to:

```sh
docker run --rm --network=host \
  -e CI -e PREVIEW_URL \
  -v "$(cd ../.. && pwd)":/work \
  -w "/work/frontend/<name>" \
  ghcr.io/galanov-and-co/vrt-runner:v0 \
  pnpm exec playwright test --config=playwright.vrt.config.ts
```

The mount is the workspace root (two directories up from a `frontend/<name>`
component) so pnpm's workspace symlinks (`@playwright/test`,
`@galanov-and-co/config-playwright`, etc.) resolve inside the container.

## Local development of the image

```sh
docker build -t ghcr.io/galanov-and-co/vrt-runner:dev vrt-runner/
docker run --rm ghcr.io/galanov-and-co/vrt-runner:dev pnpm --version
```

To publish a one-off build manually (the workflow normally handles this):

```sh
gh auth token | docker login ghcr.io -u agalanov-n --password-stdin
docker build \
  -t ghcr.io/galanov-and-co/vrt-runner:v0.1.0 \
  -t ghcr.io/galanov-and-co/vrt-runner:v0 \
  vrt-runner/
docker push ghcr.io/galanov-and-co/vrt-runner:v0.1.0
docker push ghcr.io/galanov-and-co/vrt-runner:v0
```
