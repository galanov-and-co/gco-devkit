# Phase 3: Add `check` Command

**Parent Plan:** [plan.md](./plan.md)

---

## Scope

Add a `create-gco-app check` CLI command that scans a generated project for remaining placeholder values,
template-default assets, and uncustomized SEO metadata. This replaces the old `setup:check` / readiness-check
system with a stateless, maintainable alternative.

**In scope:**
- Command registration and project root discovery
- Four check categories: config placeholders, asset/branding, SEO readiness, template import paths
- Scanning both worker AND d1 component types for placeholder database IDs
- Human-readable output with actionable guidance
- Exit code conventions (0 = clean, 1 = issues found)
- Tests, including hash drift prevention

**Out of scope:**
- Automated filling of placeholder values (users edit manually)
- State management or bootstrap tracking
- CI-specific output formatting (plain text works for both)

## Design

The `check` command is intentionally simple — a stateless file scanner with pattern matching and hash comparison.
No state files, no coordinator, no facet registry.

**Flow:**
1. Discover project root via `.gco.spec.json` manifest (reuse existing `findManifest` from `src/manifest/find.ts`)
2. Read manifest to get component list
3. For each component, run applicable checks based on component type
4. Aggregate results and print grouped output
5. Exit 0 if clean, exit 1 if placeholders remain

### Check Categories

**Category 1: Config Placeholders** — pattern matching in config files

| Pattern | Component types | Files | What it means |
|---------|----------------|-------|---------------|
| `placeholder-replace-with-` | worker, d1 | `wrangler.toml` | D1 database ID not yet created |
| Empty value after `=` | frontend | `.env` | CI token not configured |

Note: D1 is its own component type in the scaffolding generator and has its own `wrangler.toml` with placeholder
database IDs. The check must scan both worker and d1 components.

**Category 2: Asset/Branding** — file existence + hash fingerprinting

| Check | Files | Detection |
|-------|-------|-----------|
| Logo is template default | `public/logo.svg`, `public/logo.png` | SHA256 matches known placeholder hash |
| Favicons are template default | `public/favicon.svg`, `public/favicon.ico`, `public/apple-touch-icon.png`, `public/favicon-96x96.png` | SHA256 matches known placeholder hash |
| Webmanifest icons are template default | `public/web-app-manifest-192x192.png`, `public/web-app-manifest-512x512.png` | SHA256 matches known placeholder hash |
| site.webmanifest colors | `public/site.webmanifest` | Contains `__PLACEHOLDER_THEME_COLOR__` |

For hash comparison: the `check` command embeds the SHA256 hashes of placeholder assets generated in Phase 2.
When a file's hash matches the template default, it's flagged. Changed files (even slightly) pass automatically —
no false positives.

**Category 3: SEO Readiness** — grep for explicit placeholder markers

| Pattern | Files | What it means |
|---------|-------|---------------|
| `__PLACEHOLDER_SITE_DESCRIPTION__` | `src/layouts/*.astro`, `src/pages/*.astro` | Default meta description not customized |
| `__PLACEHOLDER_THEME_COLOR__` | `public/site.webmanifest` | Theme color not set |

**Category 4: Template Import Paths (defense-in-depth)** — catch template artifacts in generated code

| Pattern | Component types | Files | What it means |
|---------|----------------|-------|---------------|
| `galanov-and-co/new-project-template` | backend | `**/*.go` | Go import paths were not properly templated |

This guards against future Go files being added to the backend template without `.eta` conversion. If Phase 2
correctly converts all files, this check will never fire on a freshly scaffolded project — but it catches drift
if someone adds a new `.go` file to the template and forgets to make it an `.eta` template.

### Output Format

```
Checking project: my-project (4 components)

cloudflare/workers/api
  ✗ wrangler.toml:12 — D1 database ID is a placeholder
      → Create database with `wrangler d1 create <name>` and replace the placeholder ID
  ✗ wrangler.toml:18 — D1 database ID is a placeholder
  ✗ wrangler.toml:24 — D1 database ID is a placeholder

cloudflare/d1/main
  ✗ wrangler.toml:8 — D1 database ID is a placeholder
  ✗ wrangler.toml:16 — D1 database ID is a placeholder
  ✗ wrangler.toml:24 — D1 database ID is a placeholder

frontend/main
  ✗ public/logo.svg — still using template placeholder logo
      → Replace with your project logo
  ✗ public/favicon.ico — still using template placeholder favicon
      → Generate favicons at https://realfavicongenerator.net/
  ✗ src/layouts/BaseLayout.astro — meta description is placeholder
      → Replace __PLACEHOLDER_SITE_DESCRIPTION__ with your site description
  ✗ public/site.webmanifest — theme color is placeholder
      → Replace __PLACEHOLDER_THEME_COLOR__ with your brand color (e.g. #4f46e5)

backend/api
  ✓ All checks passed

Summary: 10 issues in 3 components
```

