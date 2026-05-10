# Remove Legacy Setup Scripts from Scaffolding Generator

**Created:** 2026-05-09
**Status:** Implemented
**Facets Affected:** create-gco-app (templates, CLI, docs)

---

## Executive Summary

The `create-gco-app` scaffolding generator already performs variable substitution at generation time via Eta templates,
but the generated project templates still ship legacy setup scripts (init + readiness checks) from the old
`new-project-template` repo. These two systems have significant overlap — both touch package names, domains, Go module
paths — creating a maintenance burden and confusing developer experience. This plan removes the setup scripts and their
supporting infrastructure (coordinator, state management, shared-values, docs), fills template gaps exposed by
their removal (including 18 backend Go files with hardcoded import paths), and replaces the readiness-check concept
with a lightweight `check` CLI command in `create-gco-app`.

## Change Overview

- **Delete**: All `scripts/setup/` directories from component templates (frontend, backend, worker-group)
- **Delete**: `worker-group` template directory entirely (only contains setup scripts + `check-bundle-size.js`, which
  moves to `worker/scripts/`)
- **Delete**: Setup-related npm scripts (`setup:apply`, `setup:check`) from root `package.json.eta`
- **Delete**: Setup documentation templates (`docs/core/how-to/setup.md`, `docs/core/overview/setup.md`) from both
  `templates/root/` and `.dev-scaffold/dev-app/`; remove corresponding links from `docs/INDEX.md` in both locations
- **Fill template gaps**: Convert 18 backend `.go` files to `.go.eta` with proper import path variables; convert
  `astro.config.ts` to `.eta`; add placeholder assets and SEO markers to frontend template
- **Add placeholder assets**: Add template placeholder files for logo, favicons, robots.txt, site.webmanifest,
  `.env.example`, and SEO meta values — using explicit `__PLACEHOLDER_*` patterns so the check command can detect them
- **Update docs**: Update `production-readiness.md` to reference `create-gco-app check`; fix `seo.md` reference to
  "the setup flow"
- **New**: `create-gco-app check` CLI command — stateless production-readiness scanner that checks for placeholder
  config values, missing/template-default assets, uncustomized SEO metadata, and template Go import paths

## Phases

### Phase 1: Delete Setup Scripts and Worker-Group Template

**Scope:** Remove all setup-related files from templates. Relocate `check-bundle-size.js` so it isn't lost. Clean up
all references in documentation indexes.

| Step | Description | Status |
|------|-------------|--------|
| 1.1 | Delete `templates/components/frontend/scripts/setup/` directory (frontend-init.ts, frontend-readiness-check.ts) | done |
| 1.2 | Delete `templates/components/backend/scripts/setup/` directory (backend-init.ts, backend-readiness-check.ts) | done |
| 1.3 | Move `templates/components/worker-group/scripts/check-bundle-size.js` to `templates/components/worker/scripts/check-bundle-size.js` | done |
| 1.4 | Delete `templates/components/worker-group/` directory entirely (setup scripts + now-empty scripts dir + tsconfig.json) | done |
| 1.5 | Update `templates/components/worker/package.json.eta` — fix `bundle-size:check` script path from `../scripts/check-bundle-size.js` to `./scripts/check-bundle-size.js` (it now lives inside the worker template) | done |
| 1.6 | Remove `setup:apply` and `setup:check` scripts from `templates/root/package.json.eta` | done |
| 1.7 | Delete `templates/root/docs/core/how-to/setup.md` | done |
| 1.8 | Delete `templates/root/docs/core/overview/setup.md` | done |
| 1.9 | Remove setup links from `templates/root/docs/INDEX.md` (lines 76 and 106) | done |
| 1.10 | Delete `.dev-scaffold/dev-app/docs/core/how-to/setup.md` | done (already absent) |
| 1.11 | Delete `.dev-scaffold/dev-app/docs/core/overview/setup.md` | done (already absent) |
| 1.12 | Remove setup links from `.dev-scaffold/dev-app/docs/INDEX.md` (lines 76 and 106) | done (already absent) |
| 1.13 | Update `templates/root/docs/core/overview/frontend/seo.md` line 108 — replace "The setup flow ensures" with description of how the scaffolding generator configures these values | done |
| 1.14 | Update `templates/root/docs/core/rules/frontend/production-readiness.md` — add `create-gco-app check` as a quality gate for validating production readiness | done |
| 1.15 | Verify no remaining references to setup scripts, coordinator, shared-values, state-path, bootstrap, or worker-group anywhere in `tools/create-gco-app/` (grep sweep) | done |

