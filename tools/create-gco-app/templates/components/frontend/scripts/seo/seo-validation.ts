#!/usr/bin/env tsx

import { readFile, readdir, stat, mkdir, writeFile } from 'fs/promises';
import { JSDOM } from 'jsdom';
import { join, extname, relative } from 'path';

import { loadConfig, type SeoValidationConfig } from './seo-validation.config.ts';
import { thresholdsFor } from '../../src/i18n/seo-thresholds.ts';
import { validateSEOData } from '../../src/utils/seo.ts';

// ANSI color codes for colored output
const colors = {
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  bold: '\x1b[1m',
  reset: '\x1b[0m',
} as const;

export interface SEOValidationResult {
  file: string;
  title?: string;
  description?: string;
  canonical?: string;
  viewport?: string;
  charset?: string;
  openGraph?: {
    title?: string;
    description?: string;
    image?: string;
  };
  structuredData?: boolean;
  imagesWithoutAlt?: number;
  totalImages?: number;
  language?: string;
  alternates?: SeoAlternate[];
  noindex?: boolean;
  issues: string[];
  warnings: string[];
}

interface ValidationSummary {
  totalFiles: number;
  filesWithIssues: number;
  filesWithWarnings: number;
  totalIssues: number;
  totalWarnings: number;
  processingTime: number;
  timestamp: string;
}

/**
 * Extract SEO data from HTML using JSDOM
 */
interface SeoAlternate {
  hrefLang: string;
  href: string;
}

interface ExtractedSeoData {
  title?: string;
  description?: string;
  canonical?: string;
  viewport?: string;
  charset?: string;
  openGraph?: {
    title?: string;
    description?: string;
    image?: string;
  };
  structuredData?: boolean;
  imagesWithoutAlt?: number;
  totalImages?: number;
  language?: string;
  alternates?: SeoAlternate[];
  noindex?: boolean;
}

export function extractSeoData(htmlContent: string, config: SeoValidationConfig): ExtractedSeoData {
  const dom = new JSDOM(htmlContent);
  const document = dom.window.document;

  const result: ExtractedSeoData = {
    openGraph: {},
    alternates: [],
  };

  result.language = document.documentElement.getAttribute('lang')?.trim() || undefined;

  // Extract title
  const titleElement = document.querySelector('title');
  if (titleElement) {
    result.title = titleElement.textContent?.trim();
  }

  // Extract meta tags
  const metaTags = document.querySelectorAll('meta');
  for (const meta of metaTags) {
    const name = meta.getAttribute('name')?.toLowerCase();
    const property = meta.getAttribute('property')?.toLowerCase();
    const content = meta.getAttribute('content');

    if (name === 'description' && content) {
      result.description = content.trim();
    } else if (name === 'robots' && content) {
      result.noindex = content
        .toLowerCase()
        .split(',')
        .map((directive) => directive.trim())
        .includes('noindex');
    } else if (name === 'viewport' && content && config.enhanced.checkViewport) {
      result.viewport = content.trim();
    } else if (meta.hasAttribute('charset') && config.enhanced.checkCharset) {
      result.charset = meta.getAttribute('charset') || '';
    } else if (property && content) {
      // Open Graph meta tags
      if (!result.openGraph) result.openGraph = {};

      switch (property) {
        case 'og:title':
          result.openGraph.title = content.trim();
          break;
        case 'og:description':
          result.openGraph.description = content.trim();
          break;
        case 'og:image':
          result.openGraph.image = content.trim();
          break;
      }
    }
  }

  // Extract canonical URL
  const canonicalLink = document.querySelector('link[rel="canonical"]');
  if (canonicalLink) {
    result.canonical = canonicalLink.getAttribute('href')?.trim();
  }

  for (const alternate of document.querySelectorAll('link[rel="alternate"][hreflang][href]')) {
    const hrefLang = alternate.getAttribute('hreflang')?.trim();
    const href = alternate.getAttribute('href')?.trim();
    if (hrefLang && href) result.alternates?.push({ hrefLang, href });
  }

  // Check for structured data (JSON-LD)
  if (config.enhanced.checkStructuredData) {
    const structuredDataScripts = document.querySelectorAll('script[type="application/ld+json"]');
    result.structuredData = structuredDataScripts.length > 0;
  }

  // Check image alt attributes
  if (config.enhanced.checkImageAlt) {
    const images = document.querySelectorAll('img');
    result.totalImages = images.length;
    result.imagesWithoutAlt = Array.from(images).filter(
      (img) => !img.hasAttribute('alt') || !img.getAttribute('alt')?.trim(),
    ).length;
  }

  return result;
}

