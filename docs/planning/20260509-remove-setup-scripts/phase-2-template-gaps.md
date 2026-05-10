# Phase 2: Fill Template Gaps

**Parent Plan:** [plan.md](./plan.md)

---

## Scope

Ensure Eta templates produce fully configured output at generation time for all substitutions that setup scripts
previously handled. Add placeholder asset files (logo, favicons, robots.txt, webmanifest) and explicit placeholder
markers for SEO metadata so the `check` command (Phase 3) can detect uncustomized values.

The largest change: converting 18 backend `.go` files to `.go.eta` templates. These files currently have hardcoded
`github.com/galanov-and-co/new-project-template/backend/api` import paths — the old setup script did recursive
find-and-replace; now the templates must generate correct paths from the start.

After this phase, a generated project should have:
- All code-level values substituted (names, paths, domains)
- Placeholder assets that are obviously "replace me" (detectable by hash)
- Explicit `__PLACEHOLDER_*` markers for values that need project-specific content
- A `.env.example` documenting available env vars

**Out of scope:**
- Adding new template parameters to the CLI (the required context — `projectName`, `org`, `domain`, `componentName`,
  `componentPath`, `orgRepo` — is already collected)
- CI token management (handled by the `check` command in Phase 3)
- GitHub link in `index.astro` (new feature, not a gap — see Decisions in plan.md)

## Design

The Eta template context already provides all the variables needed. The gaps fall into three categories:

**Gap 1 — Static files that should be Eta templates:** Some files were shipped without `.eta` extension, expecting
setup scripts to fill them in later. These just need renaming and variable interpolation.

**Gap 2 — Backend Go files with hardcoded imports:** 18 `.go` files contain
`github.com/galanov-and-co/new-project-template/backend/api/...` import paths. Each needs conversion to `.go.eta`
with `it.orgRepo` and `it.componentPath`. Only project-internal imports should be templated — third-party imports
(e.g. `github.com/stretchr/testify`) must remain unchanged.

**Gap 3 — Missing asset/config files:** The frontend template has no `public/` directory at all. We need to add
placeholder assets and config files so generated projects have a working starting point and the `check` command has
something to validate against.

**Placeholder strategy:**
- **Config values** use `__PLACEHOLDER_*` prefix pattern (e.g., `__PLACEHOLDER_SITE_DESCRIPTION__`,
  `__PLACEHOLDER_THEME_COLOR__`). Unmistakably a placeholder, zero collision risk with real content, trivial to grep.
- **Asset files** (logo, favicons) are minimal placeholder images. The `check` command stores their SHA256 hashes
  and flags files that still match the template default.

**Template context variables available (from `src/engine/template.ts`):**
- `it.projectName` — project name
- `it.org` — GitHub organization
- `it.orgRepo` — `${org}/${projectName}`
- `it.domain` — root domain
- `it.componentName` — component name
- `it.componentPath` — e.g. `frontend/main`
- `it.components` — all project components
- `it.dependencies` — npm/Go dependency versions
- `it.hasComponentType` — boolean flags per component type

## Changes by Facet

**Frontend templates — Eta conversions** (`templates/components/frontend/`):

- `astro.config.ts` → `astro.config.ts.eta`
  - Line 27 has `return productionUrl || 'https://your-domain.com';`
  - Replace with `return productionUrl || 'https://<%= it.domain %>';`

- `src/layouts/BaseLayout.astro.eta` (already .eta)
  - Line 18: change default `description` from `'A modern Astro frontend application.'` to
    `'__PLACEHOLDER_SITE_DESCRIPTION__'`

- `src/pages/index.astro.eta` (already .eta)
  - Line 6: change default `description` to `'__PLACEHOLDER_SITE_DESCRIPTION__'`

**Frontend templates — New placeholder assets** (`templates/components/frontend/public/`):

- `public/logo.svg` — Minimal SVG placeholder with "Replace with project logo" text.
  Keep it simple (a few lines of SVG), sized appropriately (e.g. 200x200 viewBox).

- `public/logo.png` — Minimal placeholder PNG. The point is existence + hash detection.

- `public/favicon.svg` — Placeholder SVG favicon (simple colored square or similar).

- `public/favicon.ico` — Placeholder ICO file.

- `public/favicon-96x96.png` — Placeholder PNG at 96x96.

- `public/apple-touch-icon.png` — Placeholder PNG at 180x180.

- `public/web-app-manifest-192x192.png` — Placeholder PNG at 192x192 (referenced by webmanifest).

- `public/web-app-manifest-512x512.png` — Placeholder PNG at 512x512 (referenced by webmanifest).

- `public/robots.txt.eta` — Template with Eta variable for sitemap URL:
  ```
  User-agent: *
  Allow: /
  Sitemap: https://<%= it.domain %>/sitemap-index.xml
  ```

- `public/site.webmanifest.eta` — Template with Eta variables and placeholders:
  ```json
  {
    "name": "<%= it.componentName %>",
    "short_name": "<%= it.componentName %>",
    "icons": [
      { "src": "/web-app-manifest-192x192.png", "sizes": "192x192", "type": "image/png", "purpose": "maskable" },
      { "src": "/web-app-manifest-512x512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
    ],
    "theme_color": "__PLACEHOLDER_THEME_COLOR__",
    "background_color": "__PLACEHOLDER_THEME_COLOR__",
    "display": "standalone"
  }
  ```

