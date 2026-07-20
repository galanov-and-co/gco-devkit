#!/usr/bin/env tsx

/**
 * Per-Page Performance Budget Checker
 *
 * This script checks if individual pages meet performance budgets by analyzing:
 *  - HTML file size
 *  - Referenced external assets (JavaScript, CSS, images, etc.)
 *  - Per-page budgets with fallback to defaults
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ISLAND HYDRATION JS IS NOT MEASURED HERE — and why the `script` budget in
 * performance-budgets.json is intentionally NOT ratcheted to Svelte size.
 *
 * This checker discovers assets by parsing the built HTML for `<script src>` and
 * a fixed set of `<link>` rels (stylesheet/preload/modulepreload/icon/...).  Astro
 * islands (`client:visible` et al.) do NOT ship their component/renderer code that
 * way: the JS is loaded via a runtime `import()` off the `<astro-island>` element's
 * `component-url` / `renderer-url` attributes, and Astro emits no modulepreload hint
 * for it.  So this checker reports `javascript: 0 B` for an island page regardless
 * of the framework behind it.
 *
 * Measured on the default scaffold (Phase 6.1, Astro 7 / Vite 8, gzip):
 *   - Svelte counter island page → ~11.5 KB gzip / ~28.2 KB raw client JS
 *   - equivalent React counter island page → ~59.2 KB gzip / ~187.7 KB raw client JS
 *   - delta ≈ 47.8 KB gzip (~159 KB raw) SAVED per island by defaulting to Svelte
 * Both pages nonetheless report `javascript: 0 B` through this build-time check.
 *
 * DECISION (Phase 6.2 — keep, do not ratchet): the Svelte-primary perf win is
 * structural and realized-by-default (smaller island runtime), not something this
 * `script` budget can enforce — it cannot see island JS at all.  A ratchet toward
 * the ~11 KB Svelte footprint would also false-fail a sanctioned rare React-fallback
 * island (per decisions.md §2/§3, React stays a legitimate fallback), whose page
 * ships ~188 KB raw of framework JS.  The `script: 100 KB` default is kept so it
 * still guards genuine `<script src>` bundles without penalizing sanctioned islands.
 * (The runtime Lighthouse path also loads this file as `collect.settings.budgets`,
 * but the lhci config adds no `performance-budget` assertion, so it is reported
 * there, not gated either.)
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from 'fs';
import { JSDOM } from 'jsdom';
import { extname, join, relative, resolve } from 'path';
import * as path from 'path';

import {
  getPageBudget,
  getPageBudgets,
  type PageBudgetConfig,
} from './performance-budgets-parser.ts';

// =============================================================================
// CONSTANTS
// =============================================================================

// Table formatting constants
const TABLE_COLUMN_WIDTHS = {
  CATEGORY: 12,
  ACTUAL: 10,
  BUDGET: 10,
  STATUS: 8,
} as const;

// Status indicators for budget compliance
const STATUS_INDICATORS = {
  SUCCESS: '✅',
  VIOLATION: '❌',
  NO_BUDGET: '⚠️',
} as const;

// Byte conversion constants
const BYTES_PER_KB = 1024;
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB'] as const;
const ROUNDING_THRESHOLD = 0.1;

// External asset fetching constants
const EXTERNAL_ASSET_TIMEOUT_MS = 5000; // 5 second timeout for HTTP requests

// Conservative fallback estimates (in bytes) when HTTP methods fail
const FALLBACK_SIZE_ESTIMATES = {
  '.js': 50 * BYTES_PER_KB, // 50KB for typical JS libraries
  '.css': 50 * BYTES_PER_KB, // 50KB for typical CSS frameworks
  '.png': 100 * BYTES_PER_KB, // 100KB for typical images
  '.jpg': 80 * BYTES_PER_KB, // 80KB for typical photos
  '.jpeg': 80 * BYTES_PER_KB, // 80KB for typical photos
  '.webp': 60 * BYTES_PER_KB, // 60KB for optimized images
  '.gif': 200 * BYTES_PER_KB, // 200KB for animated GIFs
  '.svg': 10 * BYTES_PER_KB, // 10KB for typical SVG icons
  '.woff': 30 * BYTES_PER_KB, // 30KB for font files
  '.woff2': 25 * BYTES_PER_KB, // 25KB for compressed fonts
  '.ttf': 40 * BYTES_PER_KB, // 40KB for TrueType fonts
  '.mp4': 2000 * BYTES_PER_KB, // 2MB for short videos
  '.default': 50 * BYTES_PER_KB, // 50KB fallback for unknown types
} as const;

const ASSET_CATEGORIES = {
  javascript: 'javascript',
  css: 'css',
  images: 'images',
  fonts: 'fonts',
  other: 'other',
} as const;

// File extension constants
const SUPPORTED_EXTENSIONS = {
  JAVASCRIPT: ['.js'] as string[],
  CSS: ['.css'] as string[],
  IMAGES: [
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.avif',
    '.svg',
    '.gif',
    '.ico',
    '.bmp',
    '.tiff',
  ] as string[],
  FONTS: ['.woff', '.woff2', '.ttf', '.eot', '.otf'] as string[],
  MEDIA: ['.mp4', '.webm', '.ogg', '.mov', '.avi', '.mp3', '.wav', '.m4a', '.aac'] as string[],
  DATA: ['.json', '.xml', '.txt', '.md', '.pdf', '.swf', '.vtt', '.srt'] as string[],
};

type AssetCategory = keyof typeof ASSET_CATEGORIES;

/**
 * Type guard for budget categories supported in PageBudgetConfig
 */