**Definition of Done:**

- [ ] No `scripts/setup/` directories exist in any component template
- [ ] `worker-group` template directory does not exist
- [ ] `check-bundle-size.js` is in `worker/scripts/` and the package.json.eta path is correct
- [ ] Root package.json.eta has no setup-related scripts
- [ ] No setup documentation templates remain
- [ ] No broken links in `docs/INDEX.md` (both `templates/root/` and `.dev-scaffold/`)
- [ ] `seo.md` no longer references "the setup flow"
- [ ] `production-readiness.md` references `create-gco-app check`
- [ ] Grep for `setup:apply`, `setup:check`, `coordinator`, `readiness`, `bootstrap`, `state-path`, `worker-group` across `tools/create-gco-app/` returns zero hits (excluding this plan and any check command implementation)

**Quality Assurance:**

- [ ] Run `pnpm build` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm test` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm lint` from `tools/create-gco-app/` — passes

**Progress:**

- [x] Planned
- [x] Implemented
- [ ] Reviewed

### Phase 2: Fill Template Gaps

**Scope:** Ensure Eta templates cover all substitutions that setup scripts previously handled, so generated projects
are fully configured at generation time without a post-generation setup step. This includes converting 18 backend Go
files to `.go.eta` templates — the largest single change in this plan.

**Documents:** [phase-2-template-gaps.md](./phase-2-template-gaps.md)

| Step | Description | Status |
|------|-------------|--------|
| 2.1 | Convert `templates/components/frontend/astro.config.ts` to `astro.config.ts.eta` — replace `'https://your-domain.com'` fallback with `'https://<%= it.domain %>'` | done |
| 2.2 | Convert all 18 backend `.go` files to `.go.eta` — replace every `github.com/galanov-and-co/new-project-template/backend/api` with `github.com/<%= it.orgRepo %>/<%= it.componentPath %>` (do NOT template third-party imports) | done (20 files) |
| 2.3 | Verify `templates/components/worker/wrangler.toml.eta` already handles database naming with component-scoped names (no `main-db` generic prefix that setup would have renamed) | done (confirmed) |
| 2.4 | Add placeholder asset files to frontend template: `public/logo.svg` (placeholder SVG), `public/logo.png`, `public/favicon.svg`, `public/favicon.ico`, `public/apple-touch-icon.png`, `public/favicon-96x96.png`, `public/web-app-manifest-192x192.png`, `public/web-app-manifest-512x512.png` | done |
| 2.5 | Add `public/robots.txt.eta` with `it.domain` for sitemap URL | done |
| 2.6 | Add `public/site.webmanifest.eta` with `it.componentName` for `name`/`short_name` and `__PLACEHOLDER_THEME_COLOR__` for theme/background colors | done |
| 2.7 | Add `frontend/.env.example` with documented env vars: `LHCI_GITHUB_APP_TOKEN=`, `GOOGLE_PSI_API_KEY=`, `TWITTER_SITE=`, `TWITTER_CREATOR=`, `AUTHOR_NAME=`, `THEME_COLOR=` | done |
| 2.8 | Update `BaseLayout.astro.eta` default description from `'A modern Astro frontend application.'` to `'__PLACEHOLDER_SITE_DESCRIPTION__'` | done |
| 2.9 | Update `index.astro.eta` default description to match BaseLayout placeholder pattern | done |
| 2.10 | Audit: run `create-gco-app create` with test parameters and diff the output against what setup scripts would have produced — identify any remaining gaps | pending (see notes) |

**Definition of Done:**

