import { checkPickerMarkup } from '@galanov-and-co/i18n/build';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { LOCALES, RTL_LOCALES, USER_FACING_LOCALES } from '../../src/i18n/locales.ts';
import { SSR, builtPage, builtPages } from './built-pages.ts';

/**
 * The home pages the header's language picker is checked on: the default language, a right-to-left one and a
 * pseudo-locale, whose page names no current row. The right-to-left one is the first a person can choose, or the
 * right-to-left pseudo-locale on a website that offers none, such as one that serves English alone.
 */
const CHECKED = [
  'en',
  RTL_LOCALES.find((tag) => (USER_FACING_LOCALES as readonly string[]).includes(tag)) ?? 'ar-XB',
  'en-XA',
] as const;

const home = (tag: string): string => path.join(tag, 'index.html');

/** The serving base of a built page, `/` or `/<component>/`, read off its canonical URL. */
function servingBase(document: Document, tag: string): string {
  const canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href;
  if (canonical === undefined) throw new Error(`${tag}: the built home page has no canonical link`);
  const { pathname } = new URL(canonical);
  if (!pathname.endsWith(`/${tag}/`))
    throw new Error(`${tag}: the canonical path ${pathname} is not the home page's`);
  return pathname.slice(0, -`${tag}/`.length);
}

describe('the language picker in the header of the built pages', () => {
  it('ships each language it is checked on', () => {
    expect(LOCALES).toEqual(expect.arrayContaining([...CHECKED]));
  });

  it.each(CHECKED)('renders the complete picker markup on the %s home page', (tag) => {
    expect(checkPickerMarkup(builtPage(home(tag)), { shipped: LOCALES, current: tag })).toEqual([]);
  });

  it.each(CHECKED)("links every row of the %s home page to that row's language's home", (tag) => {
    const document = builtPage(home(tag));
    const base = servingBase(document, tag);
    const links = [
      ...document.querySelectorAll<HTMLAnchorElement>('[data-lang-list] > * a[hreflang]'),
    ];
    expect(links.length).toBeGreaterThan(0);
    const wrong = links
      .map((link) => ({ hreflang: link.hreflang, href: link.getAttribute('href') }))
      .filter(({ hreflang, href }) => href !== `${base}${hreflang}/`);
    expect(wrong).toEqual([]);
  });

  // Static mode only: an SSR page carries the line only for a request that is offered one, and the served pages are
  // fetched with no `Accept-Language`.
  it.skipIf(SSR)(
    'keeps a space between the suggestion line and its link on the en home page',
    () => {
      // The module fills both; the build's whitespace compression would otherwise run the two together.
      const line = builtPage(home('en')).querySelector('[data-lang-offer-line]');
      expect(line?.nextSibling?.textContent).toBe(' ');
    },
  );

  it('builds no languages page', () => {
    expect(builtPages().filter((page) => page.split(path.sep).includes('languages'))).toEqual([]);
  });
});