function isBudgetCategory(
  value: string,
): value is 'javascript' | 'css' | 'images' | 'fonts' | 'other' | 'html' {
  return (
    value === 'javascript' ||
    value === 'css' ||
    value === 'images' ||
    value === 'fonts' ||
    value === 'other' ||
    value === 'html'
  );
}

/**
 * Helper to safely get budget configuration for a category
 */
function getBudgetForCategory(
  budget: PageBudgetConfig,
  category: string,
): { maxSize?: number } | undefined {
  if (isBudgetCategory(category)) {
    const categoryBudget = budget[category];
    return categoryBudget && typeof categoryBudget === 'object' ? categoryBudget : undefined;
  }
  return undefined;
}

// =============================================================================
// TYPE DEFINITIONS
// =============================================================================

interface PageAssets {
  htmlSize: number;
  externalAssets: Record<AssetCategory, AssetInfo[]>;
  totalSize: number;
}

interface AssetInfo {
  path: string;
  size: number;
  type: string;
}

interface PageAnalysis {
  pagePath: string;
  htmlFile: string;
  assets: PageAssets;
  budget: PageBudgetConfig;
  violations: string[];
}

// =============================================================================
// UTILITY FUNCTIONS
// =============================================================================

const DIST_PATH = resolve('./dist');

/**
 * Validate and classify asset URLs into local or external types
 *
 * @param url - The asset URL from HTML/CSS
 * @param basePath - The base path to resolve relative URLs against
 * @returns Object with path/URL and type classification
 * @throws Error if local path attempts directory traversal or is invalid
 */
function validateAndClassifyAssetUrl(
  url: string,
  basePath: string,
): { path: string; isExternal: boolean } {
  // Handle external URLs
  if (url.startsWith('http') || url.startsWith('//')) {
    // Convert protocol-relative URLs to https
    const normalizedUrl = url.startsWith('//') ? `https:${url}` : url;
    return { path: normalizedUrl, isExternal: true };
  }

  // Handle local assets - strip query/hash and validate against directory traversal
  const localRef = url.split('#')[0]!.split('?')[0]!;
  // Safe: Build-time script processing local dist files with validation below
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const assetPath = localRef.startsWith('/')
    ? // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      join(DIST_PATH, localRef.substring(1))
    : // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      resolve(basePath, localRef);

  // Normalize the path to resolve any .. segments
  // Safe: Used for path validation to prevent directory traversal
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const normalizedPath = resolve(assetPath);
  // Safe: Resolving known constant DIST_PATH for comparison
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const normalizedDistPath = resolve(DIST_PATH);

  // Ensure the resolved path is within the dist directory
  if (
    !normalizedPath.startsWith(normalizedDistPath + path.sep) &&
    normalizedPath !== normalizedDistPath
  ) {
    throw new Error(
      `Path traversal attempt detected for asset URL "${url}" from base "${basePath}". ` +
        `Resolved path: ${normalizedPath}. ` +
        `Ensure the asset path is within the dist directory or use an absolute ("/") or relative path that does not escape dist/.`,
    );
  }

  return { path: normalizedPath, isExternal: false };
}

/**
 * Format bytes to human-readable string
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const i = Math.floor(Math.log(bytes) / Math.log(BYTES_PER_KB));
  const value = bytes / Math.pow(BYTES_PER_KB, i);

  // For values >= 1 KB, show whole numbers if they're close to whole numbers
  if (i >= 1 && Math.abs(value - Math.round(value)) < ROUNDING_THRESHOLD) {
    return Math.round(value) + ' ' + BYTE_UNITS[i];
  }

  return parseFloat(value.toFixed(1)) + ' ' + BYTE_UNITS[i];
}

/**
 * Get all HTML files in dist directory (excluding development/build tools)
 *
 * Recursively scans the dist directory to find all .html files while excluding
 * development and build tool outputs like stats.html, bundle-report.html, etc.
 *
 * @returns Array of absolute paths to HTML files found in the dist directory
 */
function getHtmlFiles(): string[] {
  const htmlFiles: string[] = [];

  // Files to exclude from performance budget analysis
  const EXCLUDED_FILES = [
    'stats.html', // rollup-plugin-visualizer output
    'bundle-report.html', // webpack-bundle-analyzer output
    'lighthouse-report.html', // lighthouse reports
    'coverage.html', // test coverage reports
  ];

  function scanDirectory(dir: string): void {
    try {
      const items = readdirSync(dir);

      items.forEach((item) => {
        // Safe: Build-time script scanning local dist directory structure
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        const fullPath = join(dir, item);
        const stat = statSync(fullPath);

        if (stat.isDirectory()) {
          scanDirectory(fullPath);
        } else if (extname(item).toLowerCase() === '.html') {
          // Skip development/build tool files
          if (!EXCLUDED_FILES.includes(item)) {
            htmlFiles.push(fullPath);
          }
        }
      });
    } catch (error: unknown) {
      console.warn('⚠️  Could not scan directory:', dir, error);
    }
  }

  scanDirectory(DIST_PATH);
  return htmlFiles;
}

/**
 * Convert HTML file path to URL path
 *
 * Transforms absolute file paths from the dist directory into URL paths that would
 * be used in the browser. Handles index.html files and nested directories.
 *
 * @param htmlFile - Absolute path to the HTML file
 * @returns URL path (e.g., "/", "/about", "/products")
 *
 * @example
 * htmlFileToPagePath("/dist/index.html") → "/"
 * htmlFileToPagePath("/dist/about.html") → "/about"
 * htmlFileToPagePath("/dist/products/index.html") → "/products"
 */
