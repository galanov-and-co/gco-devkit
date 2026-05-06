---
description: "Workers logging model: native Cloudflare invocation logs plus project structured application events"
---

# Workers Logging Overview

**Last Updated:** 2026-04-06
**Rule:** [Workers Tech Stack](../../rules/workers/tech-stack.md)

---

## Logging Layers

Workers logging has two layers:

- Cloudflare-native invocation logs for request/response metadata, traces, and uncaught exceptions.
- Project application logs emitted through `@packages/workers-logging` for domain-level structured events.

## Application Log Shape

`@packages/workers-logging` writes structured JSON with one envelope:

- `{ event, level, ...fields }`

This keeps log events queryable in Workers Logs and consistent across services.

## Error Logging Flow

In the API worker composition root:

- Expected request failures are handled as `HTTPException` (or explicit `Response`) and returned as normal HTTP
  responses.
- Unexpected failures are rethrown from `app.onError()`, so Cloudflare handles them as uncaught exceptions with native
  stack visibility.

`upload_source_maps = true` in Wrangler keeps uncaught exception stacks mappable to source TypeScript in Cloudflare
tooling.
