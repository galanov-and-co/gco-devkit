import { describe, expect, it } from 'vitest';

import {
  parseSitemap,
  parseSitemapIndex,
  validateSitemapAlternates,
  type SitemapEntry,
} from './sitemap-validation.ts';

const en = 'https://example.com/en/about/';
const fr = 'https://example.com/fr/about/';
const expected = {
  indexed: ['en', 'fr'],
  defaultLocale: 'en',
  languageOf: (url: string) => new URL(url).pathname.split('/')[1],
};

const entry = (loc: string, links: [string, string][]): SitemapEntry => ({
  loc,
  links: new Map(links),
});
const pair = (): SitemapEntry[] => [
  entry(en, [
    ['en', en],
    ['fr', fr],
    ['x-default', en],
  ]),
  entry(fr, [
    ['en', en],
    ['fr', fr],
    ['x-default', en],
  ]),
];

describe('parseSitemap', () => {
  it('reads each url, its alternates and its x-default', () => {
    const xml =
      '<urlset><url><loc>https://example.com/en/</loc>' +
      '<xhtml:link rel="alternate" hreflang="en" href="https://example.com/en/"/>' +
      '<xhtml:link rel="alternate" hreflang="x-default" href="https://example.com/en/"/></url></urlset>';
    expect(parseSitemap(xml)).toEqual([
      {
        loc: 'https://example.com/en/',
        links: new Map([
          ['en', 'https://example.com/en/'],
          ['x-default', 'https://example.com/en/'],
        ]),
      },
    ]);
  });

  it('reads the files of a sitemap index', () => {
    expect(
      parseSitemapIndex(
        '<sitemapindex><sitemap><loc>https://example.com/sitemap-0.xml</loc></sitemap></sitemapindex>',
      ),
    ).toEqual(['https://example.com/sitemap-0.xml']);
  });
});

describe('validateSitemapAlternates', () => {
  it('accepts reciprocal alternates with x-default', () => {
    expect(validateSitemapAlternates(pair(), expected)).toEqual([]);
  });

  it('reports an alternate that does not point back, from the side that names it', () => {
    const [english, french] = pair();
    french!.links.delete('en');
    expect(validateSitemapAlternates([english!, french!], expected)).toContain(
      `${en}: alternate fr ${fr} does not list the same alternates back`,
    );
  });

  it('reports an alternate that is not listed', () => {
    expect(validateSitemapAlternates([pair()[0]!], expected)).toContain(
      `${en}: alternate fr ${fr} is not listed`,
    );
  });

  it('reports a missing or wrong x-default', () => {
    const [english, french] = pair();
    english!.links.delete('x-default');
    french!.links.set('x-default', fr);
    const issues = validateSitemapAlternates([english!, french!], expected);
    expect(issues).toContain(`${en}: no x-default alternate`);
    expect(issues).toContain(`${fr}: x-default is ${fr}, not the en page ${en}`);
  });

  it('reports a listed page of a language that is not indexed, a pseudo-locale included', () => {
    const pseudo = 'https://example.com/en-XA/about/';
    expect(validateSitemapAlternates([entry(pseudo, [])], expected)).toEqual([
      `${pseudo}: listed, but its language en-XA is not indexed`,
    ]);
  });
});
