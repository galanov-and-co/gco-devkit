/**
 * Unit tests for SEO validation functions
 */

import { stripIsolates } from '@galanov-and-co/i18n';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { serverT } from '../../src/i18n/server-t.ts';
import { buildFrontendModeContent, FRONTEND_MODE_FILE } from '../frontend-mode.ts';
import { loadConfig } from './seo-validation.config.ts';
import type { SeoValidationConfig } from './seo-validation.config.ts';
import {
  extractSeoData,
  runSEOValidation,
  validateHTMLFile,
  validateSitemap,
  type SEOValidationResult,
} from './seo-validation.ts';

// Mock HTML content for testing
// noinspection HtmlUnknownTarget,HtmlRequiredLangAttribute
const mockHTMLs = {
  complete: `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Complete SEO Title</title>
      <meta name="description" content="This is a complete description that meets all the length requirements for good SEO practices and user engagement.">
      <link rel="canonical" href="https://example.com/complete">
      <meta property="og:title" content="Social-friendly Complete Title">
      <meta property="og:description" content="This is a social media description that's slightly different from the meta description to be more engaging.">
      <meta property="og:image" content="https://example.com/image.jpg">
      <script type="application/ld+json">
        {"@context": "https://schema.org", "@type": "WebPage"}
      </script>
    </head>
    <body>
      <img src="image1.jpg" alt="Description 1">
      <img src="image2.jpg" alt="Description 2">
    </body>
    </html>
  `,

  minimal: `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Test</title>
    </head>
    <body></body>
    </html>
  `,

  withIssues: `
    <!DOCTYPE html>
    <html>
    <head>
      <title>untitled document</title>
      <meta name="description" content="Short desc">
    </head>
    <body>
      <img src="image1.jpg" alt="">
      <img src="image2.jpg" alt="">
      <img src="image3.jpg" alt="Good alt text">
    </body>
    </html>
  `,

  missing: `
    <!DOCTYPE html>
    <html>
    <head></head>
    <body></body>
    </html>
  `,
};

// Helper function to check placeholder text
function isPlaceholderText(text: string, patterns: string[]): boolean {
  const lowerText = text.toLowerCase();
  return patterns.some((pattern) => lowerText.includes(pattern.toLowerCase()));
}

describe('SEO Validation Configuration', () => {
  it('should load default configuration', () => {
    const config = loadConfig();

    expect(config.thresholds.title).toEqual({ minLength: 30, maxLength: 60 });
    expect(config.thresholds.description).toEqual({ minLength: 120, maxLength: 160 });
    expect(config.placeholderPatterns).toContain('untitled');
    expect(config.enhanced.checkViewport).toBe(true);
    expect(config.reporting.outputDir).toBe('.seo');
  });

  it('should merge configuration overrides', () => {
    const config = loadConfig({
      thresholds: {
        title: { minLength: 25, maxLength: 70 },
        description: { minLength: 120, maxLength: 160 },
      },
      reporting: {
        outputDir: '.seo-test',
        generateJson: true,
        coloredOutput: false,
      },
    });

    expect(config.thresholds.title).toEqual({ minLength: 25, maxLength: 70 });
    expect(config.thresholds.description).toEqual({ minLength: 120, maxLength: 160 });
    expect(config.reporting.coloredOutput).toBe(false);
    expect(config.reporting.outputDir).toBe('.seo-test');
  });
});

describe('the sitemap agrees with the pages', () => {
  const en = 'https://example.com/en/';
  const pseudo = 'https://example.com/en-XA/';
  const page = (canonical: string, noindex: boolean): SEOValidationResult => ({
    file: 'dist/x/index.html',
    canonical,
    noindex,
    issues: [],
    warnings: [],
  });
  const listed = (loc: string) => ({ loc, links: new Map<string, string>() });

  it('accepts an indexable page listed and a noindex page left out', () => {
    expect(validateSitemap([listed(en)], [page(en, false), page(pseudo, true)])).toEqual([]);
  });

  it('reports an indexable page missing from the sitemap', () => {
    expect(validateSitemap([], [page(en, false)])).toEqual([
      `${en}: indexable, but missing from the sitemap`,
    ]);
  });

  it('reports a noindex page that is listed', () => {
    expect(validateSitemap([listed(en)], [page(en, true)])).toContain(
      `${en}: listed in the sitemap, but the page carries noindex`,
    );
  });
});

