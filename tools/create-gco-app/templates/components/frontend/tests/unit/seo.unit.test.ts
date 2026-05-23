import { describe, expect, it } from 'vitest';

import {
  createBreadcrumbSchema,
  createOrganizationSchema,
  createWebPageSchema,
  formatTitle,
  generateCanonical,
  getOGImagePath,
  validateOGImage,
  validateSEOData,
} from '../../src/utils/seo';

describe('formatTitle', () => {
  it('returns the bare title when no site name is given', () => {
    expect(formatTitle('About')).toBe('About');
  });

  it('appends the site name with a separator', () => {
    expect(formatTitle('About', 'Acme')).toBe('About | Acme');
  });

  it('does not duplicate the site name when already present', () => {
    expect(formatTitle('Acme — About', 'acme')).toBe('Acme — About');
  });
});

describe('generateCanonical', () => {
  it('joins a base URL and a pathname', () => {
    expect(generateCanonical('/about/', 'https://example.com')).toBe('https://example.com/about/');
  });

  it('strips a trailing slash from the base URL', () => {
    expect(generateCanonical('/x', 'https://example.com/')).toBe('https://example.com/x');
  });

  it('prepends a missing leading slash to the pathname', () => {
    expect(generateCanonical('x', 'https://example.com')).toBe('https://example.com/x');
  });
});

describe('validateSEOData', () => {
  it('passes for a well-formed title + description', () => {
    const result = validateSEOData({
      title: 'A perfectly reasonable page title here',
      description:
        'A description of an appropriate length — long enough to satisfy ' +
        'the recommended 120 to 160 character window for search snippets.',
    });
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('warns about a too-short title', () => {
    const result = validateSEOData({ title: 'Short', description: 'x'.repeat(130) });
    expect(result.valid).toBe(false);
    expect(result.warnings.some((w) => w.includes('Title too short'))).toBe(true);
  });

  it('warns about a too-long title', () => {
    const result = validateSEOData({
      title: 'x'.repeat(70),
      description: 'x'.repeat(130),
    });
    expect(result.warnings.some((w) => w.includes('Title too long'))).toBe(true);
  });

  it('warns about a too-short description', () => {
    const result = validateSEOData({
      title: 'A perfectly reasonable page title here',
      description: 'short',
    });
    expect(result.warnings.some((w) => w.includes('Description too short'))).toBe(true);
  });

  it('warns about a too-long description', () => {
    const result = validateSEOData({
      title: 'A perfectly reasonable page title here',
      description: 'x'.repeat(200),
    });
    expect(result.warnings.some((w) => w.includes('Description too long'))).toBe(true);
  });

  it('warns about a non-absolute canonical URL', () => {
    const result = validateSEOData({
      title: 'A perfectly reasonable page title here',
      description: 'x'.repeat(130),
      canonical: '/relative/path',
    });
    expect(result.warnings.some((w) => w.includes('Canonical URL'))).toBe(true);
  });
});

describe('createWebPageSchema', () => {
  it('builds a minimal WebPage schema', () => {
    const schema = createWebPageSchema({
      name: 'Home',
      description: 'The home page',
      url: 'https://example.com/',
    });
    expect(schema['@type']).toBe('WebPage');
    expect(schema.name).toBe('Home');
    expect(schema.publisher).toBeUndefined();
  });

  it('embeds a publisher Organization when provided', () => {
    const schema = createWebPageSchema({
      name: 'Home',
      description: 'The home page',
      url: 'https://example.com/',
      publisher: { name: 'Acme', url: 'https://acme.test' },
    });
    expect(schema.publisher?.['@type']).toBe('Organization');
  });
});

describe('createOrganizationSchema', () => {
  it('builds a minimal Organization schema', () => {
    const schema = createOrganizationSchema({
      name: 'Acme',
      url: 'https://acme.test',
    });
    expect(schema['@type']).toBe('Organization');
    expect(schema.logo).toBeUndefined();
    expect(schema.sameAs).toBeUndefined();
  });

  it('includes logo and sameAs when supplied', () => {
    const schema = createOrganizationSchema({
      name: 'Acme',
      url: 'https://acme.test',
      logo: 'https://acme.test/logo.png',
      sameAs: ['https://x.test/acme'],
    });
    expect(schema.logo).toBe('https://acme.test/logo.png');
    expect(schema.sameAs).toEqual(['https://x.test/acme']);
  });

  it('omits an empty sameAs array', () => {
    const schema = createOrganizationSchema({
      name: 'Acme',
      url: 'https://acme.test',
      sameAs: [],
    });
    expect(schema.sameAs).toBeUndefined();
  });
});

describe('getOGImagePath', () => {
  it('returns the default image when site is undefined', () => {
    const path = getOGImagePath({ url: { pathname: '/' }, site: undefined });
    expect(path).toContain('images/og-default.jpg');
  });

  it('maps the home route to og/index.png', () => {
    const path = getOGImagePath({
      url: { pathname: '/' },
      site: new URL('https://example.com'),
    });
    expect(path.endsWith('og/index.png')).toBe(true);
  });

  it('maps a nested route to its og/<route>.png path', () => {
    const path = getOGImagePath({
      url: { pathname: '/blog/post/' },
      site: new URL('https://example.com'),
    });
    expect(path.endsWith('og/blog/post.png')).toBe(true);
  });
});

describe('validateOGImage', () => {
  it('warns when no path is supplied', () => {
    const result = validateOGImage(undefined);
    expect(result.valid).toBe(false);
    expect(result.warnings.some((w) => w.includes('required'))).toBe(true);
  });

  it('warns about a non-absolute path', () => {
    const result = validateOGImage('relative/og.png');
    expect(result.warnings.some((w) => w.includes('absolute'))).toBe(true);
  });

  it('warns about a generated OG image without a .png extension', () => {
    const result = validateOGImage('/og/index.jpg');
    expect(result.warnings.some((w) => w.includes('.png'))).toBe(true);
  });

  it('passes for a well-formed absolute .png OG path', () => {
    const result = validateOGImage('/og/index.png');
    expect(result.valid).toBe(true);
  });
});

describe('createBreadcrumbSchema', () => {
  it('builds a BreadcrumbList with 1-based positions', () => {
    const schema = createBreadcrumbSchema([
      { name: 'Home', url: 'https://example.com/' },
      { name: 'Blog', url: 'https://example.com/blog/' },
    ]);
    expect(schema['@type']).toBe('BreadcrumbList');
    expect(schema.itemListElement).toHaveLength(2);
    expect(schema.itemListElement[0]?.position).toBe(1);
    expect(schema.itemListElement[1]?.position).toBe(2);
  });

  it('handles an empty breadcrumb trail', () => {
    expect(createBreadcrumbSchema([]).itemListElement).toEqual([]);
  });
});
