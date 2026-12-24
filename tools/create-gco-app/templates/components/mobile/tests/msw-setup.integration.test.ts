/**
 * Template-baseline integration test — proves the MSW (`@msw/react-native`) server is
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
 *
 * That guarantee is ORDER-DEPENDENT — the reset case only means anything after
 * the override case has run — so it carries its own premise guard
 * (`overrideRan`). Run the reset case alone (`-t`) or shuffled ahead of the
 * override and it FAILS loudly rather than passing while proving nothing.
 */
import { http, HttpResponse } from 'msw';

import { DEFAULT_HEALTH } from './msw/handlers';
import { server } from './msw/server';

const OVERRIDE_HEALTH = { status: 'ok', source: 'override' };

/** Set by the override case; the premise the reset case rests on. */
let overrideRan = false;

describe('MSW integration setup (@msw/react-native)', () => {
  it('intercepts a mocked JSON GET request, overriding the default handler', async () => {
    server.use(
      http.get('http://localhost/api/integration-health', () => HttpResponse.json(OVERRIDE_HEALTH)),
    );
    overrideRan = true;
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
    // Without the override case, "the default answered" says only that a
    // default exists — nothing about the reset. Assert the premise rather than
    // assume the runner's order: alone or shuffled first, this case must FAIL,
    // not pass vacuously.
    // Jest's `expect` takes no message argument (Vitest's does, which is why
    // the website copy of this file reads slightly differently), so the
    // premise is asserted with a throw that can carry the explanation.
    if (!overrideRan) {
      throw new Error(
        'the override case did not run before this one, so a default response ' +
          'here would prove nothing about afterEach(server.resetHandlers)',
      );
    }
    // No `server.use` here: the override registered above must not survive into
    // this case. The default handler answering again is what proves the reset
    // ran.
    const response = await fetch('http://localhost/api/integration-health');
    expect(response.ok).toBe(true);
    const body = (await response.json()) as typeof DEFAULT_HEALTH;
    expect(body).toEqual(DEFAULT_HEALTH);
  });
});