function htmlFileToPagePath(htmlFile: string): string {
  const relativePath = relative(DIST_PATH, htmlFile);
  // Normalize separators for cross-platform compatibility
  const normalized = relativePath.split(path.sep).join('/');

  // Convert file paths to URL paths
  if (normalized === 'index.html') {
    return '/';
  }

  if (normalized.endsWith('/index.html')) {
    return '/' + normalized.replace('/index.html', '');
  }

  if (normalized.endsWith('.html')) {
    return '/' + normalized.replace('.html', '');
  }

  return '/' + normalized;
}

// Cache for asset file reads to avoid duplicate I/O
const assetCache = new Map<string, { size: number }>();

// Cache for external asset sizes to avoid duplicate HTTP requests
const externalAssetCache = new Map<string, { size: number; isEstimate: boolean }>();

/**
 * Fetch the size of an external asset using HTTP HEAD/Range requests
 *
 * Attempts multiple methods to get accurate external asset sizes:
 * 1. HTTP HEAD request for Content-Length header (most reliable)
 * 2. HTTP Range request (bytes=0-0) for servers without Content-Length
 * 3. Fallback to conservative estimates based on file extension
 *
 * Results are cached to avoid duplicate network requests.
 *
 * @param url - The external asset URL to fetch size for
 * @returns Promise resolving to size info with estimate flag
 */
async function getExternalAssetSize(url: string): Promise<{ size: number; isEstimate: boolean }> {
  // Check cache first
  if (externalAssetCache.has(url)) {
    const cached = externalAssetCache.get(url);
    if (cached) return cached;
  }

  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return 'unknown-host';
    }
  })();
  let headTried = false;
  let headOk = false;
  let headHadContentLength = false;
  let rangeTried = false;
  let rangeOk = false;
  let rangeHadContentRange = false;

  try {
    // Attempt 1: HTTP HEAD request for Content-Length
    headTried = true;
    const headResponse = await fetch(url, {
      method: 'HEAD',
      signal: AbortSignal.timeout(EXTERNAL_ASSET_TIMEOUT_MS),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; PerformanceBudgetChecker/1.0)',
        Accept: '*/*',
      },
    });
    headOk = headResponse.ok;

    const contentLength = headResponse.headers.get('content-length');
    if (contentLength && contentLength !== '0') {
      headHadContentLength = true;
      const size = parseInt(contentLength, 10);
      if (size > 0) {
        const result = { size, isEstimate: false };
        externalAssetCache.set(url, result);
        return result;
      }
    }

    // Attempt 2: Range request for servers without Content-Length
    try {
      rangeTried = true;
      const rangeResponse = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(EXTERNAL_ASSET_TIMEOUT_MS),
        headers: {
          Range: 'bytes=0-0',
          'User-Agent': 'Mozilla/5.0 (compatible; PerformanceBudgetChecker/1.0)',
          Accept: '*/*',
        },
      });
      rangeOk = rangeResponse.ok;

      const contentRange = rangeResponse.headers.get('content-range');
      if (contentRange) {
        rangeHadContentRange = true;
        const match = /bytes 0-0\/(\d+)/.exec(contentRange);
        if (match) {
          const size = parseInt(match[1]!, 10);
          if (size > 0) {
            const result = { size, isEstimate: false };
            externalAssetCache.set(url, result);
            return result;
          }
        }
      }
    } catch (rangeError: unknown) {
      const message = rangeError instanceof Error ? rangeError.message : 'Unknown error';
      console.warn(`⚠️  Range request failed for ${url}: ${message}`);
      // Continue to fallback estimate
    }

    // Fallback: Use conservative estimate
    const fallbackSize = getFallbackSizeEstimate(url);
    const result = { size: fallbackSize, isEstimate: true };
    externalAssetCache.set(url, result);

    console.warn(
      `⚠️  Could not determine size for ${url} (host: ${host}). ` +
        `HEAD tried=${headTried}, ok=${headOk}, content-length=${headHadContentLength ? 'present' : 'missing'}; ` +
        `Range tried=${rangeTried}, ok=${rangeOk}, content-range=${rangeHadContentRange ? 'present' : 'missing'}. ` +
        `Using conservative estimate: ${formatBytes(fallbackSize)}. ` +
        `Tip: Ensure your server/CDN exposes Content-Length or supports Range requests for accuracy.`,
    );
    return result;
  } catch (error: unknown) {
    // Network error or timeout - use fallback estimate
    const fallbackSize = getFallbackSizeEstimate(url);
    const result = { size: fallbackSize, isEstimate: true };
    externalAssetCache.set(url, result);

    if (error instanceof Error && error.name !== 'TimeoutError') {
      console.warn(
        `⚠️  Network error fetching ${url} (host: ${host}): ${error.message}. Using estimate: ${formatBytes(fallbackSize)}`,
      );
    } else {
      console.warn(
        `⚠️  Timeout fetching ${url} (host: ${host}). Using estimate: ${formatBytes(fallbackSize)}`,
      );
    }

    return result;
  }
}

/**
 * Get fallback size estimate based on file extension
 *
 * @param url - The asset URL to estimate size for
 * @returns Conservative size estimate in bytes
 */
function getFallbackSizeEstimate(url: string): number {
  const extension = extname(url).toLowerCase();
  return (
    FALLBACK_SIZE_ESTIMATES[extension as keyof typeof FALLBACK_SIZE_ESTIMATES] ||
    FALLBACK_SIZE_ESTIMATES['.default']
  );
}

/**
 * Get normalized file extension for assets, handling external URLs with query/hash.
 */
function getAssetExtension(input: string, isExternal: boolean): string {
  try {
    if (isExternal) {
      const u = new URL(input);
      return extname(u.pathname).toLowerCase();
    }
  } catch {}
  const sanitized = input.split('#')[0]!.split('?')[0]!;
  return extname(sanitized).toLowerCase();
}

