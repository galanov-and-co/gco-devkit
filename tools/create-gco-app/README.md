# create-gco-app

Scaffold generator CLI for [gco](https://github.com/galanov-and-co) projects.

Creates, extends, and upgrades full-stack monorepo projects with a website (Astro), Go backend, Cloudflare Workers, and D1 databases — all pre-wired with CI/CD, Docker Compose, Renovate, release-please, and lefthook.

## Requirements

- Node.js 26.5+
- pnpm 11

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
| `--website <name>` | Add a website component (repeatable) | `--website main` |
| `--website-domain <website=host>` | Serve a `--website` at the root of a host of its own instead of on `--domain` (repeatable; see [Where a website serves](#where-a-website-serves)) | `--website-domain account=account.myproduct.dev` |
| `--worker <name>` | Add a Cloudflare Worker component (repeatable) | `--worker api` |
| `--durable-object <host>` | Add a host of Durable Object classes: a worker with no route and one class named after it (repeatable) | `--durable-object tenant` |
| `--go <name>` | Add a Go service component (repeatable) | `--go svc` |
| `--area <component=area>` | Serve a `--worker` or `--go` at `/api/<area>` (repeatable; see [Where an API serves](#where-an-api-serves)) | `--area api=user` |
| `--internal <component>` | Give a `--worker` or `--go` no public address (repeatable) | `--internal svc` |
| `--mobile <name>` | Add an Expo/React Native app component (repeatable) | `--mobile app` |
| `--d1 <name>` | Add a Cloudflare D1 database component (repeatable) | `--d1 main` |
| `--postgres <name>` | Add the project's Postgres database (one per project; a new module is a schema in it) | `--postgres core` |
| `--i18n [worker]` | Give a worker the i18n part, for one that shows people text: bare, every `--worker`; with a name, that worker or `--durable-object` host (repeatable) | `--i18n api` |
| `--max-tier <n>` | Ship English and every language of tiers 0 to n (0–3, default 1); sets the spec's `i18n.maxTier` | `--max-tier 2` |
| `--cloudflare-token-secret <name>` | The GitHub secret that holds the project's own Cloudflare token, or one for each environment as `staging=<name>,production=<name>`; sets the spec's `cloudflareTokenSecret`, which the generated deploy workflows pass on (default: the shared token's name) | `--cloudflare-token-secret CLOUDFLARE__CI__MY_PRODUCT_TOKEN` |
| `--no-install` | Skip `pnpm install` after scaffolding | |
| `--no-git` | Skip `git init` and initial commit | |
| `--no-seed-wiki` | Do not seed the project section into a `gco-wiki` checkout | |

**Examples**

Full-stack project:
```bash
npx @galanov-and-co/create-gco-app create my-product \
  --org my-org \
  --domain myproduct.dev \
  --website main \
  --worker api --area api=user \
  --go svc --area svc=billing \
  --d1 main
```

Website-only project:
```bash
npx @galanov-and-co/create-gco-app create my-site \
  --org my-org \
  --domain mysite.dev \
  --website main
```

A component name is unique across types: a `--worker api` beside a `--go api` is refused before anything is written, and
so is `add go api` in a project that has a worker `api`. The interactive prompt suggests `server` for a Go service.

#### Where an API serves

Every Worker and Go service says where it serves its API: `--area <area>` or `--internal`. `create` takes both per
component (`--area api=user`), `add worker` and `add go` take them plain, and one with neither is refused.

- **`--area user`** serves the API at `/api/user`. Its spec is `packages/openapi/user.yaml`, whose route keys start
  with the version and leave out the prefix (`/v1/...`), so a client calls `/api/user/v1/...`; the health check is
  `/api/user/health`. Mobile apps get a generated client of it, and so does a website made with it or after it. `add`
  gives a website that is there already only the project's first Go API and first Worker API: name a later one in its
  `calls` in `packages/openapi/config.yaml`.
- **`--area user/session`** is a nested area: its requests go to its own component, not to the one that serves
  `user`. So no path in `user.yaml` may start with `/session`, and none with a path parameter.
- **`--internal`** gives the component no public address: no route, no router in the dev stack, no entry in a website's
  dev proxy. Its spec is the `openapi.yaml` in its own directory. Another component reaches it over a binding, or by its
  name on the project's network.

`add` leaves a spec that is there already as it is, so a contract can be written before its component. A
`--durable-object` host serves no HTTP and takes neither flag. `api`, `edge` and `server` are no website's name.

A project from before areas keeps its addresses, `/server` and `/edge/<name>`, and `add` puts a new area beside them.
`gco-doctor` warns of a component with neither, and finds in a project's `.gco.spec.json` everything `add` refuses.

#### Where a website serves

A website serves on the project's `--domain` unless it has a domain of its own. The websites on `--domain` share it:
the only one serves at its root (`base: '/'`), and with two or more each serves under its own name (`/<name>/`), so `/`
belongs to none of them. A website with a domain of its own (`create --website-domain <website>=<host>`,
`add website <name> --domain <host>`) is alone on that host and serves at its root, whatever the project's domain holds.
Its `.gco.spec.json` entry records the host as `"domain"`, right after `"path"`.

```bash
npx @galanov-and-co/create-gco-app create my-product \
  --org my-org \
  --domain myproduct.dev \
  --website www \
  --website account --website-domain account=account.myproduct.dev \
  --website console --website-domain console=console.myproduct.dev
```

Each of the three serves at `/` of its own host. The host is what the website's `PROD_SITE_URL`, robots sitemap,
PageSpeed target and Worker routes name, and its staging host is `staging.<host>`. The routes name `--domain` as their
zone for a host that is `--domain` or a subdomain of it, and the host itself otherwise, which must then be the apex of
a Cloudflare zone of its own. A domain must be a lowercase host name that is not `--domain`, another website's domain,
or the `staging.` or `www.` host of either.

Every Worker with an area is routed at `/api/<area>/*` on `--domain` and on each website's own host, in its staging and
production environments, so a website calls the project's Workers on its own origin: the generated API client's
default base URL is the relative `/api/<area>`. `add website <name> --domain <host>` leaves an existing Worker's
`wrangler.toml` as it is, because the file is yours, and prints the two routes to add to it. The scaffold routes no Go
service: the server you deploy it to decides which hosts it answers on, so a website on a host of its own reaches one
only once you route its `/api/<area>/*` on that host there.

Universal SSL covers a zone's apex and its first-level subdomains only, so the staging host of a subdomain website
(`staging.account.myproduct.dev`) is two levels deep and needs a certificate of its own before its first staging
deploy. The staging host is always `staging.<host>`: naming another is tracked in
[gco-devkit#1462](https://github.com/galanov-and-co/gco-devkit/issues/1462) and
[gco-devkit#1889](https://github.com/galanov-and-co/gco-devkit/issues/1889).

Interactive mode (no flags — prompts for all values):
```bash
npx @galanov-and-co/create-gco-app create
```

---

### Dev scaffold preview

```bash
pnpm scaffold:dev
pnpm scaffold:dev:watch --components worker:api,d1:main
pnpm scaffold:dev --components none
pnpm scaffold:dev --published
```

Generates ignored output in `.scaffolded-dev-app/`. Default components: `website:main,worker:api,go:server,mobile:app,d1:main`.
Each Worker and Go service serves the API area of its own name, such as `/api/server`.
By default, generated `@galanov-and-co/*` dependencies are linked to this devkit checkout through the `overrides:`
block of the generated `pnpm-workspace.yaml`.
Use `--published` to keep registry-backed dependency behavior for release parity checks.

| Option | Description |
|---|---|
| `--components <spec>` | Comma-separated `type:name`; use `none` for root-only |
| `--published` | Keep published dependency behavior |
| `--watch` | Regenerate on scaffold source changes |

---

### Verifying the licence exception ledger

`templates/root/osv-scanner.toml.eta` renders a `[[PackageOverrides]]` ledger in
three regions, each proven a different way. Two of the three are mechanical:

| Region | Proven by |
|---|---|
| Generated first-party (`@galanov-and-co/*`) | Name-set equality against the scaffold catalog — `src/license-gate.integration.test.ts`, runs in CI |
| Baseline third-party | Every entry fired a line on a full-fat `--published` scan — the script below |
| Hand-authored (below the boundary marker) | Same script; required by `portfolio/rules/devops/licenses.md` §6 |

An override that fires no line suppresses nothing — a typo'd name or a package
since removed — and sits inert while reading as active policy. The generated
first-party block is exempt because it is over-emitted on purpose (the whole
catalog, whatever a project installs), which is what makes the `add` path safe.
A first-party name that joins the catalog after a project was created gets its
entry from the `add` that writes the name into that project's catalog
(`ensureFirstPartyLicenceEntries`), which writes nothing and warns when it cannot
add the entry without changing what the file already holds.

Run from `tools/create-gco-app`. `--published` is load-bearing: osv-scanner skips
`link:`-resolved packages, so a default `scaffold:dev` proves nothing here.

Install with the command `scaffold:dev` prints last, not a plain `pnpm install`.
The dev app is not a repository and sits inside this checkout, so a plain install
lets lefthook's postinstall overwrite the checkout's hooks (gco-devkit#1037). The
printed command runs the install with no repository above the dev app
discoverable; it is computed from the same guard the scaffold uses, so it stays
right when that guard changes.

```bash
pnpm scaffold:dev --published
# Run the install command it printed, then:
(cd .scaffolded-dev-app && pnpm scan:osv) 2>&1 | tee /tmp/scan.log

npx tsx scripts/check-override-firing.ts \
  --config .scaffolded-dev-app/osv-scanner.toml \
  --log /tmp/scan.log \
  --region baseline
```

`pnpm scan:osv` exits non-zero on known vulnerabilities, which is independent of
the licence result — read the licence outcome from the check above, not the exit
code.

Run it against a FULL-FAT scaffold. A narrower one legitimately fails to install
some baseline packages and they would be reported as stale.

`--region baseline` checks only the baseline block and says so — it reports the
other checkable region as `NOT CHECKED` rather than folding it into the exempt
count.

**Which region depends on how the ledger got there, not on which repo you are in.**
Use `--region all` on a **hand-maintained** ledger — `gco-devkit`, `gco-wiki`, or a
hand-migrated project — where the maintainer chose every baseline entry and each
one is expected to fire. Use `--region hand-authored` on a **generated** ledger, in
a scaffolded project: the scaffolder emits the baseline half unconditionally so
that `create` and `add` agree, so a project legitimately carries baseline entries
it does not trip, and `--region all` would report those correct, unremovable
entries as stale. See `portfolio/rules/devops/licenses.md` §6 and
`devkit/how-to/check-override-firing.md`, which is the binding form of this
guidance.

Repos that are not this one reach it as a published bin, since a relative path
into a devkit checkout is not something a scaffolded project can rely on:

```bash
pnpm dlx --package=@galanov-and-co/create-gco-app check-override-firing \
  --config ./osv-scanner.toml --log /tmp/scan.log --region all   # hand-maintained ledger
```

The script's parsing is unit-tested in CI
(`scripts/check-override-firing.unit.test.ts`) — notably that it matches Go
entries (`Go/stdlib/1.26.2`) and not just npm ones, and that an entry outside
the markers is rejected rather than silently skipped.

---

### `add` — Add a component to an existing project

Run from inside the project directory (or any subdirectory):

```bash
npx @galanov-and-co/create-gco-app add <type> <name>
```

**Verbs**

| Verb | Path | Description |
|---|---|---|
| `website <name>` | `website/<name>/` | Astro website; `--domain <host>` serves it at the root of a host of its own |
| `worker <name>` | `edge/workers/<name>/` | Cloudflare Worker (Hono); takes `--area <area>` or `--internal`; `--i18n` gives it the i18n part |
| `durable-object <host>` | `edge/workers/<host>/` | A host of Durable Object classes: no route, no HTTP app; `--class <Class>` adds a class, or on a host that does not exist yet, its only class |
| `go <name>` | `server/<name>/` | Go service; takes `--area <area>` or `--internal` |
| `mobile <name>` | `mobile/<name>/` | Expo/React Native application |
| `database d1 <name>` | `edge/d1/<name>/` | Cloudflare D1 database |
| `database postgres <name>` | `server/postgres/<name>/` | Postgres database |
| `schema <dbName> <schemaName>` | the database's directory | A schema in a database; `--type d1\|postgres` when a D1 and a Postgres database share the name |
| `binding …` | the worker's or service's files | Binds a worker to a D1, a Durable Object class or an HTTP worker, or a Go service to a Postgres database: `add binding <worker> d1 <dbName>`, `add binding <worker> durable-object <host> <Class>`, `add binding <worker> worker <httpWorker>`, `add binding <goService> <postgresDbName>` |
| `i18n <worker>` | the worker's files | Gives an existing worker the i18n part |

**Examples**

```bash
# Add a second website: the two share the domain, each under its own name
npx @galanov-and-co/create-gco-app add website admin

# Add a website at the root of a host of its own
npx @galanov-and-co/create-gco-app add website docs --domain docs.myproduct.dev

# Add a Cloudflare Worker
npx @galanov-and-co/create-gco-app add worker notifications --area notifications

# Add a host of Durable Object classes, then a second class in it
npx @galanov-and-co/create-gco-app add durable-object tenant
npx @galanov-and-co/create-gco-app add durable-object tenant --class Room

# Give a Worker that shows people text the i18n part (or add it with `add worker <name> --i18n`)
npx @galanov-and-co/create-gco-app add i18n notifications

# Add a Go backend service
npx @galanov-and-co/create-gco-app add go payments --internal

# Add a D1 database, then bind a worker to it
npx @galanov-and-co/create-gco-app add database d1 analytics
npx @galanov-and-co/create-gco-app add binding notifications d1 analytics
```

The `add` command:
- Scaffolds the component directory from the template
- Updates `pnpm-workspace.yaml` with the new package glob
- Updates `compose.yaml`, `compose.cloudflare.yaml`, or `compose.server.yaml` with the new service
- Adds type-qualified CI workflows (`worker-api-ci.yml`, `backend-api-ci.yml`, etc.) to `.github/workflows/`
- Adds a release-please entry for the component
- Appends the component to the `components` list in `.gco.spec.json`
- For a website or mobile app, adds the root `README.md`'s paragraph on its language picker, under "Languages"
- Writes each `catalog:` entry its files name that the project lacks, raises a first-party entry below the release its
  templates need, and refuses, before writing anything, an entry a release line behind. The root tools that read those
  files (gco-doctor always, i18n-cli for a worker, openapi-toolkit for a Go service) are held to the same, where the
  project's catalog has them

---

### `dev use-local-deps` / `dev use-published-deps` — Switch dependency resolution

Run from inside a generated project.

```bash
npx @galanov-and-co/create-gco-app dev use-local-deps --devkit-path ../gco-devkit
npx @galanov-and-co/create-gco-app dev use-published-deps
```

`use-local-deps` validates the devkit checkout and writes `link:` entries for the `@galanov-and-co/*` packages into the
`overrides:` block of the consumer's `pnpm-workspace.yaml` — the only place pnpm reads overrides from.
With a `gco-ui-library` checkout beside the project (`../gco-ui-library`), it links `@galanov-and-co/gco-ui-library` too;
run `pnpm install` in that checkout first, since a link doesn't install the library's own dependencies.
`use-published-deps` removes those internal overrides while preserving unrelated overrides. It cleans both
`pnpm-workspace.yaml` and the legacy `pnpm.overrides` block in `package.json`, which projects that ran the command
before gco-devkit#483 still carry.

**`use-local-deps` options**

| Option | Description | Example |
|---|---|---|
| `--devkit-path <path>` | Path to the local `gco-devkit` checkout; required unless `GCO_DEVKIT_PATH` is set | `--devkit-path ../gco-devkit` |
| `--dry-run` | Report how many packages would be linked, and to which devkit path, writing no file | |
| `--force` | Replace existing `@galanov-and-co/*` overrides | |

**`use-published-deps` options**

| Option | Description |
|---|---|
| `--dry-run` | Report how many packages would be unlinked, writing no file |

After either command, run `pnpm install`.

---

### Shell completion

Install tab-completion for `create-gco-app` (bash or zsh):

```bash
# zsh
create-gco-app completion zsh >> ~/.zshrc

# bash
create-gco-app completion bash >> ~/.bashrc
```

Restart your shell or `source` the rc file. Completion covers subcommands, flags, and existing database names for `add schema <TAB>`.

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

The worker compat date is in `dependencies/pnpm/compatibility-date.json`, which the Renovate
records workflow moves with the catalog's `wrangler`, only when the catalog's
`@cloudflare/vitest-plugin` pins that same `wrangler`.

## Upgrading

`add` refuses a catalog entry a release line behind and links the upgrade how-to: take its sections in order, from the
first one the project does not carry yet, then run `add` again.

`add` runs `gco-i18n sync` with the i18n-cli the project has installed, or with its own when the project has none
installed. It refuses an installed one of another major than its own, or below the release its templates need.

## Template Variables

The following variables are available in `.eta` template files:

| Variable | Type | Description |
|---|---|---|
| `projectName` | `string` | Project name (directory and package name) |
| `org` | `string` | GitHub organization |
| `orgRepo` | `string` | `<org>/<projectName>` |
| `domain` | `string` | Root domain |
| `componentName` | `string` | Name of the current component (when rendering component templates) |
| `componentPath` | `string` | Relative path of the current component (e.g. `website/main`) |
| `components` | `Component[]` | All components in the project |
| `i18n` | `boolean` | Whether the worker takes the i18n part (worker rendering only) |
| `role` | `'http' \| 'durable-object'` | The worker's role (worker rendering only) |
| `classes` | `string[]` | A host's class names, in `.gco.spec.json` order; empty for an HTTP worker (worker rendering only) |
| `websiteHost` | `(name) => { host, stagingHost, zone, atRoot, base }` | Where a website serves: its host, the zone its routes name, and its base (`/` at the root of its host, else `/<name>/`) |
| `siteHosts` | `() => { host, stagingHost, zone }[]` | Every host a website serves on, `--domain` first, then each website's own domain: an HTTP Worker's routes |
| `hasComponentType.website` | `boolean` | Whether any website component exists |
| `hasComponentType.worker` | `boolean` | Whether any HTTP worker exists; a Durable Object host does not count |
| `hasComponentType.go` | `boolean` | Whether any Go service component exists |
| `isHttpWorker` | `(component) => boolean` | Whether a component is a worker that serves HTTP, not a host |
| `api` | `{ prefix?, source, input, api? }` | The rendered backend's API prefix (undefined with `--internal`) and the spec it implements (Worker and Go service rendering only) |
| `publicBackends` | `() => { component, prefix }[]` | Every Worker and Go service with a public address and its prefix, the longest first |
| `apiOwners` | `() => Component[]` | The components a website or a mobile app generates a client of |
| `classModuleStem` | `(className) => string` | A class's module file name without its extension: `ChatRoom` gives `chat-room` |
| `languageUi` | `{ website: string; mobile: string }` | The root README's paragraph on each UI type's language picker |

---

## What Gets Scaffolded

### Root files (always)
- `package.json` (project name + npm metadata)
- `.gco.spec.json` (scaffold manifest: version, org, domain, components, and the `i18n` block
  `{ "defaultLocale": "en", "maxTier": 1 }`; optionally `cloudflareTokenSecret`, which the next `add` writes into the
  generated deploy workflows: one secret's name for both environments, or
  `{ "staging": "<name>", "production": "<name>" }` when each has a token of its own)
- `i18n/`: the product's messages, shared by every localized component. `en.json` (every key with its `context`),
  `brief.md` (the translation brief, a stub to fill: `gco-i18n check` refuses it empty), the pseudo-locale catalogs
  `en-XA.json` and `ar-XB.json`, a translated catalog `<tag>.json` for every language the spec ships, and
  `translate.lock` with their records. The template holds a catalog for every language of the registry and `create`
  keeps the ones in the product's set, so a product that raises `maxTier` later has no catalog for the added
  languages: `gco-i18n sync` creates each one with the `translate: false` texts alone, and `gco-i18n translate` then
  fills them. `gco-i18n sync`
  derives each component's languages, routing and catalogs from these and the spec; `create` and `add` run it once,
  and each localized component's `dev`, `build` and test scripts run it again (`devkit/how-to/sync-and-check-locales.md`)
- `.npmrc` with org registry configuration
- `pnpm-workspace.yaml`
- `lefthook.yml` for git hooks, among them `i18n-check` (pre-commit) and `i18n-scope` (commit-msg)
- `commitlint.config.js`
- `.gitignore`
- `.github/workflows/` with release, security scan, and utility workflows
- `osv-scanner.toml` — vulnerability + licence exception ledger, generated
- `renovate.json`
- `.github/workflows/renovate.yml`
- `.github/release-please-config.json`
- `compose.yaml` with Traefik reverse proxy

### Per component type

**Website** (`website/<name>/`)
- Astro website built on the project's UI library (`packages/ui-library/`)
- A header language picker and a suggestion line in the browser's language, both from the UI library
- Vitest (unit + integration), and `@galanov-and-co/ui-checks` for the page check and the comparison with `main`
- Docker setup, CI workflow (`website-main-ci.yml`)

**Worker** (`edge/workers/<name>/`)
- Hono application with Drizzle ORM
- Wrangler config, Vitest (unit + integration with Cloudflare pool)
- Docker setup, CI workflow (`worker-api-ci.yml`)
- `compose.cloudflare.yaml` service entry

**Durable Object host** (`edge/workers/<host>/`)
- A Worker with no route and no HTTP app; `src/object-shell.ts` gives each class its storage, schema upgrades,
  scheduler, restore to an earlier point and erase
- A module per class, `src/<stem>.ts`, with its Drizzle migrations under `drizzle/<Class>/`
- Wrangler config, Vitest (unit + integration with Cloudflare pool)
- Docker setup, CI workflow (`worker-<host>-ci.yml`)
- `compose.cloudflare.yaml` service entry

**Go** (`server/<name>/`)
- Go service (net/http, modular architecture)
- Makefile, Docker setup, golangci-lint config
- CI workflow (`backend-api-ci.yml`)
- `compose.server.yaml` service entry + Postgres

**D1** (`edge/d1/<name>/`)
- Drizzle ORM schema + migration scripts
- Wrangler config for local D1 development
- `compose.cloudflare.yaml` d1-migrate service entry

**Mobile** (`mobile/<name>/`)
- Expo/React Native application, Jest (unit + integration), Maestro E2E
- `eas.json` build profiles; the `eas-build-pre-install` hook runs `tools/eas-registry-auth.mjs`, which gives
  the EAS builder's install the GitHub Packages credential. **Prerequisite for the first `eas build`:** an EAS
  environment variable `PACKAGES_READ_TOKEN` (visibility Secret, a classic PAT with `read:packages`) in every
  environment a build profile uses. Without it the hook stops and names the variable.

### E2E (`e2e/`)
- Playwright test scaffold
- Page object model base class
- Global setup with wait-for-server helper

## Licence

The tool's code is licensed under Apache-2.0. The templates it copies into a project, everything under `templates/`,
are licensed under MIT-0 ([`templates/LICENSE`](templates/LICENSE)), so a generated project owes Galanov & Co no notice
and carries no licence file of ours.
