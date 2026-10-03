import { describe, expect, it, vi } from 'vitest';

import { COMPONENT_ROOT } from './i18n/component-root.ts';
import { DEFAULT_LOCALE, LOCALES, USER_FACING_LOCALES } from './i18n/locales.ts';
import router from './locale-router.ts';

// The router itself is `@galanov-and-co/i18n/routing`'s, tested there. This file tests the wiring: this frontend's
// root, its user-facing languages and its assets fall-through.

/** A shipped language without a region, other than the default, so the tests hold for any spec `sync` resolves. */
const OTHER = USER_FACING_LOCALES.find((tag) => tag !== DEFAULT_LOCALE && !tag.includes('-'));
/** The pseudo-locales `sync` resolves for the product; the root never redirects to one. */
const PSEUDO = LOCALES.filter((tag) => !(USER_FACING_LOCALES as readonly string[]).includes(tag));

function fetchAt(pathname: string, headers: Record<string, string> = {}) {
  const assets = vi.fn().mockResolvedValue(new Response('asset'));
  const result = router.fetch(new Request(`https://example.test${pathname}`, { headers }), {
    ASSETS: { fetch: assets },
  });
  return { result, assets };
}

describe('the static-mode Worker entry', () => {
  it('redirects this frontend root to the language the request prefers', async () => {
    expect(OTHER).toBeDefined();
    const { result, assets } = fetchAt(COMPONENT_ROOT, {
      'Accept-Language': `${DEFAULT_LOCALE};q=0.4, ${OTHER};q=0.9`,
    });
    const response = await result;
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`https://example.test${COMPONENT_ROOT}${OTHER}/`);
    expect(assets).not.toHaveBeenCalled();
  });

  it('never redirects to a pseudo-locale, stored or requested', async () => {
    expect(PSEUDO.length).toBeGreaterThan(0);
    for (const pseudo of PSEUDO) {
      const response = await fetchAt(COMPONENT_ROOT, {
        'Accept-Language': pseudo,
        Cookie: `locale=${pseudo}`,
      }).result;
      expect(response.headers.get('Location')).toBe(
        `https://example.test${COMPONENT_ROOT}${DEFAULT_LOCALE}/`,
      );
    }
  });

  it('serves a localized deep link from the assets', async () => {
    const { result, assets } = fetchAt(`${COMPONENT_ROOT}${DEFAULT_LOCALE}/`);
    expect(await (await result).text()).toBe('asset');
    expect(assets).toHaveBeenCalledOnce();
  });
});