/**
 * Get asset info with caching to avoid duplicate file reads
 * @param assetPath - Absolute path to the asset file
 * @returns Asset information with size, or null if file doesn't exist or can't be read
 */
function getAssetInfo(assetPath: string): { size: number } | null {
  if (assetCache.has(assetPath)) {
    const cached = assetCache.get(assetPath);
    if (cached) return cached;
  }

  try {
    const stats = statSync(assetPath);
    const info = {
      size: stats.size,
    };
    assetCache.set(assetPath, info);
    return info;
  } catch (error: unknown) {
    // Log warning for debugging but don't fail the entire process
    if (error instanceof Error && 'code' in error && error.code !== 'ENOENT') {
      console.warn(`⚠️  Could not read asset ${assetPath}: ${error.message}`);
    }
    return null;
  }
}

/**
 * Get asset info for both local and external assets
 *
 * @param path - Local file path or external URL
 * @param isExternal - Whether this is an external URL
 * @returns Promise resolving to asset info or null
 */
async function getUnifiedAssetInfo(
  path: string,
  isExternal: boolean,
): Promise<{ size: number } | null> {
  if (isExternal) {
    const result = await getExternalAssetSize(path);
    return { size: result.size };
  } else {
    return getAssetInfo(path);
  }
}

/**
 * Extract URLs from srcset attribute (handles both img and source elements)
 *
 * Parses responsive image srcset attributes to extract individual URL references.
 * Handles comma-separated lists with density descriptors and width descriptors.
 *
 * @param srcsetValue - The raw srcset attribute value
 * @returns Array of extracted URLs (without descriptors)
 *
 * @example
 * extractSrcsetUrls("image1.jpg 1x, image2.jpg 2x") → ["image1.jpg", "image2.jpg"]
 * extractSrcsetUrls("small.jpg 480w, large.jpg 800w") → ["small.jpg", "large.jpg"]
 */
function extractSrcsetUrls(srcsetValue: string): string[] {
  if (!srcsetValue) return [];
  // Split on commas that separate candidates. Trim whitespace around each candidate.
  const candidates = srcsetValue
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  const urls: string[] = [];
  for (const candidate of candidates) {
    // Candidate format: URL [descriptor], e.g., "image.jpg 1x" or "image.jpg 480w".
    // We take the first whitespace-separated token as URL; ignore descriptors after it.
    const firstSpace = candidate.indexOf(' ');
    const url = (firstSpace === -1 ? candidate : candidate.slice(0, firstSpace)).trim();
    if (!url) continue;
    // Ignore data: URIs and javascript: for safety; they are inline/non-fetchable
    const lower = url.toLowerCase();
    if (lower.startsWith('data:') || lower.startsWith('javascript:')) continue;
    urls.push(url);
  }
  return urls;
}

/**
 * Extract URLs from CSS content (for @import statements and url() functions)
 *
 * Parses CSS content to find asset references in @import rules and url() functions.
 * Handles both quoted and unquoted URLs, with and without url() wrapper for imports.
 *
 * @param cssContent - Raw CSS content as a string
 * @returns Array of extracted URLs from the CSS
 *
 * @example
 * extractCssUrls("@import 'styles.css'; background: url('bg.png')") → ["styles.css", "bg.png"]
 */
