import { describe, expect, it } from 'vitest';

import { metaSiblingForAstroKey, resolvePageKey, routeKeyFromGlobKey } from './resolve-page-key';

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
    expect(resolvePageKey('index', sources)?.globKey).toBe('/src/pages/_index.meta.ts');
  });

  it('resolves a top-level route to its _<page>.meta.ts', () => {
    expect(resolvePageKey('about', sources)?.globKey).toBe('/src/pages/_about.meta.ts');
  });

  it('resolves a nested route to its _<page>.meta.ts sibling', () => {
    const result = resolvePageKey('blog/post', sources);
    expect(result?.globKey).toBe('/src/pages/blog/_post.meta.ts');
    expect(result?.source.meta?.title).toBe('Post');
  });

  it('resolves a directory-index route to _index.meta.ts', () => {
    expect(resolvePageKey('docs', sources)?.globKey).toBe('/src/pages/docs/_index.meta.ts');
  });

  it('resolves a native .md page', () => {
    expect(resolvePageKey('guide', sources)?.globKey).toBe('/src/pages/guide.md');
  });

  it('resolves a native .mdx page', () => {
    expect(resolvePageKey('notes', sources)?.globKey).toBe('/src/pages/notes.mdx');
  });

  it('strips a trailing .png before resolving', () => {
    expect(resolvePageKey('about.png', sources)?.globKey).toBe('/src/pages/_about.meta.ts');
  });

  it('returns undefined for an unknown route', () => {
    expect(resolvePageKey('does-not-exist', sources)).toBeUndefined();
  });
});
