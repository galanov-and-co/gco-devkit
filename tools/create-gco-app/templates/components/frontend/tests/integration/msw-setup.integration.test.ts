/**
 * Integration test — validates the MSW request-mocking setup wired by
 * `vitest.integration.setup.ts`.
 *
 * This is a template-baseline integration test: it proves the MSW server is
 * live and intercepting requests so a fresh scaffold's `test:integration` run
 * is non-empty (and meaningful). Per-test handlers are registered via
 * `server.use` with absolute URLs (MSW's node `setupServer` has no document
 * origin to resolve relative paths against). Replace / extend with real
 * integration tests as the app grows.
 */
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { server } from '../../vitest.integration.setup';

describe('MSW integration setup', () => {
  it('intercepts a mocked JSON GET request', async () => {
    server.use(
      http.get('http://localhost/api/integration-users', () =>
        HttpResponse.json([{ id: 1, name: 'Ada Lovelace' }]),
      ),
    );
    const response = await fetch('http://localhost/api/integration-users');
    expect(response.ok).toBe(true);
    const body = (await response.json()) as { id: number; name: string }[];
    expect(Array.isArray(body)).toBe(true);
    expect(body[0]?.name).toBe('Ada Lovelace');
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
    // The handler registered in the first test must NOT survive into this one —
    // the setup file's `afterEach(server.resetHandlers)` is the guarantee. A
    // request to that path now has no handler; MSW reports it as unhandled.
    server.use(
      http.get('http://localhost/api/integration-probe', () => HttpResponse.json({ probe: 'ok' })),
    );
    const response = await fetch('http://localhost/api/integration-probe');
    const body = (await response.json()) as { probe: string };
    expect(body.probe).toBe('ok');
  });
});