function extractCssUrls(cssContent: string): string[] {
  const urls = new Set<string>();

  // @import statements
  const importMatches = cssContent.match(
    /@import\s+(?:url\()?["']([^"']+)["']\)?|@import\s+([^\s;()]+)/gi,
  );
  if (importMatches) {
    importMatches.forEach((match) => {
      const quotedMatch = /@import\s+(?:url\()?["']([^"']+)["']/.exec(match);
      const unquotedMatch = /@import\s+([^\s;()]+)/.exec(match);
      if (quotedMatch) {
        urls.add(quotedMatch[1]!);
      } else if (unquotedMatch?.[1] && !unquotedMatch[1].includes(' ')) {
        urls.add(unquotedMatch[1]);
      }
    });
  }

  // url() functions
  const urlMatches = cssContent.match(/url\(["']?([^"')]+)["']?\)/gi);
  if (urlMatches) {
    urlMatches.forEach((match) => {
      const urlMatch = /url\(["']?([^"')]+)["']?\)/.exec(match);
      if (urlMatch) urls.add(urlMatch[1]!);
    });
  }

  return Array.from(urls);
}

/**
 * Helper function to validate and add URLs to the collection
 */
function createUrlValidator(urls: Set<string>) {
  return (u: string | null | undefined) => {
    if (!u) return;
    const value = u.trim();
    if (!value) return;
    const lower = value.toLowerCase();
    // Skip non-fetchable or inline schemes and anchors
    if (
      lower.startsWith('data:') ||
      lower.startsWith('javascript:') ||
      lower.startsWith('mailto:') ||
      lower.startsWith('tel:') ||
      lower.startsWith('blob:') ||
      lower.startsWith('about:') ||
      value.startsWith('#')
    ) {
      return;
    }
    urls.add(value);
  };
}

/**
 * Extract script and link asset URLs from HTML document
 */
function extractScriptAndLinkAssets(
  document: Document,
  addUrl: (url: string | null | undefined) => void,
): void {
  // <script src>
  document.querySelectorAll('script[src]').forEach((el) => addUrl(el.getAttribute('src')));

  // <link href> (only rels that actually fetch assets) and imagesrcset for preload images
  // Included rels: stylesheet, preload, modulepreload, icon (incl. "shortcut icon"), apple-touch-icon, mask-icon,
  // apple-touch-startup-image, manifest. Excluded: canonical, alternate, preconnect, dns-prefetch, author, prev/next, search, prefetch.
  document.querySelectorAll('link[href]').forEach((el) => {
    const rel = (el.getAttribute('rel') ?? '').toLowerCase();
    const allowed = new Set([
      'stylesheet',
      'preload',
      'modulepreload',
      'icon',
      'shortcut icon',
      'apple-touch-icon',
      'mask-icon',
      'apple-touch-startup-image',
      'manifest',
    ]);
    const relTokens = rel.split(/\s+/).filter(Boolean);
    const relValue = relTokens.join(' ');
    const isAllowed = allowed.has(relValue) || relTokens.some((t) => allowed.has(t));
    if (isAllowed) {
      addUrl(el.getAttribute('href'));
    }
  });
  document.querySelectorAll('link[imagesrcset]').forEach((el) => {
    const srcset = el.getAttribute('imagesrcset');
    if (srcset) extractSrcsetUrls(srcset).forEach(addUrl);
  });
}

/**
 * Extract image and media asset URLs from HTML document
 */
function extractImageAndMediaAssets(
  document: Document,
  addUrl: (url: string | null | undefined) => void,
): void {
  // <img src|srcset>
  document.querySelectorAll('img[src]').forEach((el) => addUrl(el.getAttribute('src')));
  document.querySelectorAll('img[srcset]').forEach((el) => {
    const srcset = el.getAttribute('srcset');
    if (srcset) extractSrcsetUrls(srcset).forEach(addUrl);
  });

  // <input type="image" src>
  document
    .querySelectorAll('input[type="image"][src]')
    .forEach((el) => addUrl(el.getAttribute('src')));

  // <source src|srcset> (picture/video/audio)
  document.querySelectorAll('source[src]').forEach((el) => addUrl(el.getAttribute('src')));
  document.querySelectorAll('source[srcset]').forEach((el) => {
    const srcset = el.getAttribute('srcset');
    if (srcset) extractSrcsetUrls(srcset).forEach(addUrl);
  });

  // <video src|poster>, <audio src>
  document.querySelectorAll('video[src]').forEach((el) => addUrl(el.getAttribute('src')));
  document.querySelectorAll('video[poster]').forEach((el) => addUrl(el.getAttribute('poster')));
  document.querySelectorAll('audio[src]').forEach((el) => addUrl(el.getAttribute('src')));

  // <track src>
  document.querySelectorAll('track[src]').forEach((el) => addUrl(el.getAttribute('src')));
}

/**
 * Extract embedded content asset URLs from HTML document
 */
function extractEmbeddedContentAssets(
  document: Document,
  addUrl: (url: string | null | undefined) => void,
): void {
  // <iframe src>
  document.querySelectorAll('iframe[src]').forEach((el) => addUrl(el.getAttribute('src')));

  // <object data>, <embed src>
  document.querySelectorAll('object[data]').forEach((el) => addUrl(el.getAttribute('data')));
  document.querySelectorAll('embed[src]').forEach((el) => addUrl(el.getAttribute('src')));

  // SVG <use href|xlink:href>
  document.querySelectorAll('use[href], use[xlink\\:href]').forEach((el) => {
    const href = el.getAttribute('href') ?? el.getAttribute('xlink:href');
    if (href) {
      const spritePath = href.split('#')[0]!;
      addUrl(spritePath);
    }
  });
}

/**
 * Extract inline CSS asset URLs from HTML document
 */
function extractInlineCssAssets(
  document: Document,
  addUrl: (url: string | null | undefined) => void,
): void {
  // Inline CSS in <style> tags
  document.querySelectorAll('style').forEach((el) => {
    const css = el.textContent || '';
    if (css?.includes('url(') || css.includes('@import')) {
      extractCssUrls(css).forEach(addUrl);
    }
  });

  // CSS in style attributes
  document.querySelectorAll('[style]').forEach((el) => {
    const css = el.getAttribute('style') ?? '';
    if (css) {
      extractCssUrls(css).forEach(addUrl);
    }
  });
}

/**
 * Extract data attribute asset URLs from HTML document
 */
function extractDataAttributeAssets(
  document: Document,
  addUrl: (url: string | null | undefined) => void,
): void {
  // Selected data-* attributes commonly used to point to assets
  const dataSelectors = [
    '[data-src]',
    '[data-image]',
    '[data-video]',
    '[data-audio]',
    '[data-file]',
    '[data-asset]',
    '[data-background]',
  ].join(',');
  document.querySelectorAll(dataSelectors).forEach((el) => {
    el.getAttributeNames().forEach((name) => {
      if (!name.startsWith('data-')) return;
      if (!/(?:src|image|video|audio|file|asset|background)$/.test(name.replace('data-', '')))
        return;
      const value = el.getAttribute(name);
      if (!value) return;
      const trimmed = value.trim();
      if (!trimmed) return;
      // JSON array support
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        try {
          const arr = JSON.parse(trimmed) as unknown;
          if (Array.isArray(arr)) {
            arr.forEach((item) => {
              if (typeof item === 'string' && !item.startsWith('http')) {
                addUrl(item);
              }
            });
          }
        } catch (parseError: unknown) {
          const message = parseError instanceof Error ? parseError.message : 'Unknown error';
          console.warn(`⚠️  Failed to parse JSON array in data attribute: ${message}`);
          if (!trimmed.startsWith('http')) addUrl(trimmed);
        }
      } else if (!trimmed.startsWith('http')) {
        addUrl(trimmed);
      }
    });
  });
}

