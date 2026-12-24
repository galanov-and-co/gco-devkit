import { describe, expect, it, vi } from 'vitest';

import { COMPONENT_ROOT } from './i18n/component-root.ts';
import { DEFAULT_LOCALE, LOCALES, USER_FACING_LOCALES } from './i18n/locales.ts';
import router from './locale-router.ts';

// The router itself is `@galanov-and-co/i18n/routing`'s, tested there. This file tests the wiring: this website's
// root, its user-facing languages and its assets fall-through.

/**
 * What a person can choose, as strings: `sync` writes a tuple, and on a website that serves English alone a search
 * of `['en']` for another language would have the type `never`.
 */
const USER_FACING: readonly string[] = USER_FACING_LOCALES;
/**
 * A language a person can choose other than the default, one without a region where there is one, so the tests hold
 * for any spec `sync` resolves. `undefined` on a website that serves English alone.
 */
const OTHER =
  USER_FACING.find((tag) => tag !== DEFAULT_LOCALE && !tag.includes('-')) ??
  USER_FACING.find((tag) => tag !== DEFAULT_LOCALE);
/** The pseudo-locales `sync` resolves for the product; the root never redirects to one. */
const PSEUDO = LOCALES.filter((tag) => !USER_FACING.includes(tag));
/** Languages a website that serves English alone does not serve: a left-to-right one and a right-to-left one. */
const NOT_SERVED = ['de', 'ar'] as const;

function fetchAt(pathname: string, headers: Record<string, string> = {}) {
  const assets = vi.fn().mockResolvedValue(new Response('asset'));
  const result = router.fetch(new Request(`https://example.test${pathname}`, { headers }), {
    ASSETS: { fetch: assets },
  });
  return { result, assets };
}

describe('the static-mode Worker entry', () => {
  // Each website registers the case its languages make: a second language to redirect to, or none.
  if (OTHER === undefined) {
    it('redirects this website root to English whatever the request prefers, when it serves English alone', async () => {
      expect(USER_FACING).toEqual([DEFAULT_LOCALE]);
      for (const tag of NOT_SERVED) {
        const { result, assets } = fetchAt(COMPONENT_ROOT, {
          'Accept-Language': `${DEFAULT_LOCALE};q=0.4, ${tag};q=0.9`,
          Cookie: `locale=${tag}`,
        });
        const response = await result;
        expect(response.status, tag).toBe(302);
        expect(response.headers.get('Location'), tag).toBe(
          `https://example.test${COMPONENT_ROOT}${DEFAULT_LOCALE}/`,
        );
        expect(assets, tag).not.toHaveBeenCalled();
      }
    });
  } else {
    it('redirects this website root to the language the request prefers', async () => {
      const { result, assets } = fetchAt(COMPONENT_ROOT, {
        'Accept-Language': `${DEFAULT_LOCALE};q=0.4, ${OTHER};q=0.9`,
      });
      const response = await result;
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe(
        `https://example.test${COMPONENT_ROOT}${OTHER}/`,
      );
      expect(assets).not.toHaveBeenCalled();
    });
  }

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
