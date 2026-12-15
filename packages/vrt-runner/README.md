# vrt-runner

Shared Docker image used by `create-gco-app`-scaffolded projects to run
visual regression tests (VRT) deterministically across developer machines
and CI.

## Image

- Registry: `ghcr.io/galanov-and-co/vrt-runner`
- Base: `mcr.microsoft.com/playwright:v1.65.2` (browsers + fonts + libs)
- Adds: corepack (pinned; the base's Node no longer bundles it) in place of the
  base's global yarn, and `pnpm` via `corepack prepare pnpm@<pinned> --activate`, cached in
  `COREPACK_HOME=/opt/corepack` so any uid can run it
- Adds: `serve` (a tiny static-file server) for the playwright `webServer`
- Sets: `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false`,
  `PNPM_CONFIG_CONFIRM_MODULES_PURGE=false`, `CI=true` — so `pnpm exec`
  in a mounted workspace never auto-reinstalls or prompts

The image exists because `mcr.microsoft.com/playwright:*` ships only `npm`
and a global `yarn`. Scaffolded projects use pnpm workspaces, and the
plain Playwright image cannot run `pnpm exec playwright test` out of the box.

The `serve` binary lets `playwright.vrt.config.ts`'s `webServer.command`
publish the static `dist/` build without re-importing Vite/Rollup —
otherwise the run would need the host's platform-specific native binaries
(e.g. `@rollup/rollup-linux-arm64-gnu`) which a macOS host's `pnpm install`
won't have populated.

## Versioning

Each release publishes two tags:

- `vX.Y.Z` — immutable; what the create-gco-app template and every scaffolded
  project reference, and what Renovate moves
- `vX` — floating major tag, for manual use. `docker run` never re-pulls a tag
  it already holds, so a floating tag stays at whatever release a machine first
  pulled; the scripts name the exact tag instead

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
4. `.github/workflows/devkit-release.yml` classifies the Docker package and
   invokes `.github/workflows/gco-publish-docker.yml`, which pushes both
   `vX.Y.Z` and `vX` tags to `ghcr.io/galanov-and-co/vrt-runner`.

## How Renovate keeps things in sync

Two mechanisms, in this repository's `renovate.json` and `configs/renovate/default.json`:

1. **pnpm pin inside `packages/vrt-runner/Dockerfile`** — the `ARG
   PNPM_VERSION=…` line is annotated with `# renovate: datasource=npm
   depName=pnpm`. Renovate's `dockerfile` manager does not read an `ARG`, so a
   regex manager in this repository's `renovate.json` does, and its `pnpm`
   group moves the line in the same PR as the scaffold's pin
   (`tools/create-gco-app/dependencies/package-manager/package.json`) and the
   repository root's. `tools/create-gco-app/src/package-manager-alignment.test.ts`
   fails when the image's pnpm and the scaffold's differ.

2. **`ghcr.io/galanov-and-co/vrt-runner:vX.Y.Z` references** in both
   `tools/create-gco-app/templates/components/website/package.json.eta`
   (Renovate ignores `.eta` files by default) and the `package.json`
   emitted by scaffolded projects. A custom regex manager with the `docker`
   datasource tracks new tags on the image and opens the bump after each
   release. `tools/create-gco-app/src/vrt-runner-alignment.test.ts` fails if
   the manager stops capturing the template's tag.

A template change that needs a new image names the release it needs before that
release exists, so **the vrt-runner release PR merges before the create-gco-app
one**. If the order is reversed, a new scaffold's `vrt:check` fails at once with
`manifest unknown` for the missing tag; it never runs against an older image.

When this image bumps the pinned Playwright version, both the FROM line
here and the `@playwright/test` catalog entry in
`configs/playwright/package.json` (or the scaffold catalog) need to move
together — Renovate's `dockerfile` manager handles the FROM line; the
catalog entry is handled by Renovate's `npm` manager. They land in
separate PRs but are typically merged together.

## How scaffolded projects use the image

The `vrt:check` and `vrt:update` scripts in a scaffolded website's
`package.json` shell out to:

```sh
docker run --rm --platform=linux/amd64 --ipc=host \
  --user "$(id -u):$(id -g)" \
  -e CI -e PREVIEW_URL -e PREVIEW_PORT \
  $VRT_DOCKER_EXTRA_ARGS \
  -v "$(cd ../.. && pwd)":/work \
  -w "/work/website/<name>" \
  ghcr.io/galanov-and-co/vrt-runner:v2.1.1 \
  pnpm exec playwright test --config=playwright.vrt.config.ts
```

The scripts name an exact release tag, so a machine pulls the release the
project pins on first use and never runs an older image it happens to hold.
create-gco-app's acceptance suite builds this directory under that exact name
before its VRT rows (the scripts pass no `--pull`, so `docker run` uses the local
build), so a pull request tests the image it ships, not the last release. Its
teardown puts the tag back as it found it, or removes it.

The mount is the workspace root (two directories up from a `website/<name>`
component) so pnpm's workspace symlinks (`@playwright/test`,
`@galanov-and-co/config-playwright`, etc.) resolve inside the container.

