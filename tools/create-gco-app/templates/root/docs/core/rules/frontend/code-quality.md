---
description: "Frontend code quality rules, linting, and TypeScript strictness"
---
# Frontend Code Quality Rules

**Last Updated:** 2026-03-28

---

## 1. Quality Gates Overview

Run `pnpm run quality:local` for all local quality gates.

| Quality Gate     | Purpose                                   | When Enforced                 | Config File           |
|------------------|-------------------------------------------|-------------------------------|-----------------------|
| Code Linting     | Catch bugs, enforce patterns              | Editor, Pre-commit, CI        | `eslint.config.js`    |
| Style Linting    | CSS quality, modern syntax, design tokens | Editor, Pre-commit, CI        | `.stylelintrc.json`   |
| Code Formatting  | Eliminate style debates                   | Editor, Pre-commit (auto-fix) | `prettier.config.cjs` |
| Type Safety      | Catch type errors                         | Editor, Pre-commit, CI        | `tsconfig.json`       |
| Framework Checks | Astro-specific validation                 | Pre-commit, CI                | Astro CLI             |
| Git Hooks        | Orchestrate pre-commit checks             | Pre-commit                    | `/lefthook.yml`       |

**See each config file for exact rules, patterns, and behavior.**

---

## 2. Shared Base Configurations

Core linting, formatting, and TypeScript rules are centralized in shared internal packages
(see [Shared Packages](../packages/shared-packages.md)). Frontend configs extend these bases with
domain-specific rules.

| Shared Package                | Provides                          | Extended In           |
|-------------------------------|-----------------------------------|-----------------------|
| `@packages/config-eslint`     | Base ESLint rules (JS + TS)       | `eslint.config.js`    |
| `@packages/config-prettier`   | Base formatting rules             | `prettier.config.cjs` |
| `@packages/config-typescript` | Strict TypeScript compiler opts   | `tsconfig.json`       |
| `@packages/eslint-local`      | Custom ESLint rules (test filename pattern, module boundary, schema ownership) | `eslint.config.js`    |

---

## 3. Code Linting (ESLint)

**Purpose:** Catch bugs, enforce consistent patterns, prevent common errors.

**Configuration:** `eslint.config.js` (ESLint v9 flat config format)

**Custom Plugin Rules** (`@packages/eslint-local`):

| Rule                    | Purpose                                                                            |
|-------------------------|------------------------------------------------------------------------------------|
| `test-filename-pattern` | Enforces test filename pattern `[name].{unit\|integration\|e2e\|vrt}.test.{ts\|js}` |
| `module-boundary`       | Prevents deep cross-module imports; enforces barrel-only cross-module access        |
| `schema-ownership`      | Enforces D1 schema imports from the designated schema package only                  |

---

## 4. Style Linting (Stylelint)

**Purpose:** Enforce CSS quality, modern syntax, and design token usage.

**Configuration:** `.stylelintrc.json`

---

## 5. Code Formatting (Prettier)

**Purpose:** Ensure formatting consistency.

**Configuration:** `prettier.config.cjs`, `.editorconfig`, `.prettierignore`

---

## 6. Type Safety (TypeScript)

**Purpose:** Catch type errors at compile time.

**Configuration:** `tsconfig.json`

---

## 7. Git Hooks (Lefthook)

**Purpose:** Orchestrate pre-commit quality checks for fast feedback.

**Configuration:** `/lefthook.yml` at monorepo root

---

## 8. Configuration Files Reference

All quality rules live in configuration files. These are the single source of truth.

| Config File              | Defines                                      | View for Details        |
|--------------------------|----------------------------------------------|-------------------------|
| `eslint.config.js`       | Code linting rules, plugins, custom patterns | All ESLint behavior     |
| `.stylelintrc.json`      | Style linting rules, token enforcement       | All Stylelint behavior  |
| `prettier.config.cjs`    | Formatting rules, plugin config              | All Prettier behavior   |
| `tsconfig.json`          | TypeScript compiler options, strict settings | All TypeScript behavior |
| `/lefthook.yml`          | Git hooks, trigger patterns, commands        | All pre-commit hooks    |
| `package.json`           | Available scripts and commands               | All runnable commands   |
| `@packages/eslint-local` | Custom ESLint plugin source                  | Test filename, module boundary, schema ownership rules |

---

## 9. CI/CD Enforcement

CI runs all quality checks on the full codebase:

- Formatting validation (Prettier)
- Code linting (ESLint)
- Style linting (Stylelint)
- Type checking (TypeScript)
- Framework validation (Astro)

**Policy:** CI cannot be bypassed. All checks must pass before merge.
