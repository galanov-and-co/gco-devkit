/**
 * Unit tests for SEO validation functions
 */

import { describe, it, expect, beforeEach } from 'vitest';

import { loadConfig } from './seo-validation.config.ts';
import type { SeoValidationConfig } from './seo-validation.config.ts';
import { extractSeoData } from './seo-validation.ts';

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

    expect(config.title.minLength).toBe(30);
    expect(config.title.maxLength).toBe(60);
    expect(config.description.minLength).toBe(120);
    expect(config.description.maxLength).toBe(160);
    expect(config.placeholderPatterns).toContain('untitled');
    expect(config.enhanced.checkViewport).toBe(true);
    expect(config.reporting.outputDir).toBe('.seo');
  });

  it('should merge configuration overrides', () => {
    const config = loadConfig({
      title: { minLength: 25, maxLength: 70 },
      reporting: {
        outputDir: '.seo-test',
        generateJson: true,
        coloredOutput: false,
      },
    });

    expect(config.title.minLength).toBe(25);
    expect(config.title.maxLength).toBe(70);
    expect(config.description.minLength).toBe(120); // Should keep default
    expect(config.reporting.coloredOutput).toBe(false);
    expect(config.reporting.outputDir).toBe('.seo-test');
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