- [ ] `astro.config.ts.eta` uses `it.domain` for production URL (no `your-domain.com` fallback)
- [ ] All 18 backend `.go` files converted to `.go.eta` with correct `it.orgRepo`/`it.componentPath` variables — no hardcoded `galanov-and-co/new-project-template` paths remain
- [ ] Worker `wrangler.toml.eta` generates component-scoped database names directly (e.g., `<componentName>-main-db`) — no generic names that need renaming
- [ ] Frontend `public/` directory contains placeholder logo, favicon (including `web-app-manifest-*.png`), robots.txt, and site.webmanifest files
- [ ] Frontend `.env.example` documents all known env vars
- [ ] SEO meta descriptions use `__PLACEHOLDER_SITE_DESCRIPTION__` pattern
- [ ] site.webmanifest uses `__PLACEHOLDER_THEME_COLOR__` for color fields
- [ ] Test scaffold produces a project with no template placeholders that would have required setup scripts

**Quality Assurance:**

- [ ] Run `pnpm build` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm test` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm lint` from `tools/create-gco-app/` — passes
- [ ] Manual test: `npx create-gco-app create test-project --org test-org --domain test.dev --frontend main --worker api --backend api --d1 main --no-install --no-git` produces correct output in all files

**Progress:**

- [x] Planned
- [x] Implemented
- [ ] Reviewed

### Phase 3: Add `check` Command

**Scope:** Add a `create-gco-app check` CLI command that scans a generated project for remaining placeholder values
and reports what still needs manual configuration (Cloudflare D1 database IDs, template-default assets, SEO
placeholders, etc.). Includes checks for both worker and D1 component types.

**Documents:** [phase-3-check-command.md](./phase-3-check-command.md)

| Step | Description | Status |
|------|-------------|--------|
| 3.1 | Create `src/commands/check.ts` — Commander registration with project root discovery (reuse manifest find logic) | done |
| 3.2 | Create `src/check.ts` — core check logic with check categories: config placeholders, asset/branding, SEO readiness, template import paths | done |
| 3.3 | Implement config placeholder checks: `placeholder-replace-with-*` in worker AND d1 wrangler.toml files, empty `.env` values | done |
| 3.4 | Implement asset/branding checks: logo files exist and don't match template-default hash, favicon files exist and don't match template-default hash, site.webmanifest exists with customized name/colors | done |
| 3.5 | Implement SEO checks: `__PLACEHOLDER_SITE_DESCRIPTION__` still present in layouts/pages, `__PLACEHOLDER_THEME_COLOR__` still in webmanifest | done |
| 3.6 | Implement defense-in-depth check: scan `.go` files in backend components for `galanov-and-co/new-project-template` (catches future Go files added without `.eta` conversion) | done |
| 3.7 | Output a human-readable checklist grouped by component: what's configured vs what still needs attention | done |
| 3.8 | Register the `check` command in `src/index.ts` | done |
| 3.9 | Add tests for the check command | done (18 tests) |
| 3.10 | Add a test that verifies embedded placeholder asset hashes match actual template asset files (prevents hash drift) | done |

**Definition of Done:**

- [ ] `create-gco-app check` runs from a generated project directory
- [ ] Reports placeholder D1 database IDs in both worker and d1 component wrangler.toml files
- [ ] Reports empty or placeholder CI tokens (if `.env` files exist)
- [ ] Reports template-default logo/favicon files (hash comparison against known placeholder assets)
- [ ] Reports uncustomized SEO meta (`__PLACEHOLDER_SITE_DESCRIPTION__`, `__PLACEHOLDER_THEME_COLOR__`)
- [ ] Reports `site.webmanifest` with placeholder values
- [ ] Reports Go files containing template import paths (defense-in-depth)
- [ ] Exits 0 when all checks pass, exits 1 when issues found
- [ ] Output is grouped by component and actionable (tells user what to do)
- [ ] Tests cover: clean project (all pass), project with placeholders (reports issues), non-project directory (clear error)
- [ ] Hash drift test: embedded hashes match actual template placeholder asset files

**Quality Assurance:**

- [ ] Run `pnpm build` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm test` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm lint` from `tools/create-gco-app/` — passes
- [ ] Manual test: run `check` against a freshly scaffolded project — reports D1 placeholder IDs, placeholder logo/favicons, placeholder SEO meta

**Progress:**

