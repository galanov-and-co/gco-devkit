# @galanov-and-co/gco-doctor

Single entry point for GCO project compliance and production-readiness checks:
scaffold conformance, asset/SEO readiness, database structure, and wiki-native
project profile.

```
gco-doctor [--root <path>]   # default: current working directory
gco-doctor --rule <name>     # run a single named rule
gco-doctor --list            # list available rules
```

Rules: `scaffold`, `assets`, `seo`, `db-structure`, `i18n`, `project-profile`,
`expo-notifier`, `deploy`, `goose-version`, `binding-parity`, `version-metadata`, `api-areas`. Exits
non-zero if any rule reports an error.

`api-areas` finds in `.gco.spec.json` what `create-gco-app` refuses to add. A Worker or Go service
records one of `"area"`, for an API at `/api/<area>`, and `"internal": true`, for no public address;
both, or either on another component, is an error. So is an area that is not one plain segment (or
one inside another, `user/session`), that two components share, or whose spec would take the name of
another file of `packages/openapi/`. While `user/session` is an area, a path in
`packages/openapi/user.yaml` that starts with `/session`, or with a path parameter, is an error too:
the nested API would take its requests. A website named `api`, `edge` or `server` is an error. A
component with neither is of a project from before areas: it keeps working at its address, and warns.

`binding-parity` holds a Worker's D1 bindings in `.gco.spec.json`, in its generated
`src/worker.generated.ts` and in each env the template writes (the top level, `[env.staging]`
and `[env.production]`) of the generated bindings region of its `wrangler.toml` to one set of
binding names. A binding one of them lacks, or holds that the manifest does not, is an error
naming the file and the env, even when the region holds no block for that env. So is a
missing generated file, a region that never closes, and a region that is not TOML. A Worker
whose `wrangler.toml` has no region, one scaffolded before create-gco-app 10, is not read.

`version-metadata` holds a Durable Object host, a Worker with `"role": "durable-object"` in
`.gco.spec.json`, to binding `CF_VERSION_METADATA` in its `wrangler.toml` as
`[version_metadata]`, `[env.staging.version_metadata]` and `[env.production.version_metadata]`:
the host's scheduler reads its version there, and no env inherits a binding from the top level.
A level without the table, or whose table binds another name, is an error naming the level. A
Worker of another role is not asked, even one that declares a class of its own, and neither is
a host with `deployments`. A missing `wrangler.toml`, or one that is not TOML, is `deploy`'s
to report.

`goose-version` holds a Go service's goose library to the goose the project's Postgres
database package runs. That one is the version in the installed
`@galanov-and-co/postgres-migrate`'s `goose-version` file, which the migration image builds
and the Go `Makefile` runs. A go.mod requiring `github.com/pressly/goose/v3` at another
version is an error at its line, and so is a database package without postgres-migrate
installed. An installed postgres-migrate that publishes no `goose-version` (a release before
it) warns. A project with no Postgres database, or no go.mod requiring goose, has nothing to
check.

`deploy` reads the `wrangler.toml` of each website and Worker. `[env.staging]` and
`[env.production]` each declare their own routes, if any: a Worker reached only through
bindings, a Durable Object host among them, declares none. Every route is written
`{ pattern, zone_name }` in `routes` or as a one-entry `route` table, never both (never a
bare string, a custom domain, `zone_id` or an empty `zone_name`), and `workers_dev` and
`preview_urls` must be `false` in each, with routes or without, set there or at the top
level. A top-level `route` or `routes` is an error, since every environment inherits it. A
website must declare a production route that serves its `config.PROD_SITE_URL`, an origin
(an error otherwise). The production verify fetches the
literal `verify-url` its production caller in `.github/workflows/` passes, else
`PROD_SITE_URL`: a `verify-url` on an unrouted host, or with a query or fragment, is an
error, and a path no production route serves warns. Its `STAGING_SITE_URL` host is matched
against the staging routes as a warning only. Hosts match case-insensitively, when equal,
or by suffix when the pattern host begins with `*`; a scheme in front of a pattern is
ignored. A website with neither a `wrangler.toml` nor a `cloudflare.config.ts` yet (before
`pnpm mode:static` or `mode:ssr`) and a `wrangler.json(c)` alone are warnings; a Worker with
no config is an error, and so is a `wrangler.json(c)` beside a `wrangler.toml`, in a rendered
deployment too, since wrangler deploys the JSON. Other environments are not checked.

An SSR website deploys its `cloudflare.config.ts` instead of a `wrangler.toml`, one build per
mode. `deploy` resolves its `staging` and `production` cases as `astro build --mode <env>`
does, with `@cloudflare/config` from the `cf` the website installs, or, before `cf` is
installed, by evaluating the file with `cf/config` replaced by plain functions. Each
`triggers.fetch({ pattern, zone })` is a route, `workersDev` and `previewUrls` must be
`false`, and the route and site-URL checks above apply to each case, their findings worded
in the file's terms. A file that does not resolve for either mode is an error.

