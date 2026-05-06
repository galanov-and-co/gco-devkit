---
description: "Frontend testing rules, coverage thresholds, and test levels"
---
# Frontend Testing Rules

**Last Updated:** 2026-03-26
**Overview:** [Testing Overview](../../overview/frontend/testing.md) — Vitest/Playwright harness config, fixture patterns

---

## 1. Test Stack and Ownership

Use dedicated suites per validation scope. Do not merge concerns between suites.

| Suite             | Tooling                          | Location                      | Command                                                                               |
|-------------------|----------------------------------|-------------------------------|---------------------------------------------------------------------------------------|
| Unit           | Vitest + Testing Library         | `frontend/src/`               | `pnpm test:unit`, `pnpm test:unit:watch`               |
| Integration    | Vitest + MSW + Testing Library   | `frontend/tests/integration/` | `pnpm test:integration`, `pnpm test:integration:watch` |
| VRT            | Playwright screenshot assertions | `frontend/tests/vrt/`         | `pnpm vrt:check`, `pnpm vrt:update`                    |
| Accessibility  | axe-core + Playwright            | `frontend/tests/`             | `pnpm a11y`                                            |
| ESLint rules   | Vitest (node env)                | `packages/eslint-local/`      | `pnpm test` from `packages/eslint-local/`              |
| Full-Stack E2E | Playwright + full stack          | `e2e/` workspace              | `pnpm test:e2e` from `e2e/`                            |

- Keep cross-suite execution available through `frontend/package.json` `test:all`.
- Keep local pre-merge gate available through `frontend/package.json` `quality:local`.
- Full-Stack E2E tests live in the `e2e/` workspace (separate from `frontend/` — see Section 7).

---

## 2. Test Discovery, Naming, and Location

Keep filename-driven discovery strict and machine-enforced.

| Scope                       | Required Pattern                                                                   | Command                                     |
|-----------------------------|------------------------------------------------------------------------------------|---------------------------------------------|
| Unit                        | `**/*.unit.test.{ts,tsx,js,jsx}`                                                   | `pnpm test:unit`                            |
| Integration                 | `**/*.integration.test.{ts,tsx,js,jsx}`                                            | `pnpm test:integration`                     |
| VRT                         | `**/*.vrt.test.{ts,js}`                                                            | `pnpm vrt:check`                            |
| ESLint plugin tests         | `eslint-local/**/*.test.{ts,js}`                                                   | `pnpm test` from `packages/eslint-local/`   |
| Full-Stack E2E              | `**/*.e2e.test.{ts,js}`                                                            | `pnpm test:e2e` from `e2e/`                |
| Filename policy enforcement | `^.+\\.(unit \| integration \| e2e \|vrt)\\.test\\.(ts \| js)$` and forbid `.spec` | `pnpm lint:code`                            |

- Store integration tests in `frontend/tests/integration/`.
- Store VRT tests in `frontend/tests/vrt/`.
- Store E2E tests in `e2e/` workspace (not `frontend/`).
- Keep unit tests co-located with source in `frontend/src/`.

---

## 3. Vitest Harness Rules

Use isolated Vitest configs per scope and preserve deterministic setup behavior.

- Keep unit coverage thresholds at 90% for branches/functions/lines/statements in `frontend/vitest.unit.config.ts`.
- Keep MSW handler lifecycle (`listen`, `resetHandlers`, `close`) in `frontend/vitest.integration.setup.ts`.
- Keep fake data deterministic by preserving configured faker seeds per suite.

---

## 4. Playwright Harness Rules (VRT and E2E)

Use separate Playwright configs per scope.

- Frontend VRT: `frontend/playwright.vrt.config.ts`. Keep baseline updates explicit with `pnpm vrt:update`.
- Full-stack E2E: `e2e/playwright.config.ts`. Single config for all E2E tests.
- Keep browser artifacts in `.vrt/` (frontend) and `.e2e/` (e2e workspace) directories.

---

## 5. Accessibility Testing Rules

Run accessibility checks through the project wrapper, not ad hoc CLI calls.