/**
 * Extract asset URLs from various HTML patterns
 *
 * Comprehensive extraction of asset references from HTML content using focused
 * sub-functions for different asset categories.
 *
 * @param htmlContent - Raw HTML content as a string
 * @returns Array of extracted asset URLs
 */
function extractAssetUrls(htmlContent: string): string[] {
  const urls = new Set<string>();
  const dom = new JSDOM(htmlContent);
  const document = dom.window.document;
  const addUrl = createUrlValidator(urls);

  // Extract assets from different HTML element types
  extractScriptAndLinkAssets(document, addUrl);
  extractImageAndMediaAssets(document, addUrl);
  extractEmbeddedContentAssets(document, addUrl);
  extractInlineCssAssets(document, addUrl);
  extractDataAttributeAssets(document, addUrl);

  return Array.from(urls);
}

/**
 * Recursively extract assets from CSS files
 *
 * Processes CSS files to extract referenced assets, following @import chains recursively.
 * Uses path validation to prevent directory traversal and maintains a processed paths
 * set to avoid infinite loops and duplicate processing.
 *
 * @param cssPath - Absolute path to the CSS file to process
 * @param processedPaths - Set of already processed file paths for deduplication
 * @param allAssets - Array to accumulate found asset information
 */
async function extractCssAssets(
  cssPath: string,
  processedPaths: Set<string>,
  allAssets: AssetInfo[],
): Promise<void> {
  if (processedPaths.has(cssPath)) {
    return;
  }

  const cssContent = readFileSync(cssPath, 'utf-8');
  const cssUrls = extractCssUrls(cssContent);

  for (const url of cssUrls) {
    try {
      const { path: assetPath, isExternal } = validateAndClassifyAssetUrl(url, cssPath);

      if (!processedPaths.has(assetPath)) {
        const assetInfo = await getUnifiedAssetInfo(assetPath, isExternal);
        if (assetInfo) {
          allAssets.push({
            path: assetPath,
            size: assetInfo.size,
            type: getAssetExtension(assetPath, isExternal),
          });
          processedPaths.add(assetPath);

          // Recursively process imported CSS files (only for local files)
          if (!isExternal && extname(assetPath).toLowerCase() === '.css') {
            await extractCssAssets(assetPath, processedPaths, allAssets);
          }
        }
      }
    } catch (error: unknown) {
      // Skip invalid URLs, log for debugging
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.warn(`⚠️  Skipping invalid CSS asset URL: ${url} - ${message}`);
    }
  }
}

/**
 * Extract external asset references from HTML
 *
 * Main function for extracting and processing all external asset references from
 * an HTML file. Handles path validation, deduplication, and recursive CSS processing.
 * Supports both local and external assets with HTTP size fetching.
 *
 * @param htmlContent - Raw HTML content as a string
 * @param htmlFile - Absolute path to the HTML file (used for resolving relative paths)
 * @returns Promise resolving to array of processed asset information with paths, sizes, and types
 */
async function extractExternalAssets(htmlContent: string, htmlFile: string): Promise<AssetInfo[]> {
  const assets: AssetInfo[] = [];
  const processedPaths = new Set<string>(); // Deduplication

  const assetUrls = extractAssetUrls(htmlContent);

  for (const url of assetUrls) {
    try {
      const { path: assetPath, isExternal } = validateAndClassifyAssetUrl(url, htmlFile);

      // Skip if already processed (deduplication)
      if (processedPaths.has(assetPath)) {
        continue;
      }

      const assetInfo = await getUnifiedAssetInfo(assetPath, isExternal);
      if (assetInfo) {
        assets.push({
          path: assetPath,
          size: assetInfo.size,
          type: getAssetExtension(assetPath, isExternal),
        });
        processedPaths.add(assetPath);

        // Recursively process CSS files for their imports and assets (only for local files)
        if (!isExternal && extname(assetPath).toLowerCase() === '.css') {
          await extractCssAssets(assetPath, processedPaths, assets);
        }
      }
    } catch (error: unknown) {
      // Skip invalid URLs, log for debugging
      console.warn(
        `⚠️  Skipping invalid HTML asset URL in ${htmlFile}: ${url}. Reason: ${error instanceof Error ? error.message : 'Unknown error'}. Tip: ensure the URL is within dist/ or use http(s) for external assets.`,
      );
    }
  }

  return assets;
}

/**
 * Categorize external assets by type
 *
 * Groups assets into predefined categories based on file extensions.
 * Categories: javascript, css, images, fonts, other (media plus data files).
 *
 * @param assets - Array of asset information to categorize
 * @returns Object with assets grouped by category
 */
function categorizeAssets(assets: AssetInfo[]): Record<AssetCategory, AssetInfo[]> {
  const categories: Record<AssetCategory, AssetInfo[]> = {
    [ASSET_CATEGORIES.javascript]: [],
    [ASSET_CATEGORIES.css]: [],
    [ASSET_CATEGORIES.images]: [],
    [ASSET_CATEGORIES.fonts]: [],
    [ASSET_CATEGORIES.other]: [],
  };

  assets.forEach((asset) => {
    const ext = asset.type;

    if (SUPPORTED_EXTENSIONS.JAVASCRIPT.includes(ext)) {
      categories[ASSET_CATEGORIES.javascript].push(asset);
    } else if (SUPPORTED_EXTENSIONS.CSS.includes(ext)) {
      categories[ASSET_CATEGORIES.css].push(asset);
    } else if (SUPPORTED_EXTENSIONS.IMAGES.includes(ext)) {
      categories[ASSET_CATEGORIES.images].push(asset);
    } else if (SUPPORTED_EXTENSIONS.FONTS.includes(ext)) {
      categories[ASSET_CATEGORIES.fonts].push(asset);
    } else if (
      SUPPORTED_EXTENSIONS.MEDIA.includes(ext) ||
      SUPPORTED_EXTENSIONS.DATA.includes(ext)
    ) {
      categories[ASSET_CATEGORIES.other].push(asset);
    } else {
      categories[ASSET_CATEGORIES.other].push(asset);
    }
  });

  return categories;
}