/**
 * Add cross-document alternate-link failures after every generated document has
 * been parsed. A document must link to every locale version of its canonical
 * route, those hrefs must be reciprocal, and each page must carry x-default.
 */
export function validateHreflangAlternates(
  results: SEOValidationResult[],
  defaultLocale: string,
): void {
  const pages = results
    .filter((result): result is SEOValidationResult & { canonical: string; language: string } =>
      Boolean(result.canonical && result.language),
    )
    .filter(
      // The site root is a noindex negotiation/redirect stub, not an indexable
      // localized document. It correctly carries neither reciprocal alternates
      // nor x-default; requiring them there makes a clean scaffold fail SEO.
      (result) => result.noindex !== true,
    );

  const pagesByRoute = new Map<string, typeof pages>();
  for (const page of pages) {
    const route = localeIndependentRoute(page.canonical, page.language);
    pagesByRoute.set(route, [...(pagesByRoute.get(route) ?? []), page]);
  }

  for (const group of pagesByRoute.values()) {
    const expectedByLanguage = new Map(group.map((page) => [page.language, page.canonical]));
    for (const page of group) {
      const alternates = new Map((page.alternates ?? []).map((link) => [link.hrefLang, link.href]));
      const xDefault = alternates.get('x-default');
      if (!xDefault) {
        page.issues.push('Missing x-default hreflang alternate');
      } else {
        const expectedDefault = expectedByLanguage.get(defaultLocale);
        if (expectedDefault === undefined) {
          page.issues.push(`No canonical page found for default locale ${defaultLocale}`);
        } else if (xDefault !== expectedDefault) {
          page.issues.push(
            `x-default hreflang must point to ${expectedDefault}, found ${xDefault}`,
          );
        }
      }

      for (const [language, canonical] of expectedByLanguage) {
        const href = alternates.get(language);
        if (!href) {
          page.issues.push(`Missing reciprocal hreflang alternate for ${language}`);
        } else if (href !== canonical) {
          page.issues.push(`hreflang ${language} must point to ${canonical}, found ${href}`);
        }
      }
    }
  }
}

function localeIndependentRoute(canonical: string, language: string): string {
  try {
    const url = new URL(canonical);
    const segments = url.pathname.split('/');
    const localeIndex = segments.indexOf(language);
    if (localeIndex !== -1) segments.splice(localeIndex, 1);
    return `${url.origin}${segments.join('/')}${url.search}${url.hash}`;
  } catch {
    return canonical;
  }
}

/**
 * Check if text matches any placeholder patterns
 */
function isPlaceholderText(text: string, patterns: string[]): boolean {
  const lowerText = text.toLowerCase();
  return patterns.some((pattern) => lowerText.includes(pattern.toLowerCase()));
}

/**
 * Validate individual HTML file for SEO best practices
 */