- [x] Planned
- [x] Implemented
- [ ] Reviewed

### Phase 4: Final Review

**Scope:** Comprehensive review of all changes across Phases 1-3.

| Step | Description | Status |
|------|-------------|--------|
| 4.1 | Review all changes across phases 1-3 | pending |

**Definition of Done:**

- [ ] All quality gates pass
- [ ] No Must Fix or Should Fix items remain
- [ ] No dead code referencing setup scripts, coordinator, or worker-group
- [ ] No broken documentation links
- [ ] Generated projects are fully functional without setup scripts
- [ ] Out-of-scope improvements documented as Suggestions

**Quality Assurance:**

- [ ] Run `pnpm build` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm test` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm lint` from `tools/create-gco-app/` — passes
- [ ] Verify cross-phase integration consistency

**Progress:**

- [ ] Planned
- [ ] Implemented
- [ ] Reviewed

## Decisions

### Eliminate setup scripts entirely vs keep a thin setup layer

**Context:** The scaffolding generator and setup scripts overlap significantly. We need to decide how much of the
setup system to retain.

**Options Considered:**

| Option | Pros | Cons |
|--------|------|------|
| A: Absorb everything into generator, no post-gen tooling | Simplest, single system | Loses readiness validation |
| B: Generator + thin `configure` command for secrets/IDs | Guided experience for tokens | Two systems to maintain |
| C: Generator + read-only `check` command (chosen) | Single generative system + stateless scanner, preserves validation, scales trivially | No automated secret filling |

**Decision:** Option C — the generator handles all substitution, and a stateless `check` command replaces the
readiness checks. The check command is the most valuable part of the old system (catching forgotten config) without
the maintenance cost of init scripts, coordinator, or state management. D1 (which already has no setup script) proves
this model works.

### Where to put the `check` command

**Context:** The check functionality could live in the generated project (as npm scripts) or in the `create-gco-app` CLI.

**Options Considered:**

| Option | Pros | Cons |
|--------|------|------|
| npm script in generated project | No CLI dependency after scaffold | Requires shipping check logic in every project, maintenance burden |
| `create-gco-app check` CLI command | Single source of truth, auto-updated | Requires `create-gco-app` to be available |

**Decision:** `create-gco-app check` CLI command. It keeps check logic in one place, automatically benefits from
updates, and `create-gco-app` is already a dev dependency in scaffolded projects (via the pnpm workspace). The
command discovers the project root via the existing `.gco.spec.json` manifest lookup.

### What to do with `worker-group` template

**Context:** `worker-group` only contains setup scripts and `check-bundle-size.js`. The scaffolding generator
already has separate `worker` and `d1` component types.

**Options Considered:**

| Option | Pros | Cons |
|--------|------|------|
| Keep worker-group as a composite template | Familiar from old repo | Redundant with worker + d1, setup scripts are being removed |
| Delete worker-group, relocate check-bundle-size.js | Clean, no dead templates | Must update bundle-size script path in worker/package.json.eta |

**Decision:** Delete `worker-group` entirely. Move `check-bundle-size.js` into `worker/scripts/` (where the worker
template already has a `scripts/` directory). Update the `bundle-size:check` script path in `worker/package.json.eta`.

### GitHub link in generated index page

**Context:** The old `frontend-init.ts` added a GitHub repo link to `index.astro`. The new template's
`index.astro.eta` never had this link.

**Decision:** Out of scope. This is a new feature, not a gap exposed by removing setup scripts. The current
template has no GitHub link, and removing setup scripts doesn't change that. Can be added separately if desired.

## Open Questions

- Should the `check` command support a `--ci` flag that exits non-zero for CI pipelines? (Tentatively yes — exit 1
  when placeholders remain, which works for both interactive and CI use.)
- Are there any generated projects already using the setup scripts that would need a migration guide? (Likely no —
  this is a new scaffolding system, not a migration of existing projects.)

## References

- [Investigation conversation: setup script vs scaffolding generator overlap analysis]
- Old repo setup system: `/Users/agalanov/Code/new-project-template/utils/setup/`
- Scaffolding generator source: `tools/create-gco-app/src/`
- Template files: `tools/create-gco-app/templates/`
