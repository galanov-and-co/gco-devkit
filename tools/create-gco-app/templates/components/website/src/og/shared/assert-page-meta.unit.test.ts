import { describe, expect, it } from 'vitest';

import {
  assertEveryAstroPageHasMeta,
  metaSiblingForAstroKey,
  routeKeyFromGlobKey,
} from './assert-page-meta';

describe('routeKeyFromGlobKey', () => {
  it.each([
    ['/src/pages/_index.meta.ts', 'index'],
    ['/src/pages/[locale]/index.astro', '[locale]'],
    ['/src/pages/[locale]/_index.meta.ts', '[locale]'],
    ['/src/pages/[locale]/_languages.meta.ts', '[locale]/languages'],
    ['/src/pages/blog/_index.meta.ts', 'blog'],
    ['/src/pages/guide.md', 'guide'],
    ['/src/pages/my_page.astro', 'my_page'],
  ])('maps %s -> %s', (globKey, expected) => {
    expect(routeKeyFromGlobKey(globKey)).toBe(expected);
  });
});

describe('metaSiblingForAstroKey', () => {
  it('maps an .astro page to its underscore-prefixed .meta.ts sibling', () => {
    expect(metaSiblingForAstroKey('/src/pages/[locale]/languages.astro')).toBe(
      '/src/pages/[locale]/_languages.meta.ts',
    );
  });
});

describe('assertEveryAstroPageHasMeta', () => {
  it('passes when every .astro page has an underscore-prefixed meta sibling', () => {
    const pageKeys = ['/src/pages/index.astro', '/src/pages/blog/post.astro'];
    const metaKeys = ['/src/pages/_index.meta.ts', '/src/pages/blog/_post.meta.ts'];
    expect(() => assertEveryAstroPageHasMeta(pageKeys, metaKeys)).not.toThrow();
  });

  it('throws naming the exact missing meta file when an .astro page has none', () => {
    const pageKeys = ['/src/pages/index.astro', '/src/pages/about.astro'];
    const metaKeys = ['/src/pages/_index.meta.ts'];
    expect(() => assertEveryAstroPageHasMeta(pageKeys, metaKeys)).toThrow(
      '/src/pages/_about.meta.ts',
    );
  });

  it('ignores md/mdx pages, which carry native frontmatter', () => {
    const pageKeys = ['/src/pages/guide.md', '/src/pages/deep.mdx'];
    expect(() => assertEveryAstroPageHasMeta(pageKeys, [])).not.toThrow();
  });

  it('allows an .astro page with no meta when its route is exempt', () => {
    const pageKeys = ['/src/pages/404.astro'];
    expect(() => assertEveryAstroPageHasMeta(pageKeys, [], new Set(['404']))).not.toThrow();
  });
});
