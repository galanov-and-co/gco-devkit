import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { builtPage, builtPages } from './built-pages.ts';
import { APP_SCREENS, isIndexable } from '../../src/i18n/indexing.ts';
import { INDEXED_LOCALES, LOCALES } from '../../src/i18n/locales.ts';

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

/** The language and route of a built page path such as `fr/languages/index.html`. */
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

const pages = builtPages().filter((page) => LOCALES.includes(pageOf(page).locale as never));

describe('the head of every built page', () => {
  it('builds a page per shipped language', () => {
    expect(new Set(pages.map((page) => pageOf(page).locale))).toEqual(new Set(LOCALES));
  });

  it('carries no isolation mark in the title, the description or a social tag (decisions.md PD-47)', () => {
    const marked = pages.flatMap((page) =>
      headTexts(builtPage(page))
        .filter((text) => /[⁨⁩]/.test(text))
        .map((text) => `${page}: ${JSON.stringify(text)}`),
    );
    expect(marked).toEqual([]);
  });

  it('reads the interpolated title of the languages page, so the isolate check has an argument to find', () => {
    const document = builtPage(path.join('en', 'languages', 'index.html'));
    expect(document.title).toContain(pkg.config.PROJECT_NAME);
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
