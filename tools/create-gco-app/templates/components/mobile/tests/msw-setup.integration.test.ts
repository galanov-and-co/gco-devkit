/**
 * Template-baseline integration test — proves the MSW (`msw/native`) server is
 * live and intercepting so a fresh scaffold's `test:integration` run is
 * non-empty and meaningful. Per-test handlers use absolute URLs (the native
 * server has no document origin to resolve relative paths against). Replace /
 * extend with real integration tests as the app grows.
 */
import { http, HttpResponse } from 'msw';

import { server } from './msw/server';

describe('MSW integration setup (msw/native)', () => {
  it('intercepts a mocked JSON GET request', async () => {
    server.use(
      http.get('http://localhost/api/integration-health', () =>
        HttpResponse.json({ status: 'ok' }),
      ),
    );
    const response = await fetch('http://localhost/api/integration-health');
    expect(response.ok).toBe(true);
    const body = (await response.json()) as { status: string };
    expect(body.status).toBe('ok');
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
});
