/**
 * `astro:middleware`, for vitest.
 *
 * It is a VIRTUAL module: outside an Astro build Vite cannot resolve the
 * specifier at all, so import analysis fails before any mock could run —
 * `vi.mock` is the wrong instrument and an alias is the right one
 * (`tests/helpers/vitest-helpers.ts`).
 *
 * `defineMiddleware` is an identity wrapper in Astro too, so this stub replaces
 * nothing that is under test: a test importing `src/middleware.ts` still runs
 * the real handler, with the real locale list it hands the negotiator.
 */

export const defineMiddleware = <T>(handler: T): T => handler;