A Worker whose `wrangler.toml` is only a template, rendered into one package per
deployment, declares where those land with `deployments` on its `.gco.spec.json`
component: a path pattern relative to the project root, `*` matching within one
directory name (`{ "type": "worker", "name": "gateway", "path": "edge/workers/gateway",
"deployments": "deploy/*/gateway" }`). The template is then not asked for
`[env.staging]` or `[env.production]`. Each directory the pattern matches must hold a
`wrangler.toml` with exactly one env table, named by a deploy environment (`staging`,
`stg`, `production` or `prod`, the mapping gco-devkit's `deploy-environment` action
holds), with its `name` written in it, and that table passes the route and
`workers_dev`/`preview_urls` checks above; a top-level `route` or `routes` is an error
there too. A pattern that matches no directory, a matched directory without a
`wrangler.toml`, a pattern that is not relative (absolute, `.` or `..` segments, `**`)
and `deployments` on a website are errors. A Worker without `deployments` is checked
as above.

`expo-notifier` errors on any
repository whose pnpm workspace declares a named catalog containing an `expo`
key and which carries no workflow with a `schedule:` trigger calling
`gco-mobile-expo-adoptable.yml@v1`. `create-gco-app` emits the Expo catalog and
that caller from a single condition — a mobile component — so a scaffolded app
satisfies the rule from birth whether or not it has one. The caller alone does
not achieve this: it is mobile-gated, so while the catalog was emitted
unconditionally every non-mobile scaffold failed this rule from birth.
`src/runner.ts` carries the registration constraint in full.

`seo` reports, for a product with a website, the placeholder meta description
(`__PLACEHOLDER_SITE_DESCRIPTION__`) where it is the `message` of a key in the
product's English source catalog, `i18n/en.json`, on that line, and tells the
developer to replace it and to remove `"translate": false` from the key in the
same edit; a `seo.home.description` there whose message is written and which
still carries `"translate": false`, since every language would then show the
English: a warning, and an error with `GCO_DOCTOR_PRODUCTION=true`, which the
production deploy sets (`gco-website-deploy-production.yml`); the placeholder in
any `.astro`, `.ts`, `.tsx` or `.html` file under a website's `src/`; and the
placeholder theme color in a website's `public/site.webmanifest`. A missing or
malformed `i18n/en.json` reports nothing under `seo`.

`i18n`: the `.gco.spec.json` `i18n` block belongs to `@galanov-and-co/i18n-cli`.
The rule runs the project's installed `gco-i18n preflight --json` and reports its
problems, or asks for the tool to be installed. A block without `maxTier`, a
`locales` list among them, or no block at all fails with the refusal the tool
gives. The doctor does not depend on the tool, whose dependencies it would
otherwise carry into every project.

The rule also asks for the bundle-input gate in every component whose build
makes a Worker script: a `worker` with `"i18n": true`, and a `website` that
depends on `@astrojs/cloudflare` (SSR mode). Its `build` script, or a script that
`build` runs by name (`pnpm <script>`, `pnpm run <script>`, `npm run <script>`,
each with one-token flags such as `--silent`), must run `gco-i18n bundle-inputs`.
A static website, a mobile app and a Go service build no Worker script and are
not asked, nor is a Worker without `"i18n": true`, which carries no catalog. The check reads the script text: it does not see the order of the
commands or whether a failure stops the build, so `gco-i18n bundle-inputs || true`,
or the gate placed before the build, passes it. A flag whose value is a separate
token is read as the script name: `pnpm --filter web build` is followed to `web`,
not `build`, and a filtered call runs another package's script anyway.

The rule also reports a pseudo-locale gate that is not wired, since each is off until the
product turns it on and a removed one leaves every job green. A product with a website must have the `en-XA` and
`ar-XB` sweep, `e2e/i18n-sweep.e2e.test.ts`, and a workflow calling gco-devkit's `gco-e2e-ci.yml` on `e2e` (its
`e2e-path` default), which runs it. Each component must have a workflow calling gco-devkit's reusable with
`enable-pseudo-scan: true` (the YAML `true`, or the string `'true'`; an expression does not count) for its
directory: a website `gco-website-ci.yml` and `gco-website-deploy-production.yml` (`website-path`, default
`website`), a Worker `gco-workers-ci.yml` and `gco-workers-deploy.yml`, a mobile app `gco-mobile-ci.yml`
(`service-path`); a Worker without `"i18n": true` is not asked. A caller is matched by the `galanov-and-co/gco-devkit` reusable it calls, at any ref, and the
inputs it passes, never by its own file name; a fork's copy and a job whose `if` is the literal `false` do not count.
A deploy's path given as an expression, as a deploy chosen at dispatch passes it, covers every component of the type;
a CI caller's does not. A workflow that does not parse is reported, and while one does not, no caller is reported
missing, since it may be the one; a directory or broken link with a workflow's name is skipped.

The `project-profile` rule is advisory
(warn-only): it nudges projects toward the wiki-native model (no local `docs/`,
a reachable `gco-wiki` checkout with the project's section, and wiki wiring in
`.claude/settings.json`) without failing pre-wiki repos.
