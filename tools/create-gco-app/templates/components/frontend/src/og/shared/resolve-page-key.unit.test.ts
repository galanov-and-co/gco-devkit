import { describe, expect, it } from 'vitest';

import {
  metaSiblingForAstroKey,
  ogRouteKeyFromGlobKey,
  ogStaticPathEntries,
  resolvePageKey,
  routeKeyFromGlobKey,
} from '@/og/shared/resolve-page-key.ts';

/**
 * The locale declaration these cases are about, named here rather than read off
 * the project's: the subject takes it as an argument precisely so an assertion
 * describes the rule instead of this project's manifest.
 */
const DEFAULT_LOCALE = 'en';
const LOCALES = ['en', 'de'];
const I18N = { defaultLocale: DEFAULT_LOCALE, locales: LOCALES };

describe('routeKeyFromGlobKey', () => {
  it.each([
    ['/src/pages/_index.meta.ts', 'index'],
    ['/src/pages/_about.meta.ts', 'about'],
    ['/src/pages/blog/_post.meta.ts', 'blog/post'],
    ['/src/pages/blog/_index.meta.ts', 'blog'], // directory index
    ['/src/pages/index.astro', 'index'], // .astro (build-invariant path)
    ['/src/pages/about.astro', 'about'],
    ['/src/pages/guide.md', 'guide'], // native markdown
    ['/src/pages/blog/deep.mdx', 'blog/deep'], // native mdx
    ['/src/pages/my_page.astro', 'my_page'], // internal underscore is preserved
  ])('maps %s -> %s', (globKey, expected) => {
    expect(routeKeyFromGlobKey(globKey)).toBe(expected);
  });

  it('falls back to "index" when the key reduces to an empty route', () => {
    expect(routeKeyFromGlobKey('/src/pages/_.meta.ts')).toBe('index');
  });
});

/**
 * Written against the DECLARED locales rather than literal `'en'` / `'de'`, so
 * these hold for any manifest — including a single-locale project, where the
 * dedupe below degenerates to one entry and still asserts the count.
 */
describe('ogRouteKeyFromGlobKey — the locale comes off', () => {
  it('maps a localized page to the unlocalized image key', () => {
    // The defect this exists to prevent: without the strip this is `en`, so the
    // build emits /og/en.png while every page asks for /og/<its-locale>.png.
    expect(ogRouteKeyFromGlobKey(`/src/pages/${DEFAULT_LOCALE}/_index.meta.ts`, LOCALES)).toBe(
      'index',
    );
    expect(ogRouteKeyFromGlobKey(`/src/pages/${DEFAULT_LOCALE}/_about.meta.ts`, LOCALES)).toBe(
      'about',
    );
  });

  it('maps a nested localized page to its nested image key', () => {
    expect(ogRouteKeyFromGlobKey(`/src/pages/${DEFAULT_LOCALE}/blog/_post.meta.ts`, LOCALES)).toBe(
      'blog/post',
    );
  });

  it('does the same for EVERY declared locale, not just the default', () => {
    for (const locale of LOCALES) {
      expect(ogRouteKeyFromGlobKey(`/src/pages/${locale}/_index.meta.ts`, LOCALES)).toBe('index');
    }
  });

  it('leaves an unlocalized key alone', () => {
    expect(ogRouteKeyFromGlobKey('/src/pages/guide.md', LOCALES)).toBe('guide');
    expect(ogRouteKeyFromGlobKey('/src/pages/blog/_index.meta.ts', LOCALES)).toBe('blog');
  });

  it('does not strip a directory that merely resembles a locale', () => {
    expect(ogRouteKeyFromGlobKey('/src/pages/english/_index.meta.ts', LOCALES)).toBe('english');
  });
});

describe('ogStaticPathEntries', () => {
  const meta = (title: string) => ({ meta: { title, description: '' } });

  it('emits one entry per page, not one per locale', () => {
    // Astro throws on duplicate getStaticPaths params, so translating a page
    // into a second locale would break the build without this dedupe.
    const sources = Object.fromEntries(
      LOCALES.map((locale) => [`/src/pages/${locale}/_index.meta.ts`, meta(locale)]),
    );

    const entries = ogStaticPathEntries(sources, I18N);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.route).toBe('index');
  });

  it('keeps the default locale as the surviving source', () => {
    // Reverse-ordered on purpose: the winner must be chosen by locale, not by
    // whichever key the glob happened to return first.
    const sources = Object.fromEntries(
      [...LOCALES].reverse().map((locale) => [`/src/pages/${locale}/_index.meta.ts`, meta(locale)]),
    );

    expect(ogStaticPathEntries(sources, I18N)[0]?.globKey).toBe(
      `/src/pages/${DEFAULT_LOCALE}/_index.meta.ts`,
    );
  });

  it('keeps distinct pages distinct', () => {
    const entries = ogStaticPathEntries(
      {
        [`/src/pages/${DEFAULT_LOCALE}/_index.meta.ts`]: meta('Home'),
        [`/src/pages/${DEFAULT_LOCALE}/_about.meta.ts`]: meta('About'),
        '/src/pages/guide.md': { frontmatter: { title: 'Guide', description: '' } },
      },
      I18N,
    );

    expect(entries.map((entry) => entry.route).sort()).toEqual(['about', 'guide', 'index']);
  });

  it('returns nothing for no sources', () => {
    expect(ogStaticPathEntries({}, I18N)).toEqual([]);
  });
});

