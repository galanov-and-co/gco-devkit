import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { APP_SCREENS, isIndexable } from '../../src/i18n/indexing.ts';
import { INDEXED_LOCALES, LOCALES } from '../../src/i18n/locales.ts';
import { builtPage, builtPages, SSR } from './built-pages.ts';

const pkg = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8'),
) as {
  config: { PROJECT_NAME: string };
};

/** The head tags a crawler or a link preview reads as text. */
function headTexts(document: Document): string[] {
  const metas = [
    ...document.head.querySelectorAll<HTMLMetaElement>(
      'meta[name="description"], meta[property^="og:"], meta[name^="twitter:"]',
    ),
  ];
  return [document.title, ...metas.map((meta) => meta.content)];
}

/** The language and route of a built page path such as `fr/index.html` or `fr/about/index.html`. */
function pageOf(page: string): { locale: string; route: string } {
  const [locale = '', ...rest] = page.split(path.sep);
  return {
    locale,
    route: rest
      .slice(0, -1)
      .map((segment) => `${segment}/`)
      .join(''),
  };
}

const inALanguage = builtPages().filter((page) => LOCALES.includes(pageOf(page).locale as never));
const isNotFound = (page: string): boolean => path.basename(page) === '404.html';
const pages = inALanguage.filter((page) => !isNotFound(page));

// A server writes no such files: it renders the page in the language of the address.
describe.skipIf(SSR)('the "not found" page', () => {
  const notFound = inALanguage.filter(isNotFound);

  it('is built in every language', () => {
    expect(notFound.map((page) => builtPage(page).documentElement.lang)).toEqual(
      notFound.map((page) => pageOf(page).locale),
    );
    expect(new Set(notFound)).toEqual(new Set(LOCALES.map((tag) => path.join(tag, '404.html'))));
  });

  it('is kept from search engines, and its picker leads to the home pages', () => {
    for (const page of notFound) {
      const { head, body } = builtPage(page);
      expect(head.querySelector<HTMLMetaElement>('meta[name="robots"]')?.content).toContain(
        'noindex',
      );
      expect(head.querySelector('link[rel="canonical"]')).toBeNull();
      const links = [...body.querySelectorAll('[data-lang-list] > * a[hreflang]')];
      expect(
        links.filter(
          (link) => !link.getAttribute('href')!.endsWith(`/${link.getAttribute('hreflang')}/`),
        ),
      ).toEqual([]);
    }
  });
});

describe('the head of every built page', () => {
  it('builds a page per shipped language', () => {
    expect(new Set(pages.map((page) => pageOf(page).locale))).toEqual(new Set(LOCALES));
  });

  it('carries no isolation mark in the title, the description or a social tag', () => {
    const marked = pages.flatMap((page) =>
      headTexts(builtPage(page))
        .filter((text) => /[⁨⁩]/.test(text))
        .map((text) => `${page}: ${JSON.stringify(text)}`),
    );
    expect(marked).toEqual([]);
  });

  it("reads the home page's interpolated preview-image alt, so the isolate check has an argument to find", () => {
    const document = builtPage(path.join('en', 'index.html'));
    const alt = document.head.querySelector<HTMLMetaElement>(
      'meta[property="og:image:alt"]',
    )?.content;
    // `seo.ogImageAlt` around the page title, which is the site's name on the home page.
    expect(alt).toContain(pkg.config.PROJECT_NAME);
    expect(alt).not.toBe(pkg.config.PROJECT_NAME);
    expect(headTexts(document)).toContain(alt);
    expect(headTexts(document).length).toBeGreaterThanOrEqual(5);
  });

  it('marks noindex exactly the pages of a language outside the indexed set, and app screens', () => {
    const wrong = pages.filter((page) => {
      const { locale, route } = pageOf(page);
      const robots =
        builtPage(page).head.querySelector<HTMLMetaElement>('meta[name="robots"]')?.content ?? '';
      return (
        robots.includes('noindex') === isIndexable(locale, route, INDEXED_LOCALES, APP_SCREENS)
      );
    });
    expect(wrong).toEqual([]);
    // The pseudo-locales are outside the indexed set, so the check has pages of both kinds.
    expect(pages.some((page) => !INDEXED_LOCALES.includes(pageOf(page).locale as never))).toBe(
      true,
    );
  });

  it('names no other language in the head: hreflang lives in the sitemap only', () => {
    const withAlternates = pages.filter(
      (page) => builtPage(page).head.querySelector('link[rel="alternate"][hreflang]') !== null,
    );
    expect(withAlternates).toEqual([]);
  });
});
