import { describe, expect, it } from 'vitest';

import type { SiteLanguages } from '../page-language.ts';
import { findingLines } from './seo-findings.ts';

const languages: SiteLanguages = { root: '/', locales: ['af', 'de', 'en'] };
const wrongCanonical = (locale: string): string =>
  `Canonical URL https://x.test/${locale}/ is not this page's own URL`;

describe('findingLines', () => {
  it('prints a mistake every language repeats once, with their number and one address', () => {
    const pages = ['af', 'de', 'en'].map((locale) => ({
      address: `/${locale}/about/`,
      issues: [wrongCanonical(locale)],
      warnings: [],
    }));
    expect(findingLines(pages, languages)).toEqual([
      { kind: 'issue', text: wrongCanonical('af'), pages: '3 languages, for example /af/about/' },
    ]);
  });

  it('counts a length as one mistake, whatever each language measures', () => {
    const tooLong = (chars: number, max: number): string =>
      `Description too long (${chars} chars). Recommended: 120-${max} characters.`;
    const pages = [
      { address: '/en/', issues: [], warnings: [tooLong(170, 160)] },
      { address: '/de/', issues: [], warnings: [tooLong(181, 160)] },
    ];
    expect(findingLines(pages, languages)).toEqual([
      { kind: 'warning', text: tooLong(170, 160), pages: '2 languages, for example /en/' },
    ]);
  });

  it('keeps two mistakes, two pages, and an issue and a warning apart, issues first', () => {
    const pages = [
      { address: '/en/', issues: ['Missing <title> tag'], warnings: ['Missing viewport meta tag'] },
      {
        address: '/en/about/',
        issues: ['Missing <title> tag', 'Missing canonical URL'],
        warnings: [],
      },
    ];
    expect(findingLines(pages, languages)).toEqual([
      { kind: 'issue', text: 'Missing <title> tag', pages: '/en/' },
      { kind: 'issue', text: 'Missing <title> tag', pages: '/en/about/' },
      { kind: 'issue', text: 'Missing canonical URL', pages: '/en/about/' },
      { kind: 'warning', text: 'Missing viewport meta tag', pages: '/en/' },
    ]);
  });

  it("counts the languages of the sitemap's findings from the URLs they name", () => {
    const issues = ['af', 'de'].map(
      (l) => `https://x.test/${l}/: indexable, but missing from the sitemap`,
    );
    expect(
      findingLines([{ address: '/sitemap-index.xml', issues, warnings: [] }], languages),
    ).toEqual([
      { kind: 'issue', text: issues[0], pages: '2 languages, for example /sitemap-index.xml' },
    ]);
  });

  it('prints the text a title or description finding is about', () => {
    const page = { address: '/en/', title: 'main', description: 'x'.repeat(90), issues: [] };
    const warnings = [
      'Title too short (4 chars).',
      'Description may be placeholder text',
      'Missing charset meta tag',
    ];
    expect(findingLines([{ ...page, warnings }], languages).map((line) => line.about)).toEqual([
      'Title: "main"',
      `Description: "${'x'.repeat(80)}..."`,
      undefined,
    ]);
  });
});