describe('metaSiblingForAstroKey', () => {
  it('maps an .astro page to its underscore-prefixed .meta.ts sibling', () => {
    expect(metaSiblingForAstroKey('/src/pages/index.astro')).toBe('/src/pages/_index.meta.ts');
    expect(metaSiblingForAstroKey('/src/pages/blog/post.astro')).toBe(
      '/src/pages/blog/_post.meta.ts',
    );
  });
});

describe('resolvePageKey', () => {
  const meta = (title: string) => ({ meta: { title, description: '' } });
  const frontmatter = (title: string) => ({ frontmatter: { title, description: '' } });

  const sources = {
    '/src/pages/_index.meta.ts': meta('Home'),
    '/src/pages/_about.meta.ts': meta('About'),
    '/src/pages/blog/_post.meta.ts': meta('Post'),
    '/src/pages/docs/_index.meta.ts': meta('Docs'), // directory index
    '/src/pages/guide.md': frontmatter('Guide'), // native markdown
    '/src/pages/notes.mdx': frontmatter('Notes'), // native mdx
  };

  it('resolves the index route to its _index.meta.ts', () => {
    expect(resolvePageKey('index', sources, I18N)?.globKey).toBe('/src/pages/_index.meta.ts');
  });

  it('resolves a top-level route to its _<page>.meta.ts', () => {
    expect(resolvePageKey('about', sources, I18N)?.globKey).toBe('/src/pages/_about.meta.ts');
  });

  it('resolves a nested route to its _<page>.meta.ts sibling', () => {
    const result = resolvePageKey('blog/post', sources, I18N);
    expect(result?.globKey).toBe('/src/pages/blog/_post.meta.ts');
    expect(result?.source.meta?.title).toBe('Post');
  });

  it('resolves a directory-index route to _index.meta.ts', () => {
    expect(resolvePageKey('docs', sources, I18N)?.globKey).toBe('/src/pages/docs/_index.meta.ts');
  });

  it('resolves a native .md page', () => {
    expect(resolvePageKey('guide', sources, I18N)?.globKey).toBe('/src/pages/guide.md');
  });

  it('resolves a native .mdx page', () => {
    expect(resolvePageKey('notes', sources, I18N)?.globKey).toBe('/src/pages/notes.mdx');
  });

  it('strips a trailing .png before resolving', () => {
    expect(resolvePageKey('about.png', sources, I18N)?.globKey).toBe('/src/pages/_about.meta.ts');
  });

  it('returns undefined for an unknown route', () => {
    expect(resolvePageKey('does-not-exist', sources, I18N)).toBeUndefined();
  });

  /**
   * The SSR endpoint's half of the same mapping. The route param it receives is
   * locale-stripped (`index`, never `en/index`), while the sources it searches
   * are the locale-prefixed glob keys of the real page tree — so a resolver that
   * only looks at `src/pages/<route>` finds nothing and every OG image renders
   * with an empty title, at request time, with the build long since green.
   */
  describe('under locale-prefixed pages', () => {
    const localized = {
      [`/src/pages/${DEFAULT_LOCALE}/_index.meta.ts`]: meta('Home'),
      [`/src/pages/${DEFAULT_LOCALE}/blog/_post.meta.ts`]: meta('Post'),
      [`/src/pages/${DEFAULT_LOCALE}/docs/_index.meta.ts`]: meta('Docs'),
      '/src/pages/guide.md': frontmatter('Guide'),
    };

    it('resolves an unlocalized route to the localized source', () => {
      expect(resolvePageKey('index', localized, I18N)?.source.meta?.title).toBe('Home');
      expect(resolvePageKey('blog/post', localized, I18N)?.source.meta?.title).toBe('Post');
      expect(resolvePageKey('docs', localized, I18N)?.source.meta?.title).toBe('Docs');
    });

    it('still resolves a page that is not localized at all', () => {
      expect(resolvePageKey('guide', localized, I18N)?.globKey).toBe('/src/pages/guide.md');
    });

    it('tolerates a caller that passes a route still carrying its locale', () => {
      expect(resolvePageKey(`${DEFAULT_LOCALE}/index`, localized, I18N)?.source.meta?.title).toBe(
        'Home',
      );
    });

    it('returns undefined for a route no locale has', () => {
      expect(resolvePageKey('does-not-exist', localized, I18N)).toBeUndefined();
    });
  });
});