### Extensibility

Adding a new check type requires:
1. Define the check function (pattern match, file existence, or hash comparison)
2. Map it to the relevant component type(s)
3. Add actionable message

No registry, no config files, no state. A new check is ~10 lines of code.

## Changes by Facet

**create-gco-app source** (`tools/create-gco-app/src/`):

- `src/check.ts` — Core check logic
  - `checkProject(projectRoot, manifest): CheckResult[]` — orchestrates scanning per component
  - `checkConfigPlaceholders(componentPath, componentType): CheckResult[]` — pattern matching in
    wrangler.toml (worker + d1) and .env (frontend)
  - `checkAssets(componentPath): CheckResult[]` — file existence + hash comparison for logo/favicon
  - `checkSeoReadiness(componentPath): CheckResult[]` — placeholder marker detection
  - `checkTemplateImportPaths(componentPath): CheckResult[]` — Go import path scanning
  - `formatResults(results): string` — human-readable grouped output
  - `PLACEHOLDER_ASSET_HASHES: Record<string, string>` — embedded SHA256 hashes of template defaults

- `src/commands/check.ts` — Commander command registration
  - No required arguments (discovers project from cwd)
  - Optional `--component <path>` flag to check a single component
  - Uses `findManifest` and `readManifest` from existing manifest module

- `src/index.ts` — Register the new command

**Tests** (`tools/create-gco-app/tests/`):

- `check.test.ts`
  - Test config placeholder detection (wrangler.toml with/without placeholders, for both worker and d1 types)
  - Test asset hash comparison (matching vs non-matching hashes)
  - Test SEO placeholder detection
  - Test Go import path detection
  - Test output formatting
  - Test exit code (0 clean, 1 issues)
  - Test non-project directory (clear error message)
  - **Hash drift test**: compute SHA256 of actual template placeholder assets (from `templates/components/frontend/public/`)
    and assert they match the values in `PLACEHOLDER_ASSET_HASHES`. This test fails if placeholder assets are updated
    without updating the embedded hashes — prevents silent drift.

## Implementation Steps

| # | Step | Files | Notes |
|---|------|-------|-------|
| 1 | Create `src/check.ts` with CheckResult interface and check runner | `src/check.ts` | Define types, orchestration |
| 2 | Implement config placeholder checks | `src/check.ts` | Regex for `placeholder-replace-with-`, empty `.env` values; apply to worker + d1 types |
| 3 | Compute SHA256 hashes of placeholder assets from Phase 2 and embed as constants | `src/check.ts` | Hash all 8 placeholder image files |
| 4 | Implement asset/branding checks | `src/check.ts` | File existence + hash comparison |
| 5 | Implement SEO readiness checks | `src/check.ts` | Grep for `__PLACEHOLDER_*` patterns |
| 6 | Implement template import path checks | `src/check.ts` | Grep `.go` files for `galanov-and-co/new-project-template` |
| 7 | Implement result formatting and output | `src/check.ts` | Grouped by component, actionable messages |
| 8 | Create `src/commands/check.ts` | `src/commands/check.ts` | Commander registration, manifest discovery |
| 9 | Register in `src/index.ts` | `src/index.ts` | Import and attach |
| 10 | Add unit tests | `tests/check.test.ts` | All check categories + edge cases |
| 11 | Add hash drift test | `tests/check.test.ts` | Verify embedded hashes match template files |
| 12 | Manual integration test | - | Run against freshly scaffolded project |

## Quality Assurance

- [ ] Run `pnpm build` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm test` from `tools/create-gco-app/` — passes
- [ ] Run `pnpm lint` from `tools/create-gco-app/` — passes
- [ ] Manual test: scaffold project with workers + d1, run `check`, confirm D1 placeholder IDs reported for BOTH component types
- [ ] Manual test: scaffold project with frontend, run `check`, confirm placeholder logo/favicons and SEO meta reported
- [ ] Manual test: replace a logo file in scaffolded project, run `check`, confirm it no longer flags that file
- [ ] Manual test: replace `__PLACEHOLDER_SITE_DESCRIPTION__` in BaseLayout, run `check`, confirm SEO check passes
