import { describe, expect, it } from 'vitest';

import type { SiteLanguages } from '../page-language.ts';
import { overBudgetLines, violationMessage, type OverBudget } from './over-budget.ts';

const KB = 1024;
const languages: SiteLanguages = { root: '/', locales: ['af', 'de', 'en'] };
const scripts = (transferSize: number): OverBudget => ({
  category: 'javascript',
  transferSize,
  maxSize: 30 * KB,
  files: [
    { file: '_astro/app.js', transferSize: 1.2 * KB, estimated: false },
    { file: '_astro/visits.js', transferSize: 47 * KB, estimated: false },
    { file: 'https://cdn.test/a.js', transferSize: 2 * KB, estimated: true },
  ],
});

describe('violationMessage', () => {
  it('names the category, its size and its budget', () => {
    expect(violationMessage(scripts(48.2 * KB))).toBe('javascript transfer size: 48.2 KB > 30 KB');
  });
});

describe('overBudgetLines', () => {
  it("lists the category's files, largest first", () => {
    expect(
      overBudgetLines([{ pagePath: '/en', overBudget: [scripts(50.2 * KB)] }], languages),
    ).toEqual([
      'javascript transfer size: 50.2 KB > 30 KB',
      '  /en',
      '    47 KB  _astro/visits.js',
      '    2 KB (estimate)  https://cdn.test/a.js',
      '    1.2 KB  _astro/app.js',
    ]);
  });

  it('prints a violation every language repeats once, with the largest one as the example', () => {
    const pages = [
      { pagePath: '/af', overBudget: [scripts(48 * KB)] },
      { pagePath: '/de', overBudget: [scripts(49.5 * KB)] },
      { pagePath: '/en', overBudget: [scripts(48 * KB)] },
    ];
    expect(overBudgetLines(pages, languages).slice(0, 2)).toEqual([
      'javascript transfer size: 49.5 KB > 30 KB',
      '  3 languages, for example /de',
    ]);
    expect(overBudgetLines(pages, languages)).toHaveLength(5);
  });

  it('keeps two pages, two categories and two budgets apart', () => {
    const html: OverBudget = {
      category: 'html',
      transferSize: 40 * KB,
      maxSize: 20 * KB,
      files: [],
    };
    const pages = [
      { pagePath: '/en', overBudget: [html, scripts(48 * KB)] },
      { pagePath: '/en/about', overBudget: [html] },
      { pagePath: '/de', overBudget: [{ ...html, maxSize: 30 * KB }] },
    ];
    expect(overBudgetLines(pages, languages).filter((line) => !line.startsWith(' '))).toEqual([
      'html transfer size: 40 KB > 20 KB',
      'javascript transfer size: 48 KB > 30 KB',
      'html transfer size: 40 KB > 20 KB',
      'html transfer size: 40 KB > 30 KB',
    ]);
  });
});
