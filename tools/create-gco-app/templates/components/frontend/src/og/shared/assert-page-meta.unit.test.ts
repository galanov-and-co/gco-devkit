import { describe, expect, it } from 'vitest';

import { assertEveryAstroPageHasMeta } from './assert-page-meta';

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
