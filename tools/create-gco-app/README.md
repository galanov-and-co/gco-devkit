# create-gco-app

Scaffold generator CLI for [gco](https://github.com/galanov-and-co) projects.

Creates, extends, and upgrades full-stack monorepo projects with a frontend (Astro/React), Go backend, Cloudflare Workers, and D1 databases — all pre-wired with CI/CD, Docker Compose, Renovate, release-please, and lefthook.

## Requirements

- Node.js 22+
- pnpm 9+

## Usage

### `create` — Scaffold a new project

```bash
npx @galanov-and-co/create-gco-app create <project-name> [options]
```

**Options**

| Option | Description | Example |
|---|---|---|
| `--org <org>` | GitHub organization name | `--org my-org` |
| `--domain <domain>` | Root domain for the project | `--domain myproduct.dev` |
| `--frontend <name>` | Add a frontend component (repeatable) | `--frontend main` |
| `--worker <name>` | Add a Cloudflare Worker component (repeatable) | `--worker api` |
| `--backend <name>` | Add a Go backend component (repeatable) | `--backend svc` |
| `--d1 <name>` | Add a Cloudflare D1 database component (repeatable) | `--d1 main` |
| `--no-e2e` | Skip the Playwright E2E scaffold | |
| `--no-install` | Skip `pnpm install` after scaffolding | |
| `--no-git` | Skip `git init` and initial commit | |

**Examples**

Full-stack project:
```bash
npx @galanov-and-co/create-gco-app create my-product \
  --org my-org \
  --domain myproduct.dev \
  --frontend main \
  --worker api \
  --backend svc \
  --d1 main
```

Frontend-only project:
```bash
npx @galanov-and-co/create-gco-app create my-site \
  --org my-org \
  --domain mysite.dev \
  --frontend main
```

Interactive mode (no flags — prompts for all values):
```bash
npx @galanov-and-co/create-gco-app create
```

---

### Dev scaffold preview

```bash
pnpm scaffold:dev
pnpm scaffold:dev:watch --components worker:api
pnpm scaffold:dev --components none --no-e2e
```

Generates ignored output in `.dev-scaffold/`. Default components: `frontend:main,worker:api,backend:api,d1:main`.

| Option | Description |
|---|---|
| `--components <spec>` | Comma-separated `type:name`; use `none` for root-only |
| `--project-name <name>` | Default: `dev-app` |
| `--out-dir <path>` | Must be inside `.dev-scaffold/` |
| `--no-e2e` | Skip e2e scaffold and smoke test |
| `--watch` | Regenerate on scaffold source changes |

---

### `add` — Add a component to an existing project

Run from inside the project directory (or any subdirectory):

```bash
npx @galanov-and-co/create-gco-app add <type> <name>
```

**Component types**

| Type | Path | Description |
|---|---|---|
| `frontend` | `frontend/<name>/` | Astro/React frontend application |
| `worker` | `cloudflare/workers/<name>/` | Cloudflare Worker (Hono) |
| `backend` | `backend/<name>/` | Go backend service |
| `d1` | `cloudflare/d1/<name>/` | Cloudflare D1 database |

**Examples**

```bash
# Add a second frontend
npx @galanov-and-co/create-gco-app add frontend admin

# Add a Cloudflare Worker
npx @galanov-and-co/create-gco-app add worker notifications

# Add a Go backend service
npx @galanov-and-co/create-gco-app add backend payments

# Add a D1 database
npx @galanov-and-co/create-gco-app add d1 analytics
```

The `add` command:
- Scaffolds the component directory from the template
- Updates `pnpm-workspace.yaml` with the new package glob
- Updates `compose.yaml`, `compose.cloudflare.yaml`, or `compose.server.yaml` with the new service
- Adds type-qualified CI workflows (`worker-api-ci.yml`, `backend-api-ci.yml`, etc.) to `.github/workflows/`
- Adds a release-please entry for the component
- Appends the component to the `components` list in `.gco.spec.json`

---

### `update` — Update scaffold to a newer generator version

Run from inside the project directory:

```bash
npx @galanov-and-co/create-gco-app update
```

The `update` command:
1. Reads the `version` from `.gco.spec.json`
2. Compares it with the generator version
3. If versions match, exits with an informational message — no changes made
4. If the working tree is dirty, aborts with an error
5. Creates a `gco-update/<version>` branch
6. Regenerates all managed files (templates, workflows, configs) for every component in the manifest
7. Commits the changes on the new branch
8. Prints a summary of regenerated files

Review the changes with `git diff HEAD~1`, then open a PR to merge the update branch.

---

## Dependency management

All npm package versions used in scaffolded projects are maintained in a single catalog:
`dependencies/pnpm/pnpm-workspace.yaml`. Every `package.json.eta` template references deps
as `"catalog:"` — no inline version strings. The catalog is written to the generated project's
`pnpm-workspace.yaml` verbatim, so all component instances share the same version source.

The devkit's own workspace catalog (`/pnpm-workspace.yaml` at the repo root) tracks the subset of
packages used by devkit tooling. It overlaps with the template catalog on a few entries
(`typescript`, `prettier`, `vitest`, `@types/node`, `@playwright/test`). When bumping a major
version in the template catalog, also update the root catalog for any package that appears there.

## Template Variables

The following variables are available in `.eta` template files:

| Variable | Type | Description |
|---|---|---|
| `projectName` | `string` | Project name (directory and package name) |
| `org` | `string` | GitHub organization |
| `orgRepo` | `string` | `<org>/<projectName>` |
| `domain` | `string` | Root domain |
| `componentName` | `string` | Name of the current component (when rendering component templates) |
| `componentPath` | `string` | Relative path of the current component (e.g. `frontend/main`) |
| `components` | `Component[]` | All components in the project |
| `hasComponentType.frontend` | `boolean` | Whether any frontend component exists |
| `hasComponentType.worker` | `boolean` | Whether any worker component exists |
| `hasComponentType.backend` | `boolean` | Whether any backend component exists |
| `hasComponentType.d1` | `boolean` | Whether any D1 component exists |
| `hasComponentType.e2e` | `boolean` | Whether an e2e directory exists |

---

## What Gets Scaffolded

### Root files (always)
- `package.json` (project name + npm metadata)
- `.gco.spec.json` (scaffold manifest: version, org, domain, components)
- `.npmrc` with org registry configuration
- `pnpm-workspace.yaml`
- `lefthook.yml` for git hooks
- `commitlint.config.js`
- `.gitignore`
- `.github/workflows/` with release, security scan, and utility workflows
- `renovate.json`
- `.github/workflows/renovate.yml`
- `.github/release-please-config.json`
- `compose.yaml` with Traefik reverse proxy

### Per component type

**Frontend** (`frontend/<name>/`)
- Astro + React application with Tailwind/DaisyUI
- Vitest (unit + integration), Playwright (VRT)
- Docker setup, CI workflow (`frontend-main-ci.yml`)

**Worker** (`cloudflare/workers/<name>/`)
- Hono application with Drizzle ORM
- Wrangler config, Vitest (unit + integration with Cloudflare pool)
- Docker setup, CI workflow (`worker-api-ci.yml`)
- `compose.cloudflare.yaml` service entry

**Backend** (`backend/<name>/`)
- Go service (net/http, modular architecture)
- Makefile, Docker setup, golangci-lint config
- CI workflow (`backend-api-ci.yml`)
- `compose.server.yaml` service entry + Postgres

**D1** (`cloudflare/d1/<name>/`)
- Drizzle ORM schema + migration scripts
- Wrangler config for local D1 development
- `compose.cloudflare.yaml` d1-migrate service entry

### E2E (`e2e/`)
- Playwright test scaffold
- Page object model base class
- Global setup with wait-for-server helper
