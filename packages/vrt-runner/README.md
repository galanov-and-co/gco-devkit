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

This package uses **release-please** with `release-type: simple`. The version
source of truth is `packages/vrt-runner/version.txt`.

1. Land a conventional commit on `main` that touches `packages/vrt-runner/`
   (e.g. `feat(vrt-runner): ...` for a minor bump, `fix(vrt-runner): ...` for
   a patch).
2. Release-please opens a PR bumping `version.txt` and updating
   `CHANGELOG.md`.
3. Merge the release PR. Release-please pushes a `vrt-runner-vX.Y.Z` tag.
4. `.github/workflows/publish-vrt-runner.yml` fires on the tag and pushes
   both `vX.Y.Z` and `vX` tags to `ghcr.io/galanov-and-co/vrt-runner`.

## How Renovate keeps things in sync

Two mechanisms in `configs/renovate/default.json`:

1. **pnpm pin inside `packages/vrt-runner/Dockerfile`** — the `ARG
   PNPM_VERSION=…` line is annotated with `# renovate: datasource=npm
   depName=pnpm`, which Renovate's built-in `dockerfile` manager recognises
   natively. When a new pnpm release ships, Renovate opens a PR against the
   Dockerfile.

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
docker build -t ghcr.io/galanov-and-co/vrt-runner:dev packages/vrt-runner/
docker run --rm ghcr.io/galanov-and-co/vrt-runner:dev pnpm --version
```

To publish a one-off build manually (the workflow normally handles this):

```sh
gh auth token | docker login ghcr.io -u agalanov-n --password-stdin
docker build \
  -t ghcr.io/galanov-and-co/vrt-runner:v0.1.0 \
  -t ghcr.io/galanov-and-co/vrt-runner:v0 \
  packages/vrt-runner/
docker push ghcr.io/galanov-and-co/vrt-runner:v0.1.0
docker push ghcr.io/galanov-and-co/vrt-runner:v0
```
