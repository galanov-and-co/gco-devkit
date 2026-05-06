---
description: "Workers observability model: native logs/traces plus project logging conventions"
---
# Workers Observability Overview

**Last Updated:** 2026-04-06
**Rule:** [Workers Tech Stack](../../rules/workers/tech-stack.md)

---

## Native Workers Observability

Cloudflare Workers provides built-in logs and traces for each invocation:

- Invocation log streams in Workers Logs
- Structured JSON field indexing for queryable log fields
- Query Builder for filtering by event fields (for example `event`, `rayId`, `path`)
- Trace data for request execution visibility
- Default retention window: 7 days in Workers Logs

This gives immediate operational visibility without running a separate logging stack.

## Project Logging Layer

The project adds a thin shared package, `@packages/workers-logging`, on top of native Workers Logs.

This layer standardizes:

- Structured payload shape: `{ event, level, ...fields }`
- Consistent event naming conventions per service

Native Workers capabilities remain the primary observability backend; the package only enforces consistent event and
error semantics.

In the API service, the composition root uses a hybrid error model:

- Expected request failures use `HTTPException` (or explicit `Response`) and are returned as HTTP responses.
- Unexpected failures are rethrown from `app.onError()` to remain uncaught and preserve Cloudflare-native exception
  visibility and source-map mapping.

## Querying Logs

Common query dimensions in Workers Logs:

- `event` (for example `request_started`)
- `level` (`debug`, `info`, `warn`, `error`)
- `path` and `method` for endpoint-scoped troubleshooting
- `rayId` for request correlation when available on application logs

Recommended operator flow:

1. Capture `cf-ray` from client error responses.
2. Query logs by `rayId`.
3. Inspect uncaught exception traces in native Workers logs for source-mapped stack frames.

## Future OTLP Export

When centralized observability is needed, add OTLP export from Cloudflare Logpush/telemetry pipelines to an external
backend. Current logging conventions are intentionally backend-agnostic, so event names and envelope shapes remain
stable after export is introduced.
