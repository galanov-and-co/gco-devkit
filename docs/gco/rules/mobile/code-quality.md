---
description: "Mobile linting, formatting, TypeScript, and modulith constraints"
---
# Mobile Code Quality

**Last Updated:** 2026-07-07

---

Project-wide code style is defined in [Code Style](../code-style.md). Configuration lives in the mobile
package's `eslint.config.mjs`, `tsconfig.json`, and `prettier.config.cjs` — the config is the source of truth.

---

## 1. Linting

- Keep the shared strict config as the sole registrant of the `import` and `@typescript-eslint` ESLint
  namespaces; do not re-register them from `eslint-config-expo`.
- The mobile package pins ESLint 9; do not raise it to 10 while `eslint-config-expo` calls sourceCode APIs
  removed in ESLint 10.
- `src/generated/**` is excluded from lint; never hand-edit it to satisfy the linter.

---

## 2. TypeScript

- `lint:tsc` (`tsc --noEmit`) type-checks the whole package, generated client included; keep it clean.

---

## 3. Architecture

- Application logic lives under `src/modules/**`; cross-module imports obey the same modulith boundary rule as
  every other platform, enforced by lint plus a Jest fitness test.
- Routes under `src/app/` hold navigation and composition only — no business logic.
