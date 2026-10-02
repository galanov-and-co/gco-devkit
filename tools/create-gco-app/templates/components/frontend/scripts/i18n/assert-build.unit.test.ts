import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { catalogProblems, engineProblems, listFiles, sitemapProblems } from './assert-build.ts';

describe('compiled catalogs against en.json', () => {
  it('passes a catalog with exactly the source keys', () => {
    expect(catalogProblems(['a', 'b'], new Map([['fr', ['b', 'a']]]))).toEqual([]);
  });

  it('names an empty compile, a short catalog and an orphan key', () => {
    const problems = catalogProblems(
      ['a', 'b'],
      new Map([
        ['en', []],
        ['fr', ['a']],
        ['de', ['a', 'b', 'c']],
      ]),
    );
    expect(problems).toEqual([
      "public/_i18n/en.json holds 0 of en.json's 2 messages; missing a, b",
      "public/_i18n/fr.json holds 1 of en.json's 2 messages; missing b",
      "public/_i18n/de.json holds 3 of en.json's 2 messages; not in en.json c",
    ]);
  });
});

describe("this Node against the registry's Node capabilities", () => {
  it('finds every set the registry says Node has in this runtime', () => {
    expect(engineProblems(['en', 'fr', 'ar', 'ja', 'en-XA', 'ar-XB'])).toEqual([]);
  });

  it('names a language whose data the runtime lacks, by its resolved locale', () => {
    expect(
      engineProblems(['en', 'fr'], (set, locale) => !(locale === 'fr' && set === 'date')),
    ).toEqual(['fr date (as fr)']);
  });

  it('asks nothing for a set the registry says Node lacks', () => {
    const asked: string[] = [];
    engineProblems(['ace'], (set, locale) => {
      asked.push(`${set}:${locale}`);
      return true;
    });
    expect(asked).not.toContain('date:ace');
  });
});

describe('output files and sitemaps', () => {
  it('lists nested files and names an oversized sitemap only', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'assert-build-'));
    mkdirSync(path.join(dir, 'fr'));
    writeFileSync(path.join(dir, 'fr', 'index.html'), 'x'.repeat(50));
    writeFileSync(path.join(dir, 'sitemap-0.xml'), 'x'.repeat(11));
    writeFileSync(path.join(dir, 'sitemap-index.xml'), 'x'.repeat(10));

    expect(listFiles(dir).sort()).toEqual([
      path.join('fr', 'index.html'),
      'sitemap-0.xml',
      'sitemap-index.xml',
    ]);
    expect(sitemapProblems(dir, listFiles(dir), 10)).toEqual([
      'sitemap-0.xml is 11 bytes, over 10',
    ]);
  });
});
