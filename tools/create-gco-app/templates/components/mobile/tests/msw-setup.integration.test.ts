/**
 * Template-baseline integration test — proves the MSW (`msw/native`) server is
 * live and intercepting so a fresh scaffold's `test:integration` run is
 * non-empty and meaningful. Per-test handlers use absolute URLs (the native
 * server has no document origin to resolve relative paths against). Replace /
 * extend with real integration tests as the app grows.
 *
 * The reset case is the one that needs care. `afterEach(server.resetHandlers)`
 * is only observable where a per-test handler SHADOWED something: a case that
 * registers a fresh route of its own and asserts that route answers passes
 * whether or not the reset ever runs. So the first case OVERRIDES the default
 * handler in `tests/msw/handlers.ts` and the last case asserts the DEFAULT
 * payload is back. Delete the `afterEach(() => server.resetHandlers())` line in
 * `tests/setup/msw.setup.ts` and the last case must fail; that is the guarantee
 * this file claims.
 */
import { http, HttpResponse } from 'msw';

import { DEFAULT_HEALTH, handlers } from './msw/handlers';
import { server } from './msw/server';

const OVERRIDE_HEALTH = { status: 'ok', source: 'override' };

describe('MSW integration setup (msw/native)', () => {
  it('intercepts a mocked JSON GET request, overriding the default handler', async () => {
    // Guards the premise the reset case rests on: with no default handler to
    // shadow, "the override did not survive" would hold vacuously.
    expect(handlers).toHaveLength(1);
    server.use(
      http.get('http://localhost/api/integration-health', () => HttpResponse.json(OVERRIDE_HEALTH)),
    );
    const response = await fetch('http://localhost/api/integration-health');
    expect(response.ok).toBe(true);
    const body = (await response.json()) as typeof OVERRIDE_HEALTH;
    expect(body).toEqual(OVERRIDE_HEALTH);
  });

  it('intercepts a mocked error status', async () => {
    server.use(
      http.get(
        'http://localhost/api/integration-error',
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    const response = await fetch('http://localhost/api/integration-error');
    expect(response.status).toBe(500);
  });

  it('resets per-test handlers between tests (afterEach server.resetHandlers)', async () => {
    // No `server.use` here: the override registered above must not survive into
    // this case. The default handler answering again is what proves the reset
    // ran.
    const response = await fetch('http://localhost/api/integration-health');
    expect(response.ok).toBe(true);
    const body = (await response.json()) as typeof DEFAULT_HEALTH;
    expect(body).toEqual(DEFAULT_HEALTH);
  });
});
