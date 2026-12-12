/**
 * The `./routing` entry point inside workerd, the runtime a static frontend's Worker entry runs in, with the test
 * Worker's real `ASSETS` binding (@cloudflare/vitest-plugin). workerd has no DOM, so the router running here at all is
 * the proof that it needs none.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { createLocaleRouter } from '../../src/routing/index.js';

describe('the locale router in workerd', () => {
  const router = createLocaleRouter({ locales: ['en', 'de'], componentRoot: '/' });

  it('runs where there is no document or window', () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
  });

  it('redirects the root to the stored choice', async () => {
    const response = await router.fetch(
      new Request('https://example.test/?utm_source=x', { headers: { Cookie: 'locale=de', 'Accept-Language': 'en' } }),
      env,
    );
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('https://example.test/de/?utm_source=x');
  });

  it('serves every other path from ASSETS', async () => {
    const response = await router.fetch(new Request('https://example.test/_i18n/de.json'), env);
    expect(response.status).toBe(200);
    expect(Object.keys((await response.json()) as object).length).toBeGreaterThan(0);
  });
});
