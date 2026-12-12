# @galanov-and-co/workers-logging

Shared structured logging helper for Cloudflare Workers.

## API

### `log.{debug,info,warn,error}(event, fields?)`

- `event`: event name string
- `fields`: optional flat JSON object with structured fields

Each method writes to the matching `console.*` method and emits a structured payload:

```json
{ "event": "request_started", "level": "info", "path": "/api/health" }
```

## Practical Usage

- Keep event names stable and descriptive (`request_started`, `payment_failed`).
- Put changing details in fields, not in event names (`{ order_id, reason }`).
- Prefer a consistent event naming style per service.

### Level Guide

- `debug`: local troubleshooting and high-volume details.
- `info`: normal lifecycle events and successful operations.
- `warn`: recoverable issues or degraded behavior.
- `error`: failed operations that need operator attention.

## Conventions

- Use stable, descriptive event names
- Keep fields flat for Workers Logs indexing
- Do not log PII or secrets
- Respect Cloudflare log event size limits (256 KB per event)

## Usage

```typescript
import { Hono } from 'hono';
import { log } from '@galanov-and-co/workers-logging';

const app = new Hono();

app.get('/health', (c) => {
  log.info('healthcheck_ok', { service: 'workers-api' });
  return c.text('ok');
});

export default app;
```
