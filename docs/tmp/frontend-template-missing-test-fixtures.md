# Frontend template: missing test fixture files

## Issue

The frontend component template references several files that do not exist in the template
directory. Any project generated from the frontend template will fail `tsc` immediately due
to broken imports.

## Missing files

| File | Imported by | Purpose |
|------|-------------|---------|
| `tests/setup/browser-mocks.ts` | `vitest.unit.setup.ts`, `vitest.integration.setup.ts` | jsdom polyfills (`window.matchMedia`, `ResizeObserver`, `IntersectionObserver`) |
| `tests/integration/__fixtures__/handlers.ts` | `vitest.integration.setup.ts` | MSW request handlers for integration tests; exports `handlers: RequestHandler[]` |
| `src/utils/seo.ts` | `scripts/seo/seo-validation.ts` | `validateSEOData({ title, description, canonical }) => { warnings: string[] }` |

## Root cause

Most likely missed when the scaffolding app was created from an older template. The source
template had these files but they were not ported into the `.eta` template tree.

## Fix

Create the three missing template files with their expected contracts:

- `browser-mocks.ts`: standard jsdom polyfill stubs using `vi.fn()`
- `handlers.ts`: empty `RequestHandler[]` export as a starting point
- `src/utils/seo.ts`: implement `validateSEOData` with basic title/description length and
  canonical URL checks (call site contract is already defined in `seo-validation.ts`)
