import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SEO_THRESHOLDS } from '../../src/i18n/seo-thresholds.ts';
import {
  basePath,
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
    const result = validateSEOData(
      {
        title: 'A perfectly reasonable page title here',
        description:
          'A description of an appropriate length — long enough to satisfy ' +
          'the recommended 120 to 160 character window for search snippets.',
      },
      DEFAULT_SEO_THRESHOLDS,
    );
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('warns about a too-short title', () => {
    const result = validateSEOData(
      { title: 'Short', description: 'x'.repeat(130) },
      DEFAULT_SEO_THRESHOLDS,
    );
    expect(result.valid).toBe(false);
    expect(result.warnings.some((w) => w.includes('Title too short'))).toBe(true);
  });

  it('warns about a too-long title', () => {
    const result = validateSEOData(
      {
        title: 'x'.repeat(70),
        description: 'x'.repeat(130),
      },
      DEFAULT_SEO_THRESHOLDS,
    );
    expect(result.warnings.some((w) => w.includes('Title too long'))).toBe(true);
  });

  it('warns about a too-short description', () => {
    const result = validateSEOData(
      {
        title: 'A perfectly reasonable page title here',
        description: 'short',
      },
      DEFAULT_SEO_THRESHOLDS,
    );
    expect(result.warnings.some((w) => w.includes('Description too short'))).toBe(true);
  });

  it('warns about a too-long description', () => {
    const result = validateSEOData(
      {
        title: 'A perfectly reasonable page title here',
        description: 'x'.repeat(200),
      },
      DEFAULT_SEO_THRESHOLDS,
    );
    expect(result.warnings.some((w) => w.includes('Description too long'))).toBe(true);
  });

  it('warns about a non-absolute canonical URL', () => {
    const result = validateSEOData(
      {
        title: 'A perfectly reasonable page title here',
        description: 'x'.repeat(130),
        canonical: '/relative/path',
      },
      DEFAULT_SEO_THRESHOLDS,
    );
    expect(result.warnings.some((w) => w.includes('Canonical URL'))).toBe(true);
  });

  it('uses the resolved locale threshold rather than an English constant', () => {
    const data = { title: 'x'.repeat(32), description: 'x'.repeat(140) };
    const german = {
      title: { minLength: 35, maxLength: 70 },
      description: { minLength: 135, maxLength: 180 },
    };

    expect(validateSEOData(data, DEFAULT_SEO_THRESHOLDS).warnings).toEqual([]);
    expect(validateSEOData(data, german).warnings).toContain(
      'Title too short (32 chars). Recommended: 35-70 characters.',
    );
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

  it('emits the language passed by the caller', () => {
    const english = createWebPageSchema({
      name: 'Home',
      description: 'The home page',
      url: 'https://example.com/en/',
      inLanguage: 'en',
    });
    const german = createWebPageSchema({
      name: 'Startseite',
      description: 'Die Startseite',
      url: 'https://example.com/de/',
      inLanguage: 'de',
    });

    expect(english.inLanguage).toBe('en');
    expect(german.inLanguage).toBe('de');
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
  it('is the one site image at the root', () => {
    expect(getOGImagePath('')).toBe('/og/site.png');
  });

  it('is prefixed with the serving base', () => {
    expect(getOGImagePath('main/')).toBe('/main/og/site.png');
  });
});

describe('basePath', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('leaves an already-slashed base alone', () => {
    vi.stubEnv('BASE_URL', '/');
    expect(basePath()).toBe('/');
    vi.stubEnv('BASE_URL', '/main/');
    expect(basePath()).toBe('/main/');
  });

  it('appends the separator Astro does not', () => {
    vi.stubEnv('BASE_URL', '/main');
    expect(basePath()).toBe('/main/');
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
