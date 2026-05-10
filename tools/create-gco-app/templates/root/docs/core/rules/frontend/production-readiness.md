---
description: "Frontend production readiness checklist and deployment rules"
---
# Frontend Production Rules

**Last Updated:** 2026-03-28

---

## 1. Project Branding Configuration

All branding elements are customized before production deployment:

| Element       | Location                             | Requirement                                                                                          |
|---------------|--------------------------------------|------------------------------------------------------------------------------------------------------|
| Package name  | `package.json`                       | Customized from template default                                                                      |
| Project title | `astro.config.ts`                    | Project-specific title configured                                                                    |
| README        | `README.md`                          | Template content replaced with project-specific content                                              |
| Logo files    | `public/logo.svg`, `public/logo.png` | Replaced with project logos (see [assets.md](assets.md))                                             |
| Favicons      | `public/` directory                  | Generated via [RealFaviconGenerator](https://realfavicongenerator.net/) (see [assets.md](assets.md)) |
| Color scheme  | `src/styles/global.css`              | `@theme` tokens customized for project                                                               |

See [assets.md](./assets.md) for logo and favicon specifications.

---

## 2. SEO Foundation Configuration

Core SEO elements are configured before production deployment:

| Element           | Configuration                                             |
|-------------------|-----------------------------------------------------------|
| Default meta tags | Title, description, and Open Graph image configured       |
| Sitemap           | `sitemap.xml` generated and accessible                    |
| Robots.txt        | Configured appropriately for environment (allow/disallow) |
| Structured data   | Organization and BreadcrumbList schemas implemented       |

See [seo.md](./seo.md) for comprehensive SEO rules.

---

## 3. Environment Variables & Secrets Readiness

Environment variables and secrets are production-ready before deployment:

**Required variables documented**: All required environment variables are listed in README or dedicated documentation

**Example file maintained**: `.env.example` includes all required variables with safe dummy values while `.env`
contains real values

---

## 4. Quality Gate Requirements

All quality gates pass before production deployment:

| Gate                | Command                                    | Pass Criteria                                  |
|---------------------|--------------------------------------------|------------------------------------------------|
| Scaffold readiness  | `create-gco-app check`                     | No placeholder config values, assets, or SEO markers remain |
| Tests               | `pnpm run test:all`                        | All unit, integration, E2E tests pass          |
| Linters             | `pnpm run lint:all`                        | All linters pass with no errors                |
| Type checking       | `pnpm run typecheck`                       | TypeScript compilation succeeds with no errors |
| Accessibility       | `pnpm run a11y`                            | Accessibility tests pass                       |
| Performance budgets | `pnpm run performance:build:budgets`       | All performance budgets within limits          |
| Lighthouse          | `pnpm run performance:lighthouse`          | Lighthouse thresholds met for all metrics      |
| Bundle analysis     | Review `.performance/bundle-analysis.html` | No unexpected bundle bloat or anomalies        |

See [testing.md](./testing.md) for test configuration, [code-quality.md](./code-quality.md) for linting
standards, [performance.md](./performance.md) for budget configuration.

---

## 5. Essential Documentation & Maintenance

Documentation is complete and synchronized with the current implementation before production deployment:

- **README setup instructions**: `README.md` is updated with complete setup instructions
- **Product feature coverage**: Current product features and critical user flows are documented
- **Rules updates**: Relevant files in `docs/core/rules/` and `docs/core/rules/frontend/` are updated in the same PR
  as behavior/process changes
- **Architecture decisions**: Significant architectural changes are documented
- **Code synchronization**: Documentation changes are reviewed in PRs, cross-linked, and outdated docs are archived or
  removed

See [documentation.md](../documentation.md) for documentation rules.
