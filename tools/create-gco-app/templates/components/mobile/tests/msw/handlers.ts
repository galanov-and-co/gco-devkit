import { http, HttpResponse } from 'msw';

/**
 * DEFAULT request handlers — the set `tests/setup/msw.setup.ts` restores on
 * every `afterEach(server.resetHandlers)`. A per-test `server.use(...)` layers
 * ON TOP of these and is dropped again after that test.
 *
 * The template ships one, and it is load-bearing rather than decorative:
 * without a default to shadow, a per-test handler's removal is unobservable and
 * an integration test claiming to prove the reset proves nothing (it would just
 * register its own route and watch it answer). `msw-setup.integration.test.ts`
 * overrides this handler in its first case and asserts THIS payload is back in
 * its last.
 *
 * Absolute URLs: the `@msw/react-native` server has no document origin to resolve an
 * origin-relative path against.
 */
export const DEFAULT_HEALTH = { status: 'ok', source: 'default' };

export const handlers = [
  http.get('http://localhost/api/integration-health', () => HttpResponse.json(DEFAULT_HEALTH)),
];
