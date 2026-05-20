---
description: "Frontend SEO rules for meta tags, structured data, and crawlability"
---
# Frontend SEO Rules

**Last Updated:** 2026-03-11
**Overview:** [SEO Overview](../../overview/frontend/seo.md) — SEO system architecture, OG image pipeline, validation flow

---

Commands in this document assume execution from `frontend/`.

## 1. Meta Tags and Canonical URLs

| Requirement                                                             | Source Code File / Entrypoint                                                                              | Run Command                    |
|-------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------|--------------------------------|
| Title length target: 30-60 characters with project/site name formatting | `src/layouts/BaseLayout.astro`, `src/utils/seo.ts` (`formatTitle`, `validateSEOData`)                      | `pnpm build && pnpm seo:check` |
| Description length target: 120-160 characters                           | `src/layouts/BaseLayout.astro`, `src/utils/seo.ts` (`validateSEOData`)                                     | `pnpm build && pnpm seo:check` |
| Canonical URL on all indexable pages, using absolute URL format         | `src/layouts/BaseLayout.astro` (`canonical={canonicalURL.href}`), `src/utils/seo.ts` (`generateCanonical`) | `pnpm build && pnpm seo:check` |
| `viewport` and `charset` metadata present                               | `src/layouts/BaseLayout.astro` (`extend.meta`)                                                             | `pnpm build && pnpm seo:check` |
| Robots meta controlled via `noindex` prop (`index,follow` by default)   | `src/layouts/BaseLayout.astro` (`noindex`, `extend.meta`)                                                  | `pnpm build && pnpm seo:check` |

---

## 2. Open Graph and Social Sharing

| Requirement                                                                | Source Code File / Entrypoint                                                          | Run Command                    |
|----------------------------------------------------------------------------|----------------------------------------------------------------------------------------|--------------------------------|
| Include OG title, description, image, URL, and type                        | `src/layouts/BaseLayout.astro` (`<SEO openGraph={...} />`)                             | `pnpm build && pnpm seo:check` |
| Keep OG image dimensions at 1200x630 for social compatibility              | `src/layouts/BaseLayout.astro` (`openGraph.image`)                                     | `pnpm build && pnpm seo:check` |
| Generate OG images at build time for site pages (static mode default)      | `src/pages/og/[...route].png.ts`, `src/utils/og-image-options.ts`                      | `pnpm build`                   |
| Support default OG path generation and validation helpers                  | `src/utils/seo.ts` (`getOGImagePath`, `validateOGImage`)                               | `pnpm build && pnpm seo:check` |
| Include Twitter card metadata (`summary_large_image`) and optional handles | `src/layouts/BaseLayout.astro` (`twitter`), env vars `TWITTER_SITE`, `TWITTER_CREATOR` | `pnpm build && pnpm seo:check` |

---

## 3. Structured Data (JSON-LD)

| Requirement                                                                                                           | Source Code File / Entrypoint                                                                           | Run Command                    |
|-----------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------|--------------------------------|
| Use JSON-LD (`application/ld+json`) for structured data output                                                        | `src/layouts/BaseLayout.astro`                                                                          | `pnpm build && pnpm seo:check` |
| Default schema type is `WebPage` for pages using `BaseLayout` defaults                                                | `src/layouts/BaseLayout.astro` (`structuredData="WebPage"`), `src/utils/seo.ts` (`createWebPageSchema`) | `pnpm build && pnpm seo:check` |
| Organization publisher data comes from project config and site URL                                                    | `src/layouts/BaseLayout.astro`, `src/utils/seo.ts` (`createOrganizationSchema`)                         | `pnpm build && pnpm seo:check` |
| Additional schema types (for example `Article` or `BreadcrumbList`) are implemented per page or via utility functions | Page files under `src/pages/**`, `src/utils/seo.ts` (`createBreadcrumbSchema`)                          | `pnpm build && pnpm seo:check` |

---

## 4. Crawlability Controls (Sitemap + Robots)

| Requirement                                                                                  | Source Code File / Entrypoint                                                 | Run Command                                        |
|----------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------|----------------------------------------------------|
| `site` URL is sourced from `frontend/package.json` (`config.PROD_SITE_URL`) via Astro config | `astro.config.ts`, `package.json`                                             | `pnpm build`                                       |
| Sitemap index is generated on every production build                                         | `astro.config.ts` (`sitemap()` integration)                                   | `pnpm build`                                       |
| `robots.txt` includes sitemap location and crawler policy                                    | `public/robots.txt`                                                           | `pnpm build`                                       |
| Scaffolding generator configures robots/sitemap values with the actual domain at generation  | `astro.config.ts`, `public/robots.txt`                                        | `pnpm exec gco-doctor`                             |

---

## 5. SEO Validation and Release Process

| Requirement                                                                      | Source Code File / Entrypoint                                           | Run Command                    |
|----------------------------------------------------------------------------------|-------------------------------------------------------------------------|--------------------------------|
| Build artifacts first; validator scans generated HTML in `dist/`                 | `scripts/seo/seo-validation.ts` (`runSEOValidation`)                    | `pnpm build && pnpm seo:check` |
| Fail on critical issues (missing title/description/canonical, placeholder title) | `scripts/seo/seo-validation.ts`                                         | `pnpm seo:check`               |
| Report warnings for metadata quality and social/schema gaps without hard fail    | `scripts/seo/seo-validation.ts`, `scripts/seo/seo-validation.config.ts` | `pnpm seo:check`               |
| Save machine-readable reports under `.seo/` for review                           | `scripts/seo/seo-validation.ts` (`saveResults`)                         | `pnpm seo:check`               |
| Run explicitly before release (`seo:check` is not part of `check:local`)         | `frontend/package.json` (`scripts`)                                     | `pnpm build && pnpm seo:check` |