- Keep accessibility reports in `.a11y/`.
- Keep script exit code behavior as CI-blocking on violations.

---

## 6. Fixtures, Mocks, and Determinism

Use centralized fixtures and reset state after each test.

- Keep factories pure and override-driven; avoid inline random object construction in tests.
- Keep API contract validation in handlers when mock payload shapes are asserted.

---

## 7. Full-Stack E2E Testing

All E2E tests live in the `e2e/` workspace and run against the full Docker Compose stack (browser → Traefik →
Astro frontend → backend API → database). There is no separate frontend-only E2E suite.

### 7.1 Test Placement Decision

| Scenario                                                                | Layer                                  | Location                      |
|-------------------------------------------------------------------------|----------------------------------------|-------------------------------|
| Business logic or API contract in isolation                             | Backend integration (Vitest / Go test) | co-located with the service   |
| Component behaviour with controlled API responses                       | Frontend integration (Vitest + MSW)    | `frontend/tests/integration/` |
| UI flows, routing, VRT, a11y — no real API data needed                  | Frontend VRT / a11y (Playwright)       | `frontend/tests/vrt/`         |
| User journeys, navigation, template validation, cross-service paths     | Full-stack E2E (Playwright)            | `e2e/`                        |

**No-redundancy rule:** Don't re-cover at a higher layer what is already validated at a lower one:

- A scenario covered by backend integration tests must not be re-covered in full-stack E2E.
- A UI flow covered by frontend integration tests must not be re-covered in E2E.

### 7.2 E2E Test Budget

Full-stack E2E tests require starting multiple services, port allocation, and real database state.
Keep the count deliberately low — but scale coverage with the project, not against it.

**Guideline:** Every major feature should have E2E test(s) covering its key user journeys.
The goal is a per-feature discipline — only the critical paths that cannot be validated at a lower layer.

Before adding an E2E test, confirm all three:

1. Cannot be validated by combining workers integration + frontend integration tests.
2. Requires the full stack — not achievable with MSW mocks alone.
3. Is a critical path — failure would be immediately user-visible.

Within a feature, keep tests focused: one test per key journey, not one test per edge case.

### 7.3 Technical Details

- **Location**: `e2e/` workspace at the repo root (not inside `frontend/`).
- **Tooling**: Playwright, extending `@packages/config-playwright`.
- **Command**: `pnpm test:e2e` from `e2e/`.
- **Execution**: `fullyParallel: true` with workers (`CI ? 4 : 2`). Desktop and mobile (mobileChromium) projects.
- **Isolation**: The stack launches once and is never restarted between tests. Isolation is achieved via separate
  users/sessions per test. Avoid asserting on global counts or shared mutable state.
- **Stack startup**: Docker Compose manages the stack lifecycle externally. Run `pnpm stack:up` before E2E tests.
  `e2e/playwright.global-setup.ts` does NOT spawn processes — it only reads port configuration from the environment.
- **Port discovery**: Playwright global setup loads `.env` from the repo root (if present) and reads
  `HOST_PORT` (default 3000) to set `BASE_URL`. All services are accessed through a single Traefik reverse proxy.
- **Tagging**: Use `@smoke` tag for critical paths.
- **Page objects**: `e2e/page-objects/` with barrel export. Use `domcontentloaded` (not `networkidle`) for full-stack.
- **Helpers**: `e2e/helpers/` for test data generation and utility functions.
- **Artifacts**: Test output goes to `e2e/.e2e/`.

**See**: [Dev Stack How-To](../../how-to/dev-stack.md) — Docker Compose usage and commands.
**See**: [Dev Stack Overview](../../overview/devops/dev-stack.md) — architecture, port configuration, and Playwright integration.

---

## 8. AI Visual Validation (Playwright CLI)

All UI-affecting changes must be visually validated via Playwright CLI before completion — planned or ad-hoc,
including single-component styling changes. When a user journey is introduced or modified, walk it end-to-end.

Workflow and command reference: `/validate-ui` skill.

---
