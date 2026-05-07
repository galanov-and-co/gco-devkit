---
description: "Workers logging rules for application-level structured logs"
---

# Workers Logging

**Last Updated:** 2026-04-06
**Overview:** [Workers Logging Overview](../../overview/cloudflare/logging.md) — native vs application logging layers

---

## 1. Logging API

Use `@packages/workers-logging` for application-level logs in Workers services.
Do not use raw `console.*` directly for domain/business events.

## 2. Log Safety

Keep fields flat and structured.
Do not log PII, secrets, or credentials.