/**
 * Analyze a single page for performance budget compliance
 *
 * Comprehensive analysis of a single HTML page including:
 * - HTML file size calculation
 * - External asset extraction and categorization
 * - Budget retrieval and violation checking
 * - Performance metrics aggregation
 *
 * @param htmlFile - Absolute path to the HTML file to analyze
 * @returns Promise resolving to complete page analysis with assets, budgets, and violations
 */
async function analyzePage(htmlFile: string): Promise<PageAnalysis> {
  const pagePath = htmlFileToPagePath(htmlFile);
  const htmlContent = readFileSync(htmlFile, 'utf-8');
  const htmlSize = Buffer.byteLength(htmlContent, 'utf-8');

  // Extract external assets (now async)
  const externalAssets = await extractExternalAssets(htmlContent, htmlFile);
  const categorizedAssets = categorizeAssets(externalAssets);

  // Calculate totals
  const externalTotalSize = externalAssets.reduce((sum, asset) => sum + asset.size, 0);
  const totalSize = htmlSize + externalTotalSize;

  const assets: PageAssets = {
    htmlSize,
    externalAssets: categorizedAssets,
    totalSize,
  };

  // Get budget for this page
  const budget = getPageBudget(pagePath);

  // Check violations
  const violations: string[] = [];

  if (budget.totalSize && totalSize > budget.totalSize) {
    violations.push(`Total size: ${formatBytes(totalSize)} > ${formatBytes(budget.totalSize)}`);
  }

  // Check category-specific budgets (external assets only)
  Object.entries(categorizedAssets).forEach(([category, categoryAssets]) => {
    const categorySize = categoryAssets.reduce((sum, asset) => sum + asset.size, 0);
    const categoryBudget = getBudgetForCategory(budget, category);

    if (categoryBudget?.maxSize && categorySize > categoryBudget.maxSize) {
      violations.push(
        `${category} size: ${formatBytes(categorySize)} > ${formatBytes(categoryBudget.maxSize)}`,
      );
    }
  });

  return {
    pagePath,
    htmlFile,
    assets,
    budget,
    violations,
  };
}

// =============================================================================
// REPORT GENERATION
// =============================================================================

interface PerformanceBudgetReport {
  timestamp: string;
  summary: {
    totalPages: number;
    pagesWithViolations: number;
    totalViolations: number;
    combinedSize: number;
  };
  pages: {
    pagePath: string;
    htmlFile: string;
    totalSize: number;
    violations: string[];
    assets: {
      html: { size: number };
      external: Record<string, { size: number; count: number }>;
    };
    budget: PageBudgetConfig;
  }[];
}

/**
 * Generate JSON report for CI artifacts
 *
 * Creates a structured JSON report containing performance budget analysis results
 * suitable for CI/CD integration, monitoring dashboards, and historical tracking.
 *
 * @param analyses - Array of page analysis results
 * @returns Structured report with summary statistics and detailed page data
 */
function generateReport(analyses: PageAnalysis[]): PerformanceBudgetReport {
  const totalViolations = analyses.reduce((sum, a) => sum + a.violations.length, 0);
  const totalSize = analyses.reduce((sum, a) => sum + a.assets.totalSize, 0);

  return {
    timestamp: new Date().toISOString(),
    summary: {
      totalPages: analyses.length,
      pagesWithViolations: analyses.filter((a) => a.violations.length > 0).length,
      totalViolations,
      combinedSize: totalSize,
    },
    pages: analyses.map((analysis) => ({
      pagePath: analysis.pagePath,
      htmlFile: analysis.htmlFile,
      totalSize: analysis.assets.totalSize,
      violations: analysis.violations,
      assets: {
        html: {
          size: analysis.assets.htmlSize,
        },
        external: Object.fromEntries(
          Object.entries(analysis.assets.externalAssets).map(([category, assets]) => [
            category,
            {
              size: assets.reduce((sum, asset) => sum + asset.size, 0),
              count: assets.length,
            },
          ]),
        ),
      },
      budget: analysis.budget,
    })),
  };
}

// =============================================================================
// DISPLAY AND REPORTING HELPERS
// =============================================================================

/**
 * Prepare category data for table display
 */
function prepareCategoryData(analysis: PageAnalysis) {
  return [
    {
      name: 'Total Page',
      size: analysis.assets.totalSize,
      budget: {
        maxSize: analysis.budget.totalSize,
      },
      count: undefined,
      isTotal: true,
    },
    {
      name: 'HTML',
      size: analysis.assets.htmlSize,
      budget: analysis.budget.html,
      count: 1,
      isTotal: false,
    },
    ...Object.keys(analysis.assets.externalAssets).map((category) => {
      const assets =
        analysis.assets.externalAssets[category as keyof typeof analysis.assets.externalAssets] ||
        [];
      return {
        name: category,
        size: assets.reduce((sum, asset) => sum + asset.size, 0),
        budget: getBudgetForCategory(analysis.budget, category),
        count: assets.length,
        isTotal: false,
      };
    }),
  ];
}

/**
 * Display analysis results for a single page in table format
 */
