---
description: "Frontend performance budgets, metrics, and optimization rules"
---
# Frontend Performance Rules

**Last Updated:** 2026-02-13
**Overview:** [Performance Overview](../../overview/frontend/performance.md) — three-layer validation strategy, tool setup

---

## 1. Build Budgets Validation

Build performance budgets must pass on every CI build.

**Run command:** `pnpm performance:build:budgets`

Validation script `scripts/performance/assert-build-performance-budgets.ts`, budget limits `performance-budgets.json`.

Results stored at `.performance/build-assertions-result-<timestamp>.json`.

---

## 2. Lighthouse CI

Configuration: `.lighthouserc.cjs` with mobile-first testing, Core Web Vitals assertions (LCP, TBT, CLS),
Performance/Accessibility/SEO/Best Practices scoring, integration with `frontend/performance-budgets.json`, static
testing against `dist/` artifacts.

Local: `pnpm run performance:lighthouse` before significant bundle/rendering changes.

CI: Runs automatically on merges to `main`. Artifacts in `.lighthouseci/`.

---

## 3. PageSpeed Insights

**Run command:** `pnpm performance:psi`

Configuration: `psi.config.json`. `GOOGLE_PSI_API_KEY` optional but recommended. Artifacts in `.psi-reports/`.

Trigger: Manual workflow dispatch or scheduled cron (configure in `fe-psi.yml`).

---

## 4. Bundle Analysis Visualization

Interactive treemap visualization automatically generated at `.performance/bundle-analysis.html` on every build.

---
