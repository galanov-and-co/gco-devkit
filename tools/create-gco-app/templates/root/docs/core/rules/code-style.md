---
description: "Code style conventions including function parameter limits"
project-guide-inline: true
---
# Code Style

**Last Updated:** 2026-02-19

---

## 1. Function Argument Limit

Limit functions and methods to 3 or fewer parameters. Use an options/config object (or options struct in Go) when
more are needed. See [Backend Code Quality](backend/code-quality.md#5-function-argument-limit) for Go-specific
exceptions.