**Frontend templates — New .env.example:**

- `.env.example` — Documents all known env vars with empty/safe values:
  ```
  LHCI_GITHUB_APP_TOKEN=
  GOOGLE_PSI_API_KEY=
  TWITTER_SITE=
  TWITTER_CREATOR=
  AUTHOR_NAME=
  THEME_COLOR=
  ```

**Backend templates — Go file conversions** (`templates/components/backend/`):

All 18 `.go` files below must be renamed to `.go.eta` and have their project-internal imports templated.
Only the `github.com/galanov-and-co/new-project-template/backend/api` prefix changes — third-party imports
(`github.com/stretchr/testify`, `github.com/go-chi/chi`, etc.) remain unchanged.

Replacement pattern: `github.com/galanov-and-co/new-project-template/backend/api` →
`github.com/<%= it.orgRepo %>/<%= it.componentPath %>`

Files to convert (26 import occurrences across 18 files):

- `modules/architecture_test.go` — 1 const
- `modules/health/facade.go` — 2 imports
- `modules/health/facade_test.go` — 2 imports
- `modules/health/export_test.go` — 2 imports
- `modules/health/internal/handler.go` — 1 import
- `modules/health/internal/handler_test.go` — 2 imports
- `modules/health/internal/service_test.go` — 1 import
- `pkg/middleware/tracing.go` — 1 const (tracer name)
- `pkg/middleware/middleware_test.go` — 1 import
- `pkg/httputil/error.go` — 1 import
- `pkg/httputil/openapi_validator.go` — 1 import
- `pkg/httputil/openapi_validator_test.go` — 1 import
- `pkg/httputil/auth_test.go` — 1 import
- `pkg/httputil/chain_test.go` — 1 import
- `pkg/httputil/error_test.go` — 2 imports
- `pkg/httputil/json_test.go` — 1 import
- `pkg/httputil/sloghandler_test.go` — 1 import
- `pkg/config/config_test.go` — 1 import
- `pkg/apperr/error_test.go` — 1 import
- `pkg/dbutil/args_test.go` — 1 import

Note: Some files without project-internal imports (e.g., `pkg/httputil/chain.go`, `pkg/httputil/json.go`,
`modules/health/types.go`, `modules/health/internal/service.go`, `modules/health/internal/database_checker.go`)
do NOT need conversion — they only import standard library or third-party packages.

**Worker templates** (`templates/components/worker/`):

- `wrangler.toml.eta` — verify database naming pattern.
  - The old setup script replaced `main-db` with `{workerName}-main-db`.
  - The Eta template should already generate component-scoped names using `it.componentName`.
  - Verify: grep for `main-db` in `wrangler.toml.eta` to confirm it uses `<%= it.componentName %>-main-db`
    or equivalent.

## Implementation Steps

| # | Step | Files | Notes |
|---|------|-------|-------|
| 1 | Rename `astro.config.ts` to `.eta`, replace `your-domain.com` with `<%= it.domain %>` | `templates/components/frontend/astro.config.ts.eta` | Line 27 fallback URL |
| 2 | Update `BaseLayout.astro.eta` description default | `templates/components/frontend/src/layouts/BaseLayout.astro.eta` | Line 18 |
| 3 | Update `index.astro.eta` description default | `templates/components/frontend/src/pages/index.astro.eta` | Line 6 |
| 4 | Rename all 18 backend `.go` → `.go.eta`, template internal imports | `templates/components/backend/**/*.go.eta` | 26 occurrences, only project-internal paths |
| 5 | Create placeholder logo files | `templates/components/frontend/public/logo.svg`, `logo.png` | Minimal "replace me" assets |
| 6 | Create placeholder favicon files | `templates/components/frontend/public/favicon.svg`, `favicon.ico`, `favicon-96x96.png`, `apple-touch-icon.png`, `web-app-manifest-192x192.png`, `web-app-manifest-512x512.png` | Minimal placeholders, matching webmanifest refs |
| 7 | Create `robots.txt.eta` | `templates/components/frontend/public/robots.txt.eta` | Use `it.domain` for sitemap URL |
| 8 | Create `site.webmanifest.eta` | `templates/components/frontend/public/site.webmanifest.eta` | Use `it.componentName` for name, `__PLACEHOLDER_THEME_COLOR__` for colors |
| 9 | Create `.env.example` | `templates/components/frontend/.env.example` | Document known env vars |
| 10 | Verify worker `wrangler.toml.eta` database names | `templates/components/worker/wrangler.toml.eta` | Confirm component-scoped naming |
| 11 | Run full scaffold test and diff output | - | Create test project, inspect all files |

## Quality Assurance

- [ ] Run `pnpm build` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm test` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm lint` from `tools/create-gco-app/` — passes
- [ ] Manual test: scaffold a project with all component types, verify:
  - `astro.config.ts` has correct production URL (not `your-domain.com`)
  - All `.go` files have correct import paths (no `galanov-and-co/new-project-template` references)
  - `wrangler.toml` has component-scoped database names (not generic `main-db`)
  - `public/` directory contains logo, favicon (all 8 files), robots.txt, and site.webmanifest
  - `BaseLayout.astro` description is `__PLACEHOLDER_SITE_DESCRIPTION__`
  - `site.webmanifest` has correct `name` and `__PLACEHOLDER_THEME_COLOR__` for colors
  - `robots.txt` has correct sitemap domain
  - `.env.example` exists with documented vars
