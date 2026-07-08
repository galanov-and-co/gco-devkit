---
description: "Code style conventions including function parameter limits"
project-guide-inline: true
---
# Code Style

**Last Updated:** 2026-07-08

---

## 1. Function Argument Limit

Limit functions and methods to 3 or fewer parameters. Use an options/config object (or options struct in Go) when
more are needed. See [Go Code Quality](go/code-quality.md#5-function-argument-limit) for Go-specific
exceptions.

---

## 2. Lint Scripts

- CI lint is check-only: `lint:code` (`eslint . --max-warnings 0`, or `golangci-lint run` for Go) is
  non-mutating and fails on any error or warning.
- Use `lint:fix` (`eslint . --fix` / `make lint-fix`) for local and AI auto-fixing; never rely on CI to fix.
- Pre-commit hooks auto-fix staged files and re-stage them.