function displayPageAnalysis(analysis: PageAnalysis): void {
  const allCategories = prepareCategoryData(analysis);

  // Display results in a clean table format
  console.log(`📊 ${analysis.pagePath}`);
  if (analysis.budget.description) {
    console.log(`   ${analysis.budget.description}`);
  }
  console.log();

  // Table formatting
  const headers = ['Category', 'Actual', 'Budget', 'Status'];
  const colWidths = [
    TABLE_COLUMN_WIDTHS.CATEGORY,
    TABLE_COLUMN_WIDTHS.ACTUAL,
    TABLE_COLUMN_WIDTHS.BUDGET,
    TABLE_COLUMN_WIDTHS.STATUS,
  ];

  // Header
  console.log(
    `┌${'─'.repeat(colWidths[0]!)}┬${'─'.repeat(colWidths[1]!)}┬${'─'.repeat(colWidths[2]!)}┬${'─'.repeat(colWidths[3]!)}┐`,
  );
  console.log(
    `│${headers[0]!.padEnd(colWidths[0]!)}│${headers[1]!.padEnd(colWidths[1]!)}│${headers[2]!.padEnd(colWidths[2]!)}│${headers[3]!.padEnd(colWidths[3]!)}│`,
  );
  console.log(
    `├${'─'.repeat(colWidths[0]!)}┼${'─'.repeat(colWidths[1]!)}┼${'─'.repeat(colWidths[2]!)}┼${'─'.repeat(colWidths[3]!)}┤`,
  );

  // Table rows
  allCategories.forEach(({ name, size, budget, count, isTotal }) => {
    const actualText = formatBytes(size);
    const budgetText = budget?.maxSize !== undefined ? formatBytes(budget.maxSize) : '—';

    const hasViolation = budget?.maxSize !== undefined && size > budget.maxSize;
    const noBudget = budget?.maxSize === undefined;

    let status;
    if (hasViolation) {
      status = STATUS_INDICATORS.VIOLATION;
    } else if (noBudget && !isTotal) {
      status = STATUS_INDICATORS.NO_BUDGET;
    } else {
      status = STATUS_INDICATORS.SUCCESS;
    }

    const fileInfo = count !== undefined && count > 1 ? ` (${count})` : '';
    const categoryDisplay = name + fileInfo;

    const centeredStatus = status.padStart(Math.floor(colWidths[3]! / 2) + 1).padEnd(colWidths[3]!);
    console.log(
      `│${categoryDisplay.padEnd(colWidths[0]!)}│${actualText.padStart(colWidths[1]!)}│${budgetText.padStart(colWidths[2]!)}│${centeredStatus}│`,
    );
  });

  console.log(
    `└${'─'.repeat(colWidths[0]!)}┴${'─'.repeat(colWidths[1]!)}┴${'─'.repeat(colWidths[2]!)}┴${'─'.repeat(colWidths[3]!)}┘`,
  );

  // Show violations summary
  if (analysis.violations.length > 0) {
    console.log(`❌ ${analysis.violations.length} violation(s):`);
    analysis.violations.forEach((violation) => console.log(`   ${violation}`));
  }

  console.log('');
}

/**
 * Display summary statistics for all analyzed pages
 */
function displaySummaryReport(analyses: PageAnalysis[], totalViolations: number): void {
  console.log('📈 Summary:');
  console.log(`   Total pages analyzed: ${analyses.length}`);
  console.log(
    `   Pages with violations: ${analyses.filter((a) => a.violations.length > 0).length}`,
  );
  console.log(`   Total violations: ${totalViolations}`);

  const totalSize = analyses.reduce((sum, a) => sum + a.assets.totalSize, 0);
  console.log(`   Combined size: ${formatBytes(totalSize)}`);
}

/**
 * Save performance budget report to disk
 */
function savePerformanceBudgetReport(analyses: PageAnalysis[]): void {
  const report = generateReport(analyses);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5); // Format: 2024-01-15T10-30-00
  const reportDir = resolve('.performance');
  const reportPath = join(reportDir, `build-assertions-result-${timestamp}.json`);

  try {
    // Create the directory if it doesn't exist
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(`\n📊 Performance budget report saved to: ${reportPath}`);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`⚠️  Failed to save performance budget report: ${message}`);
  }
}

// =============================================================================
// MAIN FUNCTION
// =============================================================================

async function main(): Promise<void> {
  console.log('🎯 Checking per-page performance budgets...\n');

  // Check if page budgets are configured
  const pageBudgets = getPageBudgets();
  if (!pageBudgets) {
    console.log('ℹ️  No page budgets configured, falling back to bundle-level analysis');
    // Fall back to original bundle analysis if needed
    return;
  }

  // Get all HTML files
  const htmlFiles = getHtmlFiles();
  if (htmlFiles.length === 0) {
    throw new Error("No HTML files found in dist directory. Please run 'pnpm build' first.");
  }

  console.log(`📄 Found ${htmlFiles.length} page(s) to analyze\n`);

  // Analyze each page
  const analyses: PageAnalysis[] = [];
  let totalViolations = 0;

  for (const htmlFile of htmlFiles) {
    const analysis = await analyzePage(htmlFile);
    analyses.push(analysis);
    totalViolations += analysis.violations.length;

    displayPageAnalysis(analysis);
  }

  displaySummaryReport(analyses, totalViolations);
  savePerformanceBudgetReport(analyses);

  if (totalViolations > 0) {
    console.log(`\n❌ Performance budget violations found across ${totalViolations} check(s)`);
    console.error(
      '❌ Per-page performance budget check failed: Performance budget violations detected',
    );
    process.exit(1);
  } else {
    console.log('\n✅ All pages are within their performance budgets!');
  }
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: Error) => {
    console.error('❌ Per-page performance budget check failed:', error.message);
    process.exit(1);
  });
}

export { analyzePage, htmlFileToPagePath };
