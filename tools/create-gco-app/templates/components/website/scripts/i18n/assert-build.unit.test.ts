import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  assetsIgnoreProblems,
  catalogProblems,
  engineProblems,
  listFiles,
  sitemapProblems,
} from './assert-build.ts';

describe('compiled catalogs against en.json', () => {
  it('passes a catalog with exactly the source keys', () => {
    expect(catalogProblems(['a', 'b'], new Map([['fr', ['b', 'a']]]), ['en', 'fr'])).toEqual([]);
  });

  it("accepts the shipped languages' names and the fallback list sync adds", () => {
    expect(
      catalogProblems(
        ['a'],
        new Map([['fr', ['a', 'language.en', 'language.fr', 'language.fallback']]]),
        ['en', 'fr'],
      ),
    ).toEqual([]);
  });

  it("requires every shipped language's name and the fallback list where en.json holds the picker's label", () => {
    const source = ['web.picker.label'];
    expect(
      catalogProblems(
        source,
        new Map([
          ['fr', ['web.picker.label', 'language.en', 'language.fr', 'language.fallback']],
          ['en', ['web.picker.label', 'language.en', 'language.fallback']],
          ['de', ['web.picker.label']],
        ]),
        ['en', 'fr'],
      ),
    ).toEqual([
      'public/_i18n/en.json: lacks 1 of the 4 keys it must hold: language.fr',
      'public/_i18n/de.json: lacks 3 of the 4 keys it must hold: language.en, language.fr, language.fallback',
    ]);
  });

  it("requires no name where en.json has no picker's label", () => {
    expect(catalogProblems(['a'], new Map([['fr', ['a']]]), ['en', 'fr'])).toEqual([]);
  });

  it('names a language name for a tag the component does not ship', () => {
    expect(
      catalogProblems(
        ['a'],
        new Map([['fr', ['a', 'language.fr', 'language.xx', 'language.fallback']]]),
        ['en', 'fr'],
      ),
    ).toEqual(['public/_i18n/fr.json: holds 1 not in en.json: language.xx']);
  });

  it('names an empty compile, a short catalog and an orphan key', () => {
    const problems = catalogProblems(
      ['a', 'b'],
      new Map([
        ['en', []],
        ['fr', ['a']],
        ['de', ['a', 'b', 'c']],
      ]),
      ['en', 'fr', 'de'],
    );
    expect(problems).toEqual([
      'public/_i18n/en.json: lacks 2 of the 2 keys it must hold: a, b',
      'public/_i18n/fr.json: lacks 1 of the 2 keys it must hold: b',
      'public/_i18n/de.json: holds 1 not in en.json: c',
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

describe('the .assetsignore wrangler reads', () => {
  const IGNORE = '**/en-XA/\n';

  function dist(files: Record<string, string>): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'assets-ignore-'));
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), content);
    }
    return dir;
  }

  function problems(files: Record<string, string>): string[] {
    const dir = dist(files);
    return assetsIgnoreProblems(dir, listFiles(dir), IGNORE);
  }

  it('passes a static build with the file at the root of dist', () => {
    expect(problems({ '.assetsignore': IGNORE, 'main/index.html': '' })).toEqual([]);
  });

  it('names a based static build that left the file under dist/<name>/', () => {
    expect(problems({ 'main/.assetsignore': IGNORE, 'main/index.html': '' })).toEqual([
      'dist/.assetsignore is missing, so the pseudo-locale pages and catalogs upload',
    ]);
  });

  it("reads an SSR build's file beside the client directory its wrangler.json names", () => {
    const config = JSON.stringify({ assets: { directory: '../client' } });
    expect(
      problems({ 'main/server/wrangler.json': config, 'main/client/.assetsignore': IGNORE }),
    ).toEqual([]);
    expect(problems({ 'main/server/wrangler.json': config, '.assetsignore': IGNORE })).toEqual([
      'dist/main/client/.assetsignore is missing, so the pseudo-locale pages and catalogs upload',
    ]);
  });

  it("passes an adapter's own patterns beside sync's, and names a pattern of sync's that is missing", () => {
    expect(problems({ '.assetsignore': `_worker.js\n${IGNORE}_routes.json\n` })).toEqual([]);
    expect(problems({ '.assetsignore': '# a comment\n/en-XA/\n' })).toEqual([
      'dist/.assetsignore lacks **/en-XA/, which public/.assetsignore ignores',
    ]);
  });
});
