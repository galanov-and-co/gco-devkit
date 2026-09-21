/**
 * Integration test — validates the MSW request-mocking setup wired by
 * `vitest.integration.setup.ts`.
 *
 * This is a template-baseline integration test: it proves the MSW server is
 * live and intercepting requests so a fresh scaffold's `test:integration` run
 * is non-empty (and meaningful). Replace / extend with real integration tests
 * as the app grows.
 *
 * Two request shapes appear below, both valid: an origin-relative path
 * (`/api/users`) resolves against the jsdom document origin the integration
 * suite runs under — which is how `tests/integration/__fixtures__/handlers.ts`
 * declares the DEFAULT handlers — while a route that exists only for one test
 * is registered with an absolute URL.
 *
 * The reset case is the one that needs care. `afterEach(server.resetHandlers)`
 * is only observable where a per-test handler SHADOWED something: a case that
 * registers a fresh route of its own and asserts that route answers passes
 * whether or not the reset ever runs. So the first case OVERRIDES a default
 * handler and the last case asserts the DEFAULT payload is back. Delete the
 * `server.resetHandlers()` line in `vitest.integration.setup.ts` and the last
 * case must fail; that is the guarantee this file claims.
 *
 * That guarantee is ORDER-DEPENDENT — the reset case only means anything after
 * the override case has run — so it carries its own premise guard
 * (`overrideRan`). Run the reset case alone (`-t`) or shuffled ahead of the
 * override and it now FAILS loudly instead of passing while proving nothing.
 */
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { server } from '../../vitest.integration.setup';

/**
 * The default `/api/users` payload from
 * `tests/integration/__fixtures__/handlers.ts`, duplicated here deliberately:
 * the reset case asserts the WHOLE value it expects back, so a drift in the
 * fixture fails this suite instead of being silently absorbed by it.
 */
const DEFAULT_USERS = [
  { id: 1, name: 'John Doe', email: 'john@example.com' },
  { id: 2, name: 'Jane Smith', email: 'jane@example.com' },
];

const OVERRIDE_USERS = [{ id: 99, name: 'Ada Lovelace', email: 'ada@example.com' }];

/** Set by the override case; the premise the reset case rests on. */
let overrideRan = false;

describe('MSW integration setup', () => {
  it('intercepts a mocked JSON GET request, overriding a default handler', async () => {
    server.use(http.get('/api/users', () => HttpResponse.json(OVERRIDE_USERS)));
    overrideRan = true;
    const response = await fetch('/api/users');
    expect(response.ok).toBe(true);
    const body = (await response.json()) as typeof DEFAULT_USERS;
    expect(body).toEqual(OVERRIDE_USERS);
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
    expect(
      overrideRan,
      'the override case did not run before this one, so a default response ' +
        'here would prove nothing about afterEach(server.resetHandlers)',
    ).toBe(true);
    // No `server.use` here: the first case's OVERRIDE of `/api/users` must not
    // survive into this one. The setup file's `afterEach(server.resetHandlers)`
    // is the guarantee, and the default handler answering again is what proves
    // it ran.
    const response = await fetch('/api/users');
    expect(response.ok).toBe(true);
    const body = (await response.json()) as typeof DEFAULT_USERS;
    expect(body).toEqual(DEFAULT_USERS);
  });
});
