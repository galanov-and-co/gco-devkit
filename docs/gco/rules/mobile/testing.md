---
description: "Mobile test stack, coverage thresholds, filename rules, and E2E scope"
---
# Mobile Testing Rules

**Last Updated:** 2026-07-07

---

## 1. Test Stack and Ownership

| Suite       | Tooling                                   | Command                 |
|-------------|-------------------------------------------|-------------------------|
| Unit        | Jest + React Native Testing Library       | `pnpm test:unit`        |
| Integration | Jest + `msw/native`                       | `pnpm test:integration` |
| E2E         | Maestro flows vs a dev build              | `pnpm test:e2e`         |

- Use Jest, not Vitest — React Native has no Vitest runtime support.
- Keep the local pre-merge gate available through `quality:local`.

---

## 2. Discovery and Naming

| Scope       | Required pattern                    |
|-------------|-------------------------------------|
| Unit        | `**/*.unit.test.{ts,tsx}`           |
| Integration | `**/*.integration.test.{ts,tsx}`    |

- `.spec` filenames are forbidden, as project-wide.
- Store Maestro flows under `.maestro/`.

---

## 3. Coverage

- Keep unit coverage at 90% for branches, functions, lines, and statements.
- Scope coverage collection to `src/modules/**` and `src/utils/**`; routes under `src/app/`, theme tokens, and
  generated code stay out of the gate.

---

## 4. E2E Scope

- Maestro E2E runs against a dev build; only the Android job runs in CI (iOS E2E and on-device verification are
  out of CI scope).
- Cover critical user journeys only; do not re-cover at E2E what unit or integration tests already validate.
