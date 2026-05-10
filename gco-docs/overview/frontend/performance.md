---
description: "Frontend performance architecture and optimization patterns"
---
# Performance Overview

**Last Updated:** 2026-02-13
**Rule:** [Performance Rules](../../rules/frontend/performance.md)

---

## Three-Layer Validation Strategy

Performance validation uses three complementary layers that together provide comprehensive coverage from development
through production:

| Layer            | Tool                | Purpose                                                     |
|------------------|---------------------|-------------------------------------------------------------|
| Build Analysis   | Performance Budgets | Validates static asset sizes for fast offline feedback      |
| Lab Testing      | Lighthouse CI       | Controlled environment testing with consistent measurements |
| Field Monitoring | PageSpeed Insights  | Real-world user experience data from Chrome UX Report       |

**Build Analysis** catches regressions early by checking asset sizes against configured budgets immediately after build.
This is the fastest feedback loop and runs on every CI build.

**Lab Testing** via Lighthouse CI provides controlled, repeatable audits that measure Core Web Vitals (LCP, TBT, CLS),
performance scores, accessibility, SEO, and best practices. Lab tests run in a simulated mobile environment for
consistent baselines.

**Field Monitoring** via PageSpeed Insights queries real Chrome UX Report data for production URLs, giving insight into
actual user experience. This is the only layer that reflects real-world network conditions, device diversity, and user
behavior patterns.

---

## Build Budgets Tool

Build-time validation script that checks static asset sizes against configured limits to prevent performance regressions
before deployment.

The validation script (`scripts/performance/assert-build-performance-budgets.ts`) reads budget definitions from
`performance-budgets.json`, scans the built `dist/` directory, and compares actual file sizes against the configured
limits. Results are stored as timestamped JSON files in `.performance/` for tracking over time.

---

## Lighthouse CI Setup

Lighthouse CI is configured via `.lighthouserc.cjs` for mobile-first testing:

- **Assertions**: Core Web Vitals thresholds (LCP, TBT, CLS) and category score minimums for Performance, Accessibility,
  SEO, and Best Practices
- **Integration**: Budget definitions from `frontend/performance-budgets.json` are imported into the Lighthouse config
  for unified threshold management
- **Test target**: Static testing against `dist/` build artifacts (not a live server)
- **Artifacts**: Reports and results stored in `.lighthouseci/`

Run locally with `pnpm run performance:lighthouse` before making significant bundle or rendering changes. In CI,
Lighthouse runs automatically on merges to `main`.

---

## PageSpeed Insights Setup

PageSpeed Insights analyzes real-world user experience data from Chrome UX Report:

- **Configuration** (`psi.config.json`): URL list with custom labels, mobile and desktop strategies, configurable
  thresholds per metric, rate limiting with concurrency control
- **API Key**: `GOOGLE_PSI_API_KEY` is optional but recommended (100 requests/hour without key, 25,000 requests/day with
  key)
- **Trigger**: Manual workflow dispatch or scheduled cron (configure in `fe-psi.yml`)
- **Artifacts**: Reports stored in `.psi-reports/`

---

## Bundle Analysis Visualization

An interactive treemap visualization is automatically generated at `.performance/bundle-analysis.html` on every build.
This provides a visual breakdown of the JavaScript bundle composition, making it easy to identify large dependencies and
optimization opportunities.