### `--platform=linux/amd64` — why the image is pinned to one architecture

This image is published as a two-platform OCI index (amd64 + arm64), so an
unpinned `docker run` silently resolves to whatever the host is. Playwright's
snapshot filename carries the operating system (`-linux`) and **not** the CPU
architecture, so a committed baseline set is correct for exactly one
architecture — an Apple Silicon machine would render arm64 and compare against
amd64 baselines under an identical filename.

The drift that produces is small, systematic and fatal to a zero-tolerance gate:
colour emoji are bitmap (CBDT) glyphs, and resampling them to the target size
rounds differently under NEON than under SSE. Vector text and shapes are
byte-identical across the two. `maxDiffPixels` defaults to zero, so the emoji
pixels alone fail the run, deterministically and on every retry.

The pin makes one baseline set valid on Apple Silicon, x86 Linux and
GitHub-hosted x86 alike. It is inert on an x86 host; on Apple Silicon it costs
roughly 1.5x under Rosetta. A Linux arm64 host has no Rosetta — there the pin
needs `qemu-user-static` (typically 5–20x) and does not resolve at all until it
is installed, which is why VRT is scheduled onto x86 runners.

### `--user` — the container runs as the caller

The run writes `.vrt/html-report/`, `.vrt/test-artifacts/` and, on
`vrt:update`, the baseline PNGs into the mounted workspace. As root on a Linux
host those files came back root-owned, and the user could not delete or rewrite
them without sudo (gco-devkit#1306). `--user "$(id -u):$(id -g)"` makes every
write belong to the caller.

From 2.1.1 the image supports any uid, including one with no passwd entry
(HOME=/, as every macOS uid is inside the container): corepack's cache is in
`COREPACK_HOME=/opt/corepack`, writable by all. A project pinning the pnpm baked
here (`ARG PNPM_VERSION`) runs it with no download; a project pinning another
pnpm has corepack download that version into the run's own container layer.
Images up to 2.1.0 kept the cache under `/root` (`drwx------`): there a uid with
no passwd entry fails with `EACCES ... mkdir '/.cache/node/corepack/v1'`, which
is why the scripts pin the exact release that carries this change.

Docker Desktop on macOS maps every bind-mount write to the host user whatever
the container uid is (measured: a file written as uid 0 and one written as the
host uid both read back as the host uid), so on macOS the flag changes no file
ownership.

A Linux workstation that ran VRT as root before keeps root-owned `.vrt/` and
`*-snapshots/` directories, which a non-root run cannot rewrite. Give them back
once, from the website directory:
`sudo chown -R "$(id -u):$(id -g)" .vrt tests`.

### No `--network=host` — the container keeps its own network namespace

`serve` and Chromium both run inside this container, so
`localhost:$PREVIEW_PORT` resolves within the container's own network namespace
and needs nothing from the host. Host networking instead put the preview bind on
the *host's* port, which two checkouts of one repository running VRT at the same
time then contend for: the second `serve` dies with `EADDRINUSE` before any test
runs. Bridge networking removes that shared resource entirely. A non-empty
`PREVIEW_URL` points at a remote preview deployment and needs only outbound
access, which bridge networking already provides.

`--ipc=host` is a different matter and is kept: Chromium exhausts a container's
default 64 MB `/dev/shm` and crashes without it.

`PREVIEW_PORT` is forwarded into the container so a host that needs a different
port can set one per run; `playwright.vrt.config.ts` reads it with a `4321`
default.

## Local development of the image

```sh
docker build --platform=linux/amd64 -t vrt-runner:dev packages/vrt-runner/
docker run --rm --user "$(id -u):$(id -g)" vrt-runner:dev pnpm --version
```

To publish a one-off build manually (the workflow normally handles this):

```sh
gh auth token | docker login ghcr.io -u agalanov-n --password-stdin
docker build \
  --platform=linux/amd64 \
  -t ghcr.io/galanov-and-co/vrt-runner:v2.0.1 \
  -t ghcr.io/galanov-and-co/vrt-runner:v2 \
  packages/vrt-runner/
docker push ghcr.io/galanov-and-co/vrt-runner:v2.0.1
docker push ghcr.io/galanov-and-co/vrt-runner:v2
```