async function validateHTMLFile(
  filePath: string,
  config: SeoValidationConfig,
): Promise<SEOValidationResult> {
  const result: SEOValidationResult = {
    file: relative(process.cwd(), filePath),
    issues: [],
    warnings: [],
  };

  try {
    const htmlContent = await readFile(filePath, 'utf-8');
    const seoData = extractSeoData(htmlContent, config);

    // Copy extracted data to result
    result.title = seoData.title;
    result.description = seoData.description;
    result.canonical = seoData.canonical;
    result.viewport = seoData.viewport;
    result.charset = seoData.charset;
    result.openGraph = seoData.openGraph;
    result.structuredData = seoData.structuredData;
    result.imagesWithoutAlt = seoData.imagesWithoutAlt;
    result.totalImages = seoData.totalImages;
    result.language = seoData.language;
    result.alternates = seoData.alternates;
    result.noindex = seoData.noindex;

    // Critical issues
    if (!seoData.title) {
      result.issues.push('Missing <title> tag');
    }

    if (!seoData.description) {
      result.issues.push('Missing meta description');
    }

    if (!seoData.canonical) {
      result.issues.push('Missing canonical URL');
    }

    // Enhanced validation checks
    if (config.enhanced.checkCharset && !seoData.charset) {
      result.warnings.push('Missing charset meta tag');
    }

    if (config.enhanced.checkViewport && !seoData.viewport) {
      result.warnings.push('Missing viewport meta tag');
    }

    if (config.enhanced.checkStructuredData && !seoData.structuredData) {
      result.warnings.push('No structured data (JSON-LD) found');
    }

    if (config.enhanced.checkImageAlt && seoData.totalImages && seoData.imagesWithoutAlt) {
      if (seoData.imagesWithoutAlt > 0) {
        result.warnings.push(
          `${seoData.imagesWithoutAlt} of ${seoData.totalImages} images missing alt attributes`,
        );
      }
    }

    // SEO data validation using utility
    if (seoData.title && seoData.description) {
      const validation = validateSEOData(
        {
          title: seoData.title,
          description: seoData.description,
          canonical: seoData.canonical,
        },
        thresholdsFor(seoData.language, config.thresholds),
      );

      result.warnings.push(...validation.warnings);
    }

    // Open Graph validation
    if (seoData.title && !seoData.openGraph?.title) {
      result.warnings.push('Missing Open Graph title (og:title)');
    }

    if (seoData.description && !seoData.openGraph?.description) {
      result.warnings.push('Missing Open Graph description (og:description)');
    }

    if (!seoData.openGraph?.image) {
      result.warnings.push('Missing Open Graph image (og:image)');
    }

    // Duplicate content checks
    if (seoData.title === seoData.openGraph?.title) {
      result.warnings.push(
        'Title and OG title are identical - consider making OG title more social-friendly',
      );
    }

    // Placeholder text detection
    if (seoData.title && isPlaceholderText(seoData.title, config.placeholderPatterns)) {
      result.issues.push('Title appears to be placeholder text');
    }

    if (seoData.description && isPlaceholderText(seoData.description, config.placeholderPatterns)) {
      result.warnings.push('Description may be placeholder text');
    }
  } catch (error) {
    result.issues.push(
      `Error reading file: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return result;
}

/**
 * Recursively find all HTML files in a directory
 */
async function findHTMLFiles(dir: string): Promise<string[]> {
  const htmlFiles: string[] = [];

  try {
    const items = await readdir(dir);

    const promises = items.map(async (item) => {
      const fullPath = join(dir, item);
      const stats = await stat(fullPath);

      if (stats.isDirectory()) {
        // Skip node_modules and hidden directories
        if (!item.startsWith('.') && item !== 'node_modules') {
          const subFiles = await findHTMLFiles(fullPath);
          htmlFiles.push(...subFiles);
        }
      } else if (stats.isFile() && extname(item) === '.html') {
        htmlFiles.push(fullPath);
      }
    });

    await Promise.all(promises);
  } catch (error) {
    console.error(`${colors.red}Error scanning directory ${dir}:${colors.reset}`, error);
  }

  return htmlFiles;
}

/**
 * Process files in batches with concurrency control
 */
async function processFilesInBatches<T, R>(
  items: T[],
  processor: (item: T) => Promise<R>,
  maxConcurrency: number,
): Promise<R[]> {
  const results: R[] = [];

  for (let i = 0; i < items.length; i += maxConcurrency) {
    const batch = items.slice(i, i + maxConcurrency);
    const batchResults = await Promise.all(batch.map(processor));
    results.push(...batchResults);
  }

  return results;
}

/**
 * Format colored text based on config
 */
export function colorize(text: string, color: keyof typeof colors, useColors: boolean): string {
  return useColors ? `${colors[color]}${text}${colors.reset}` : text;
}

/**
 * Format validation results for console output with colors
 */
function formatResults(
  results: SEOValidationResult[],
  config: SeoValidationConfig,
): ValidationSummary {
  const startTime = Date.now();
  const useColors = config.reporting.coloredOutput;

  console.log(colorize('🔍 SEO Validation Results', 'bold', useColors));
  console.log('');

  let totalIssues = 0;
  let totalWarnings = 0;
  let filesWithIssues = 0;
  let filesWithWarnings = 0;

  for (const result of results) {
    const hasIssues = result.issues.length > 0;
    const hasWarnings = result.warnings.length > 0;

    if (hasIssues || hasWarnings) {
      console.log(colorize(`📄 ${result.file}`, 'cyan', useColors));

      if (result.title) {
        console.log(`   Title: "${result.title}"`);
      }

      if (result.description) {
        const truncatedDesc =
          result.description.length > 80
            ? `${result.description.substring(0, 80)}...`
            : result.description;
        console.log(`   Description: "${truncatedDesc}"`);
      }

      if (hasIssues) {
        filesWithIssues++;
        result.issues.forEach((issue) => {
          console.log(colorize(`   ❌ ${issue}`, 'red', useColors));
          totalIssues++;
        });
      }

      if (hasWarnings) {
        filesWithWarnings++;
        result.warnings.forEach((warning) => {
          console.log(colorize(`   ⚠️  ${warning}`, 'yellow', useColors));
          totalWarnings++;
        });
      }

      // Additional info
      if (result.totalImages !== undefined) {
        const altStatus =
          result.imagesWithoutAlt === 0
            ? colorize('✅ All images have alt attributes', 'green', useColors)
            : colorize(
                `⚠️  ${result.imagesWithoutAlt}/${result.totalImages} images missing alt`,
                'yellow',
                useColors,
              );
        console.log(`   Images: ${altStatus}`);
      }

      if (result.structuredData) {
        console.log(colorize('   ✅ Structured data found', 'green', useColors));
      }

      console.log('');
    }
  }

  // Summary
  console.log(colorize('━'.repeat(60), 'blue', useColors));
  console.log(colorize('📊 Summary:', 'bold', useColors));
  console.log(`   Files scanned: ${results.length}`);
  console.log(
    `   Files with issues: ${colorize(filesWithIssues.toString(), filesWithIssues > 0 ? 'red' : 'green', useColors)}`,
  );
  console.log(
    `   Files with warnings: ${colorize(filesWithWarnings.toString(), filesWithWarnings > 0 ? 'yellow' : 'green', useColors)}`,
  );
  console.log(
    `   Total issues: ${colorize(totalIssues.toString(), totalIssues > 0 ? 'red' : 'green', useColors)}`,
  );
  console.log(
    `   Total warnings: ${colorize(totalWarnings.toString(), totalWarnings > 0 ? 'yellow' : 'green', useColors)}`,
  );
  console.log('');

  // Recommendations
  if (totalIssues === 0 && totalWarnings === 0) {
    console.log(colorize('✅ All files pass SEO validation!', 'green', useColors));
  } else if (totalIssues === 0) {
    console.log(colorize('✅ No critical issues found.', 'green', useColors));
    console.log(colorize('💡 Consider addressing warnings for better SEO.', 'yellow', useColors));
  } else {
    console.log(
      colorize('⚠️  Critical SEO issues found. Please fix before deployment.', 'red', useColors),
    );
    console.log(
      colorize(
        '🔧 Focus on fixing critical issues first, then address warnings.',
        'yellow',
        useColors,
      ),
    );
  }

  return {
    totalFiles: results.length,
    filesWithIssues,
    filesWithWarnings,
    totalIssues,
    totalWarnings,
    processingTime: Date.now() - startTime,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Save validation results to JSON file
 */
async function saveResults(
  results: SEOValidationResult[],
  summary: ValidationSummary,
  config: SeoValidationConfig,
): Promise<void> {
  if (!config.reporting.generateJson) {
    return;
  }

  try {
    const outputDir = join(process.cwd(), config.reporting.outputDir);

    // Ensure output directory exists
    try {
      await mkdir(outputDir, { recursive: true });
    } catch {
      // Directory might already exist
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const resultsFile = join(outputDir, `seo-validation-${timestamp}.json`);
    const summaryFile = join(outputDir, 'seo-validation-latest.json');

    const reportData = {
      summary,
      results,
      config: {
        thresholds: config.thresholds,
        enhanced: config.enhanced,
      },
    };

    // Save detailed results with timestamp
    await writeFile(resultsFile, JSON.stringify(reportData, null, 2));

    // Save latest summary for easy access
    await writeFile(
      summaryFile,
      JSON.stringify({ summary, timestamp: new Date().toISOString() }, null, 2),
    );

    console.log(`\n📁 Reports saved to ${config.reporting.outputDir}/`);
  } catch (error) {
    console.error(`${colors.red}Error saving reports:${colors.reset}`, error);
  }
}

/**
 * Main validation function
 */
export async function runSEOValidation(): Promise<ValidationSummary> {
  const config = loadConfig();
  const distDir = join(process.cwd(), 'dist');

  console.log(colorize('🔍 Starting SEO Validation', 'bold', config.reporting.coloredOutput));
  console.log(`📂 Scanning HTML files in: ${distDir}\n`);

  // Check if dist directory exists
  try {
    await stat(distDir);
  } catch (error) {
    console.error(
      colorize(
        `❌ dist directory not found: ${error instanceof Error ? error.message : String(error)}. Run \`pnpm build\` first.`,
        'red',
        config.reporting.coloredOutput,
      ),
    );
    process.exit(1);
  }

  // Find all HTML files
  const htmlFiles = await findHTMLFiles(distDir);

  if (htmlFiles.length === 0) {
    console.warn(
      colorize(
        '⚠️  No HTML files found in dist directory.',
        'yellow',
        config.reporting.coloredOutput,
      ),
    );
    process.exit(0);
  }

  console.log(`Found ${htmlFiles.length} HTML files to validate...\n`);

  // Process files with concurrency control
  const results = await processFilesInBatches(
    htmlFiles,
    (file) => validateHTMLFile(file, config),
    config.processing.maxConcurrency,
  );

  validateHreflangAlternates(results, config.defaultLocale);

  // Display results and get summary
  const summary = formatResults(results, config);

  // Save results to files
  await saveResults(results, summary, config);

  // Return summary for CLI to decide exit code
  return summary;
}
