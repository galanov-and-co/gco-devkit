---
description: "Frontend testing architecture across five test levels"
---
# Testing Overview

**Last Updated:** 2026-02-13
**Rule:** [Testing Rules](../../rules/frontend/testing.md)

---

## Vitest Harness Configuration

The project uses isolated Vitest configs per scope with deterministic setup behavior:

| Process                                                    | Source Code Entrypoint                    | Command                   |
|------------------------------------------------------------|-------------------------------------------|---------------------------|
| Unit config (jsdom, coverage, thresholds)                  | `frontend/vitest.unit.config.ts`          | `pnpm test:unit`          |
| Unit setup (jest-dom, browser API mocks, faker seed `123`) | `frontend/vitest.unit.setup.ts`           | `pnpm test:unit`          |
| Integration config (jsdom, coverage output)                | `frontend/vitest.integration.config.ts`   | `pnpm test:integration`   |
| Integration setup (MSW server lifecycle, faker seed `456`) | `frontend/vitest.integration.setup.ts`    | `pnpm test:integration`   |
| ESLint plugin config (node environment)                    | `packages/eslint-local/vitest.config.ts`  | `pnpm test` from `packages/eslint-local/` |

The unit config sets jsdom as the test environment with 90% coverage thresholds enforced for branches, functions, lines,
and statements. The integration config uses a separate coverage output directory to avoid collisions.

Setup files initialize the test environment before any tests run. The unit setup registers jest-dom matchers and mocks
browser APIs (e.g., `IntersectionObserver`, `matchMedia`). The integration setup starts the MSW server, resets handlers
between tests, and closes the server after the suite completes.

Faker seeds (`123` for unit, `456` for integration) ensure deterministic fake data generation across test runs.

---

## Playwright Harness Configuration (E2E and VRT)

Separate Playwright configs serve journey behavior testing and visual baseline testing:

| Process                                                        | Source Code Entrypoint                                                                                        | Command                                           |
|----------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------|---------------------------------------------------|
| VRT config (visual stability settings, reporters, artifacts)   | `frontend/playwright.vrt.config.ts`                                    | `pnpm vrt:check`                    |
| Preview server for VRT                                         | `frontend/playwright.vrt.config.ts`, `frontend/package.json` (`preview`) | `pnpm preview`, `pnpm vrt:check`    |
| Full-stack E2E config                                          | `e2e/playwright.config.ts`                                             | `pnpm test:e2e` from `e2e/`         |
| E2E page objects                                               | `e2e/page-objects/`                                                    | `pnpm test:e2e` from `e2e/`         |
| E2E helpers                                                    | `e2e/helpers/e2e-helpers.ts`                                           | `pnpm test:e2e` from `e2e/`         |

The VRT config is tuned for screenshot comparison stability. VRT suites run against a preview server (`pnpm preview`)
that serves the production build.

E2E tests live in the `e2e/` workspace at the repo root and run against the full Docker Compose stack.
Page objects (`e2e/page-objects/`) encapsulate page interactions and selectors, providing a stable
abstraction layer between tests and the UI.

---

## Accessibility Testing Infrastructure

The accessibility suite uses a project wrapper script rather than ad hoc CLI calls:

| Process                                                                          | Source Code Entrypoint                         | Command         |
|----------------------------------------------------------------------------------|------------------------------------------------|-----------------|
| A11y suite configuration (URLs, tags, exclusions, reporting)                     | `frontend/.axe.json`                           | `pnpm run a11y` |
| A11y execution orchestration (config load, server management, report generation) | `frontend/scripts/a11y/check-accessibility.ts` | `pnpm run a11y` |
| A11y CI execution                                                                | `.github/workflows/fe-ci.yml`                  | `pnpm run a11y` |

The `check-accessibility.ts` script loads configuration from `.axe.json`, starts a preview server if needed, runs
axe-core checks via Playwright against the configured URLs, and generates reports saved to `.a11y/`.

---

## Fixtures, Mocks, and Determinism Patterns

Test data follows a centralized fixture approach with per-test state reset:

| Process                             | Source Code Entrypoint                                                                       | Command                                   |
|-------------------------------------|----------------------------------------------------------------------------------------------|-------------------------------------------|
| Shared data factories               | `frontend/tests/__fixtures__/factories.ts`                                                   | `pnpm test:unit`, `pnpm test:integration` |
| Integration API handlers (MSW)      | `frontend/tests/integration/__fixtures__/handlers.ts`                                        | `pnpm test:integration`                   |
| Integration handler lifecycle reset | `frontend/vitest.integration.setup.ts`                                                       | `pnpm test:integration`                   |
| E2E page-object pattern             | `e2e/page-objects/BasePage.ts`, `e2e/page-objects/HomePage.ts`                               | `pnpm test:e2e` from `e2e/`              |

**Factories** are pure functions that accept optional overrides and return valid test objects. This keeps test data
creation centralized, avoids inline random object construction, and makes it easy to produce variations for edge case
testing.

**MSW handlers** define mock API responses at the network level. They live alongside integration test fixtures and are
reset between tests via the setup file to prevent cross-test contamination.

**Page objects** follow a base class pattern (`BasePage`) that provides shared navigation and assertion helpers.
Specific page objects (e.g., `HomePage`) extend the base with page-specific selectors and actions.

---

## Known Gotchas

- **Vitest 4**: `vi.restoreAllMocks()` no longer resets `vi.fn()` -- only restores `vi.spyOn()`. Use
  `vi.clearAllMocks()` in `beforeEach` for tests with module-scope `vi.fn()`.
- **ESM mocking**: CJS modules require `default: { ...actual, fn: mock }` in `vi.mock()` factory -- Vitest needs the
  default export.
- **Satori**: Cannot fetch external URLs at build time -- use `readFileSync` + base64 data URL for local images.
- **`@astrojs/cloudflare`**: SESSION KV warning ("Enabling sessions with Cloudflare KV...") is informational, not an
  error.