describe('SEO Data Extraction', () => {
  let config: SeoValidationConfig;

  beforeEach(() => {
    config = loadConfig();
  });

  it('should extract complete SEO data', () => {
    const seoData = extractSeoData(mockHTMLs.complete, config);

    expect(seoData.title).toBe('Complete SEO Title');
    expect(seoData.language).toBe('en');
    expect(seoData.alternates).toEqual([]);
    expect(seoData.description).toContain('complete description');
    expect(seoData.canonical).toBe('https://example.com/complete');
    expect(seoData.viewport).toBe('width=device-width, initial-scale=1');
    expect(seoData.charset).toBe('utf-8');
    expect(seoData.openGraph?.title).toBe('Social-friendly Complete Title');
    expect(seoData.openGraph?.description).toContain('social media description');
    expect(seoData.openGraph?.image).toBe('https://example.com/image.jpg');
    expect(seoData.structuredData).toBe(true);
    expect(seoData.totalImages).toBe(2);
    expect(seoData.imagesWithoutAlt).toBe(0);
  });

  it('should handle minimal HTML', () => {
    const seoData = extractSeoData(mockHTMLs.minimal, config);

    expect(seoData.title).toBe('Test');
    expect(seoData.description).toBeUndefined();
    expect(seoData.canonical).toBeUndefined();
    expect(seoData.viewport).toBeUndefined();
    expect(seoData.structuredData).toBe(false);
  });

  it('should detect missing data', () => {
    const seoData = extractSeoData(mockHTMLs.missing, config);

    expect(seoData.title).toBeUndefined();
    expect(seoData.description).toBeUndefined();
    expect(seoData.canonical).toBeUndefined();
    expect(seoData.openGraph?.title).toBeUndefined();
    expect(seoData.structuredData).toBe(false);
  });

  it('should count images without alt text', () => {
    const seoData = extractSeoData(mockHTMLs.withIssues, config);

    expect(seoData.totalImages).toBe(3);
    expect(seoData.imagesWithoutAlt).toBe(2); // One missing alt, one empty alt
  });
});

describe('Placeholder Text Detection', () => {
  let config: SeoValidationConfig;

  beforeEach(() => {
    config = loadConfig();
  });

  it('should detect placeholder patterns', () => {
    expect(isPlaceholderText('Untitled Document', config.placeholderPatterns)).toBe(true);
    expect(isPlaceholderText('This is a placeholder text', config.placeholderPatterns)).toBe(true);
    expect(isPlaceholderText('Lorem ipsum dolor sit amet', config.placeholderPatterns)).toBe(true);
    expect(isPlaceholderText('Default Title', config.placeholderPatterns)).toBe(true);
  });

  it('should not flag legitimate content', () => {
    expect(isPlaceholderText('About Our Company', config.placeholderPatterns)).toBe(false);
    expect(isPlaceholderText('Contact Us for More Information', config.placeholderPatterns)).toBe(
      false,
    );
    expect(
      isPlaceholderText('Professional Web Development Services', config.placeholderPatterns),
    ).toBe(false);
  });

  it('should be case insensitive', () => {
    expect(isPlaceholderText('UNTITLED PAGE', config.placeholderPatterns)).toBe(true);
    expect(isPlaceholderText('Sample Content Here', config.placeholderPatterns)).toBe(true);
  });
});

describe('Enhanced Validation Options', () => {
  it('should respect configuration flags', () => {
    const configWithoutEnhanced = loadConfig({
      enhanced: {
        checkViewport: false,
        checkStructuredData: false,
        checkImageAlt: false,
        checkCharset: false,
      },
    });

    const seoData = extractSeoData(mockHTMLs.complete, configWithoutEnhanced);

    expect(seoData.viewport).toBeUndefined();
    expect(seoData.charset).toBeUndefined();
    expect(seoData.structuredData).toBeUndefined();
    expect(seoData.totalImages).toBeUndefined();
    expect(seoData.imagesWithoutAlt).toBeUndefined();
  });
});

describe('Error Handling', () => {
  it('should handle malformed HTML gracefully', () => {
    const malformedHTML =
      '<html lang="en"><head><title>Test</title><meta name="description" content="Test';
    const config = loadConfig();

    // JSDOM should handle malformed HTML gracefully
    expect(() => extractSeoData(malformedHTML, config)).not.toThrow();
  });

  it('should handle empty HTML', () => {
    const config = loadConfig();
    const seoData = extractSeoData('', config);

    expect(seoData.title).toBeUndefined();
    expect(seoData.description).toBeUndefined();
  });
});

describe('the length band counts what a reader sees', () => {
  it("counts an interpolated en title without the argument's isolation marks", async () => {
    const t = await serverT('en');
    // The home page's interpolated head string: its preview image's alt, which names the page.
    const title = t('seo.ogImageAlt', {
      title: 'A site name long enough to push the title past the band',
    });
    expect(title).toContain('\u2068');
    const stripped = stripIsolates(title);
    expect(title.length).toBe(stripped.length + 2);

    const dist = mkdtempSync(path.join(tmpdir(), 'seo-count-'));
    mkdirSync(path.join(dist, 'en'));
    const file = path.join(dist, 'en', 'index.html');
    writeFileSync(
      file,
      `<html lang="en"><head><title>${title}</title><meta name="description" content="${'d'.repeat(130)}">` +
        '<link rel="canonical" href="https://example.com/en/"></head><body></body></html>',
    );

    const result = await validateHTMLFile(file, loadConfig(), dist);
    expect(result.warnings).toContain(
      `Title too long (${stripped.length} chars). Recommended: 30-60 characters.`,
    );
  });
});

describe('a build with no page', () => {
  let website: string;
  beforeEach(() => {
    website = mkdtempSync(path.join(tmpdir(), 'seo-empty-'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(website, { recursive: true, force: true });
  });

  it('fails the check with exit 1', async () => {
    const mode = path.join(website, FRONTEND_MODE_FILE);
    mkdirSync(path.dirname(mode), { recursive: true });
    writeFileSync(mode, buildFrontendModeContent('static'));
    mkdirSync(path.join(website, 'dist'));
    vi.spyOn(process, 'cwd').mockReturnValue(website);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });

    await expect(runSEOValidation()).rejects.toThrow('exit 1');
    expect(exit).toHaveBeenCalledWith(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('No HTML files found in dist'));
  });
});
