---
description: "Frontend technology stack, Astro, React, and tooling choices"
---
# Frontend Tech Stack

**Last Updated:** 2026-04-10

---

Project-level constraints are defined in [Project Tech Stack](../tech-stack.md).

---

## 1. Language and Package Manager

| Tool       | Role                                                         |
|------------|--------------------------------------------------------------|
| TypeScript | Strict mode, no `any`, all exports typed                     |
| pnpm       | Exclusive package manager. All commands run from `frontend/` |

---

## 2. Core Framework

| Tool     | Role                                                                               |
|----------|------------------------------------------------------------------------------------|
| Astro 6  | Static-first frontend framework — default for all pages and components             |
| React 19 | Interactive islands — used ONLY when complex client-side interactivity is required |

**Output mode**: Static by default (`output: 'static'`). All pages pre-rendered at build time. No adapter, no server
runtime. The `dist/` directory is deployable to any static host (CDN, Nginx, Caddy).

**SSR is opt-in** — only when edge rendering, on-demand OG images, or KV-based sessions are required:

| Mode                 | Adapter               | Deployment target                                                              |
|----------------------|-----------------------|--------------------------------------------------------------------------------|
| **Static** (default) | None                  | CDN static host (Cloudflare Pages, Vercel, Netlify) or self-hosted Nginx/Caddy |
| **SSR** (opt-in)     | `@astrojs/cloudflare` | Cloudflare Workers (serverless edge)                                           |
| **SSR** (opt-in)     | `@astrojs/node`       | Node container on VPS (self-hosted)                                            |

---

## 3. Styling

| Tool         | Role                                       |
|--------------|--------------------------------------------|
| Tailwind v4  | Utility-first CSS framework                |
| DaisyUI v5   | Component library layered over Tailwind    |
| LightningCSS | CSS transformation and minification engine |

See [Styling Rules](./styling.md) for design tokens and authoring rules.

---

## 4. Testing

| Tool                      | Role                                             |
|---------------------------|--------------------------------------------------|
| Vitest                    | Unit and integration test runner                 |
| @testing-library/react    | React component testing utilities                |
| MSW (Mock Service Worker) | API mocking for integration tests                |
| Playwright                | E2E and visual regression testing                |
| axe-core                  | Accessibility testing (via @axe-core/playwright) |

See [Testing Rules](./testing.md) for harness configuration and conventions.

---

## 5. Code Quality

| Tool           | Role                                                  |
|----------------|-------------------------------------------------------|
| ESLint         | Code linting (extends `@packages/config-eslint`)      |
| Stylelint      | CSS linting and token enforcement                     |
| Prettier       | Code formatting (extends `@packages/config-prettier`) |
| @astrojs/check | Astro-specific validation                             |

See [Code Quality Rules](./code-quality.md) for configuration details.

---

## 6. Performance

| Tool               | Role                              |
|--------------------|-----------------------------------|
| Lighthouse CI      | Performance auditing in CI        |
| PageSpeed Insights | Production performance monitoring |
| Build budgets      | CSS and JS size enforcement       |

See [Performance Rules](./performance.md) for budget thresholds.

---

## 7. API Client

| Tool                          | Role                                                                                        |
|-------------------------------|---------------------------------------------------------------------------------------------|
| `@packages/openapi-toolkit`   | Generates per-service typed fetch clients driven by `packages/openapi/config.yaml` `calls` |

Generated clients land in `src/generated/clients/{component-name}/` (`index.ts` + `client.ts`).
No local Orval config or scripts — all driven by `pnpm openapi:codegen` at the repo root.
Transport (auth cookies, request ID, telemetry) is provided by `createClient` from `@packages/openapi-toolkit/client`.

Import directly from the generated path:

```typescript
import { getHealth } from '@/generated/clients/backend-api';
```

Frontend API calls MUST use prefixed same-origin paths from the merged spec:

- Go backend routes: `/api/*`
- Workers backend routes: `/edge/*`
