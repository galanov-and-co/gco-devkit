#!/usr/bin/env tsx

/**
 * Per-Page Performance Budget Checker
 *
 * This script checks if individual pages meet performance budgets by analyzing:
 *  - HTML document size, without the styles written into it: those count as CSS
 *  - Referenced external assets (JavaScript, CSS, images, etc.)
 *  - Per-page budgets with fallback to defaults
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * DISCOVERY — what counts as "this page's payload".
 *
 * Discovery answers one question: which files does this page make the browser
 * fetch?  It starts from the built HTML and follows every reference to a fixed
 * point, deduplicated per page by absolute path:
 *
 *   1. Markup      `<script src>`, fetching `<link>` rels (stylesheet, preload,
 *                  modulepreload, icon, manifest, ...), img/source/video/audio,
 *                  srcset, inline `<style>` and `style=`, and a few data-*
 *                  attributes.
 *   2. CSS         `url()` and `@import` targets, recursively through imported
 *                  stylesheets — this is how a font or a background image that
 *                  appears nowhere in the HTML gets counted.  An `@font-face`
 *                  with a `unicode-range` is followed only when that range meets
 *                  a code point of the page's text, because that is the only
 *                  time a browser fetches it; a face without one (or with one a
 *                  browser would drop as invalid) covers every code point and is
 *                  always followed.
 *   3. Islands     `<astro-island>` carries `component-url`, and `renderer-url`
 *                  when the renderer declares a client entrypoint.  Astro also
 *                  emits `before-hydration-url` when an integration injects a
 *                  before-hydration script; @astrojs/svelte does not,
 *                  so its ABSENCE is the normal case.
 *                  Island JS ships via a runtime `import()` off those attributes
 *                  with no `<script src>` and no modulepreload hint, so without
 *                  this step a hydrated page reports `javascript: 0 B`.
 *   4. Import graph  Every JS entry from (1) and (3) is lexed with
 *                  `es-module-lexer` and its import specifiers followed
 *                  transitively through the emitted chunks.  A page that pulls
 *                  one 400 B island entry which imports a 27 KB shared framework
 *                  runtime is charged for both, because the browser fetches both.
 *
 * Imports are classified by `ImportType`: a file reachable from an entry through
 * static `import` statements alone is EAGER; one reachable only after crossing a
 * dynamic `import()` is DEFERRED.  Both are counted — a user who triggers the
 * dynamic path downloads it — and the split is reported per page and per island
 * rather than gated as a second budget.
 *
 * KNOWN LIMITATIONS — encoded here rather than hidden:
 *
 *  - Computed dynamic specifiers (`import(someVariable)`) cannot be resolved
 *    statically.  So can bare (`import "pkg"`) and cross-origin specifiers, which
 *    emitted chunks do not contain.  Every such edge is reported per page under
 *    `hydration.unresolvedImports` instead of being silently dropped.
 *  - The inlined `<astro-island>` custom-element runtime is part of the HTML, so
 *    it lands in `document` and NEVER in `javascript`.  Not all island JS shows up
 *    under `javascript`; the few KB that hydrate the custom element are counted in
 *    the document row.
 *  - SSR mode (`output: 'server'`) writes no page into `dist/`.  There the check
 *    reads the pages the built Worker serves under `astro preview`, every page of
 *    its sitemap and of the build's page list (`dist/[<name>/]server-pages.json`),
 *    beside a copy of the client assets (`scripts/served-pages.ts`).  A route
 *    with a parameter besides `locale` is in neither list, so it is not measured.
 *  - A chunk shared by several pages is counted once PER PAGE, deliberately: a
 *    visitor landing cold on that page downloads it.  Cross-navigation caching is
 *    a different question a per-page weight budget does not model.
 *  - The page's text is the built HTML's: its text nodes outside `<script>`,
 *    `<style>` and `<template>`, plus `input` `value` and `placeholder`.  Text a
 *    script writes after load, CSS `content:` strings and `text-transform`
 *    output are not seen, so a subset only they need goes uncharged.  The rest
 *    errs towards charging: text no browser renders with a page font still
 *    counts (`<title>`, `<noscript>`, a hidden input's `value`, SVG `<style>`),
 *    and a face is matched on code points alone, not on the `font-family` that
 *    uses it, so a subset is charged when ANY face's range meets the page's text.
 *  - Source maps are excluded — browsers fetch them only with devtools open.
 *  - Only files inside `dist/` are walked.  A cross-origin `<script src>` is still
 *    sized over HTTP (see below), but its own imports are not followed.
 * ─────────────────────────────────────────────────────────────────────────────
 * UNITS — budgets gate on TRANSFER size, not bytes on disk.
 *
 * Every asset carries two numbers:
 *   - `rawSize`      bytes on disk (`null` for external assets, see below)
 *   - `transferSize` bytes on the wire — what a browser actually downloads
 *
 * `transferSize = min(rawSize, gzip -9)` for compressible content types
 * (.js .css .html .svg .json .xml .txt .webmanifest) and `rawSize` for everything
 * else — images, fonts and media are already compressed formats that hosts serve
 * as-is, and an unknown extension is treated as raw so the gate over-counts rather
 * than under-counts.  The `min()` is not cosmetic: gzip adds ~18-20 B of framing,
 * so a file below roughly 100 B gets LARGER compressed, and real CDNs apply a
 * compression min-length threshold for exactly that reason.
 *
 * gzip -9 is the reproducible reference encoding, not a worst case: it is the
 * SMALLEST gzip output, and a host on nginx defaults (level 1) ships measurably
 * more.  Budget headroom is what absorbs that spread.  brotli -11 is computed as
 * an informational figure only and never gates anything.
 *
 * Compression is decided per content type but budgets are grouped by category,
 * and the two do not line up: `.svg` lands in `images`, while `.json`, `.xml`,
 * `.txt` and `.webmanifest` land in `other`.  Those categories — and `total` —
 * are therefore mixed-unit.
 *
 * Each file is compressed independently, mirroring one HTTP response per chunk;
 * a page total is the sum of per-file transfer sizes, never the compressed size
 * of the concatenation.  Sizes are cached per absolute path, so a chunk shared by
 * ten pages is compressed once per run.
 *
 * External assets report the fetched `content-length` as `transferSize` and
 * `rawSize: null` — undici sends `accept-encoding` by default, so that figure is
 * usually already a transfer size and must not be echoed as a raw one.  The
 * fallback estimates used when a size cannot be determined are transfer-denominated
 * for the same reason.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ISLAND BUDGET POLICY — island JS is measured, and it counts against `script`.
 *
 * The `script` budget is sized for Svelte islands: a page that needs more takes an explicit per-page budget entry, so
 * the exception is visible in a diff.
 *
 * Per-page overrides are keyed on the real page path — with a configured `base`
 * that is `/<base>/...`, not `/...`, or the override falls through to the `/*`
 * default and passes for the wrong reason.
 *
 * (The runtime Lighthouse path also loads performance-budgets.json as
 * `collect.settings.budgets`, but the lhci config adds no `performance-budget`
 * assertion, so budgets are reported there, not gated.)
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { parse, type ImportSpecifier, type ImportType } from 'es-module-lexer/minimal';
import { existsSync, readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from 'fs';
import { JSDOM } from 'jsdom';
import { dirname, extname, join, relative, resolve } from 'path';
import * as path from 'path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'zlib';

import { servedPages } from '../served-pages.ts';
import {
  getPageBudget,
  getPageBudgets,
  type PageBudgetConfig,
} from './performance-budgets-parser.ts';

// The minimal build keeps v2's flat import records. With no `init()` awaited, `parse()` compiles the lexer's WASM
// synchronously on its first call in Node, which keeps the whole import walk SYNCHRONOUS — an async walk would force
// `await` through sizing, categorisation and reporting, and would make the pure graph functions far harder to
// unit-test. Never await `init()` here as well: a `parse()` before it resolves compiles a second time.

// =============================================================================
// CONSTANTS
// =============================================================================

// Table formatting constants
const TABLE_COLUMN_WIDTHS = {
  CATEGORY: 12,
  RAW: 11,
  TRANSFER: 11,
  BUDGET: 10,
  STATUS: 8,
} as const;

// Markers appended to a table cell whose number is not a plain measurement
const CELL_MARKERS = {
  /** The transfer total includes a fallback estimate for an unreachable asset */
  ESTIMATE: '~',
  /** The category contains external assets, whose size on disk is unknown */
  EXTERNAL: '*',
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

// Compression constants
const GZIP_LEVEL = 9; // The reproducible reference encoding budgets are denominated in
const BROTLI_QUALITY = 11; // Informational only — never used for violations

/**
 * Content types a host serves gzip-encoded. Everything else — images, fonts,
 * media — is an already-compressed format served as-is, and an unknown extension
 * is treated the same way so the gate over-counts rather than under-counts.
 */
const COMPRESSIBLE_EXTENSIONS = new Set([
  '.js',
  '.css',
  '.html',
  '.svg',
  '.json',
  '.xml',
  '.txt',
  '.webmanifest',
]);

/**
 * Conservative fallback TRANSFER estimates (in bytes) when HTTP size methods fail.
 *
 * These are denominated in the same unit as every other number the checker
 * reports. Text entries are the raw-size guess divided by the compression ratio
 * this stack measures (JS ~2.5x, CSS ~5x, SVG ~3x); already-compressed binaries
 * transfer at their raw size, so their estimates are unchanged.
 *
 * Each value is a rough p50 for its type and nothing more. It is a stand-in for a
 * measurement that could not be taken — an external asset whose HEAD/GET failed —
 * so it must never be the thing that decides pass or fail. That property is NOT a
 * property of these numbers: it cannot be, because the budgets they are compared
 * against are project-owned data that any project may change. It is enforced at
 * runtime instead, by `clampEstimatesToBudget`, which caps every estimate at the
 * budget of the category it lands in.
 *
 * Do not reason about these entries as "under budget" or "over budget". Which
 * side of a budget an extension falls on is an accident of which extensions
 * happen to carry a large guess, not a property of the category: `.svg` (3 KB)
 * and `.avif` `.ico` `.bmp` `.tiff` (via `.default`, 4 KB) share the `images`
 * budget with `.png` (100 KB); `.eot` and `.otf` share `fonts` with `.ttf`; and
 * `.webm` `.mov` `.mp3` `.wav` share `other` with `.mp4`. The concrete failure
 * the clamp removes: an external `hero.webp` that is genuinely 15 KB but
 * unreachable at build time (CDN blip, network-restricted CI) would otherwise fail
 * the gate at a fabricated 60 KB against a 40 KB budget, with no real payload behind
 * the number and nothing the author could do about it.
 *
 * What the clamp gives up, stated plainly: a genuinely huge unreachable asset —
 * a real 2 MB video — contributes only its category budget instead of the
 * 2000 KB guess, so a page carrying one can pass. That is the accepted trade. A
 * build-time checker cannot verify a cross-origin byte count, so the alternative
 * is a failure built on fiction, which is non-actionable; the `~` marker and the
 * table legend keep the uncertainty visible instead of pretending to a number.
 * Keep these values type-realistic anyway: below the clamp they are what a page
 * is charged, so together with real payload in the same category they still push
 * it over.
 */
const FALLBACK_TRANSFER_ESTIMATES = {
  '.js': 20 * BYTES_PER_KB, // ~50KB of typical library JS, gzipped
  '.css': 10 * BYTES_PER_KB, // ~50KB of typical framework CSS, gzipped
  '.png': 100 * BYTES_PER_KB, // 100KB for typical images
  '.jpg': 80 * BYTES_PER_KB, // 80KB for typical photos
  '.jpeg': 80 * BYTES_PER_KB, // 80KB for typical photos
  '.webp': 60 * BYTES_PER_KB, // 60KB for optimized images
  '.gif': 200 * BYTES_PER_KB, // 200KB for animated GIFs
  '.svg': 3 * BYTES_PER_KB, // ~10KB of typical SVG icon markup, gzipped
  '.woff': 30 * BYTES_PER_KB, // 30KB for font files
  '.woff2': 25 * BYTES_PER_KB, // 25KB for compressed fonts
  '.ttf': 40 * BYTES_PER_KB, // 40KB for TrueType fonts (never gzipped, per policy)
  '.mp4': 2000 * BYTES_PER_KB, // 2MB for short videos
  '.default': 4 * BYTES_PER_KB, // fallback for unknown types — assumed compressible text
} as const;

/**
 * The `<astro-island>` attributes that name a file the browser fetches to hydrate.
 *
 * `component-url` is always emitted. `renderer-url` only when the renderer
 * declares a client entrypoint, and `before-hydration-url` only when an
 * integration injects a before-hydration-stage script. @astrojs/svelte injects
 * none, so an absent attribute is the NORMAL case, never an error. The
 * remaining attributes (`uid`, `component-export`, `props`, `ssr`,
 * `client`, `opts`, `await-children`) carry no fetchable URL.
 */
const ISLAND_ENTRY_ATTRIBUTES = ['component-url', 'renderer-url', 'before-hydration-url'] as const;

/** Extensions whose contents are ES modules the import walk can lex */
const JAVASCRIPT_MODULE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);

/** Browsers fetch a source map only with devtools open, so it is never page weight */
const SOURCE_MAP_EXTENSION = '.map';

/**
 * Import types that make the browser fetch the target as part of loading the
 * importer — everything else is reached only after a dynamic `import()` runs.
 *
 * es-module-lexer's `ImportType` is a type-only union of numeric literals: static
 * `1`, dynamic `2`, `import.meta` `3`, then the phase variants static source `4`,
 * dynamic source `5`, static defer `6`, dynamic defer `7`. Each literal below is
 * checked against that union. The two static phase variants DEFER EVALUATION,
 * not the fetch, so they are eager here. Reading this set inverted flips the
 * eager/deferred split the report makes.
 */
const STATIC_IMPORT: ImportType = 1;
const IMPORT_META: ImportType = 3;
const STATIC_SOURCE_PHASE_IMPORT: ImportType = 4;
const STATIC_DEFER_PHASE_IMPORT: ImportType = 6;
const EAGER_IMPORT_TYPES: ReadonlySet<ImportType> = new Set([
  STATIC_IMPORT,
  STATIC_SOURCE_PHASE_IMPORT,
  STATIC_DEFER_PHASE_IMPORT,
]);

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

/**
 * The two sizes every local asset is measured in, plus the informational third.
 */
export interface AssetSizes {
  /** Bytes on disk */
  rawSize: number;
  /** Bytes on the wire — `min(rawSize, gzip -9)` when compressible, else `rawSize` */
  transferSize: number;
  /** brotli -11, informational only; `null` when the type is not compressed */
  brotliSize: number | null;
  /** Whether gzip actually won — false when the `min()` clamp kept the raw size */
  compressed: boolean;
}

/**
 * How the page reaches an asset. An asset reachable several ways records the
 * first route discovery took, so this reads as "how it was found", not "the only
 * way it is used".
 */
export type DiscoverySource =
  | 'html' // a markup reference: <script src>, <link>, media, srcset, data-*
  | 'css-url' // a url() or @import target inside a stylesheet
  | 'island' // an <astro-island> entry attribute
  | 'import-eager' // a static import in the JS graph — fetched with its importer
  | 'import-dynamic'; // reachable only after a dynamic import() runs

export interface AssetInfo {
  path: string;
  type: string;
  /** Bytes on disk, or `null` for an external asset whose disk size is unknowable */
  rawSize: number | null;
  transferSize: number;
  brotliSize: number | null;
  compressed: boolean;
  /** Whether `transferSize` is a fallback estimate rather than a measurement */
  estimated: boolean;
  /** Whether the asset is fetched from another origin */
  external: boolean;
  /** The route discovery took to this asset */
  discoveredVia: DiscoverySource;
}

/** Whether the browser fetches a JS file up front or only after a dynamic import */
export type ImportReach = 'eager' | 'dynamic';

/**
 * An import edge the walk could not follow. Reported rather than dropped: an
 * unresolvable specifier is payload the gate cannot see, and hiding it would make
 * the budget look tighter than it is.
 */
export interface UnresolvedImport {
  /** dist-relative path of the chunk holding the import */
  from: string;
  /** The specifier as written, or `null` for a computed expression */
  specifier: string | null;
  reason: 'computed' | 'bare' | 'external' | 'outside-dist' | 'missing' | 'parse-error';
}

/** The outcome of walking the static import graph from a set of JS entries */
export interface JsGraphWalk {
  /** Absolute path → whether the page fetches it eagerly or only on a dynamic path */
  reached: Map<string, ImportReach>;
  unresolved: UnresolvedImport[];
}

/** One `<astro-island>` element, as emitted by Astro's `generateHydrateScript` */
export interface IslandElement {
  /** Astro's per-island `uid`, or the element's ordinal when the attribute is absent */
  uid: string;
  /** The named export Astro hydrates, e.g. `Counter` */
  componentExport: string | null;
  /** The `client:*` directive — decides WHEN the browser fetches the entries below */
  client: string | null;
  /** Fetchable entry URLs by attribute; absent attributes are simply omitted */
  entryUrls: { attribute: string; url: string }[];
}

/**
 * One file an island needs, as it appears in the report
 *
 * Usually a JS chunk, but a chunk may import a non-JS target (a stylesheet, say),
 * and that is payload the island pulls in too.
 */
export interface IslandFile {
  /** Path relative to dist/ */
  file: string;
  reach: ImportReach;
  transferSize: number;
  /** Whether another island on the same page needs this file too */
  shared: boolean;
}

/** What one island costs the page */
export interface IslandPayload {
  uid: string;
  componentExport: string | null;
  client: string | null;
  /** dist-relative entry paths this island hydrates from */
  entries: string[];
  rawSize: number;
  transferSize: number;
  /** Fetched as soon as the island hydrates */
  eagerTransferSize: number;
  /** Fetched only once a dynamic import() inside the island's graph runs */
  dynamicTransferSize: number;
  files: IslandFile[];
}

/**
 * The page's import-graph payload, plus what each island on it costs.
 *
 * The two `walked*` figures are PAGE-WIDE, not island payload: the walk starts
 * from every entry the page fetches directly — `<script src>` chunks as well as
 * island entries — and the totals cover every file it reached, including a
 * non-JS import target such as a stylesheet. On a page carrying both an island
 * and a bundled `<script src>`, they are strictly larger than the islands.
 *
 * Per-island figures live on `islands[]` and are scoped to that island's own
 * entries. They OVERLAP when islands share a chunk (a Svelte page's framework
 * runtime is reached from every island on it), so they sum to neither each other
 * nor the page-wide numbers.
 */
export interface HydrationSummary {
  islandCount: number;
  /** Page-wide: everything the walk reaches without crossing a dynamic import() */
  walkedEagerTransferSize: number;
  /** Page-wide: everything reachable only after a dynamic import() runs */
  walkedDynamicTransferSize: number;
  islands: IslandPayload[];
  unresolvedImports: UnresolvedImport[];
}

/** Aggregated sizes for one budget category */
export interface CategoryTotals {
  /** Sum of the known raw sizes — external assets contribute nothing */
  rawSize: number;
  transferSize: number;
  brotliSize: number;
  count: number;
  estimatedCount: number;
  externalCount: number;
}

export interface PageAssets {
  html: AssetSizes;
  externalAssets: Record<AssetCategory, AssetInfo[]>;
  totals: CategoryTotals;
}

interface PageAnalysis {
  pagePath: string;
  htmlFile: string;
  assets: PageAssets;
  hydration: HydrationSummary;
  budget: PageBudgetConfig;
  violations: string[];
}

// =============================================================================
// UTILITY FUNCTIONS
// =============================================================================

/** `dist/`; in SSR mode, `main()` points it at the pages the built Worker serves. */
let DIST_PATH = resolve('./dist');

/**
 * Whether a reference points at another origin
 *
 * Matches the SCHEME, not a prefix: `http-proxy` and `https-proxy-agent` are
 * package names that merely begin with "http", and calling either external
 * mislabels it. Protocol-relative `//host/x.js` is external too.
 *
 * @param url - A URL from markup or CSS, or an ESM import specifier
 * @returns True when the reference is cross-origin
 */
function isExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) || url.startsWith('//');
}

/**
 * Validate and classify asset URLs into local or external types
 *
 * A relative URL resolves against the DIRECTORY holding the file that references
 * it, exactly as a browser resolves it — `url(logo.woff2)` inside
 * `_astro/index.css` means `_astro/logo.woff2`. Resolving against the referring
 * file itself would produce `_astro/index.css/logo.woff2`, which exists nowhere
 * and is silently skipped as a missing asset.
 *
 * @param url - The asset URL from HTML, CSS, or an import specifier
 * @param referrerFile - Absolute path of the FILE the URL was read from
 * @param distRoot - Directory the resolved path must stay inside
 * @returns Object with path/URL and type classification
 * @throws Error if local path escapes `distRoot` or is invalid
 */
function validateAndClassifyAssetUrl(
  url: string,
  referrerFile: string,
  distRoot: string = DIST_PATH,
): { path: string; isExternal: boolean } {
  // Handle external URLs
  if (isExternalUrl(url)) {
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
      join(distRoot, localRef.substring(1))
    : // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
      resolve(dirname(referrerFile), localRef);

  // Normalize the path to resolve any .. segments
  // Safe: Used for path validation to prevent directory traversal
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const normalizedPath = resolve(assetPath);
  // Safe: Resolving a known build output directory for comparison
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const normalizedDistPath = resolve(distRoot);

  // Ensure the resolved path is within the dist directory
  if (
    !normalizedPath.startsWith(normalizedDistPath + path.sep) &&
    normalizedPath !== normalizedDistPath
  ) {
    throw new Error(
      `Path traversal attempt detected for asset URL "${url}" from "${referrerFile}". ` +
        `Resolved path: ${normalizedPath}. ` +
        `Ensure the asset path is within the dist directory or use an absolute ("/") or relative path that does not escape dist/.`,
    );
  }

  return { path: normalizedPath, isExternal: false };
}

/**
 * Render an absolute path the way the report names files: relative to dist/, with
 * forward slashes on every platform.
 */
function toDistRelative(absolutePath: string, distRoot: string = DIST_PATH): string {
  return relative(distRoot, absolutePath).split(path.sep).join('/');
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
 * development and build tool outputs like bundle-report.html, etc.
 *
 * @returns Array of absolute paths to HTML files found in the dist directory
 */
function getHtmlFiles(): string[] {
  const htmlFiles: string[] = [];

  // Files to exclude from performance budget analysis
  const EXCLUDED_FILES = [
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

// Cache for asset file reads and compression to avoid duplicate I/O and CPU.
// Keyed by absolute path, so a chunk shared by ten pages is compressed once.
const assetCache = new Map<string, AssetSizes>();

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
    const fallbackSize = getFallbackTransferEstimate(url);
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
    const fallbackSize = getFallbackTransferEstimate(url);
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
 * Get fallback transfer estimate based on file extension
 *
 * @param url - The asset URL to estimate size for
 * @returns Conservative transfer-size estimate in bytes
 */
export function getFallbackTransferEstimate(url: string): number {
  const extension = extname(url).toLowerCase();
  return (
    FALLBACK_TRANSFER_ESTIMATES[extension as keyof typeof FALLBACK_TRANSFER_ESTIMATES] ||
    FALLBACK_TRANSFER_ESTIMATES['.default']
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
 * Whether a host would serve this content type gzip-encoded
 *
 * @param extension - Normalized file extension, including the leading dot
 * @returns True when the type is compressed on the wire
 */
export function isCompressible(extension: string): boolean {
  return COMPRESSIBLE_EXTENSIONS.has(extension.toLowerCase());
}

/**
 * Measure the transfer sizes of a compressible asset's bytes
 *
 * `min()` is load-bearing rather than defensive: gzip adds ~18-20 B of framing, so
 * a file below roughly 100 B comes out LARGER compressed. Hosts apply a
 * compression min-length threshold for the same reason, so clamping is both the
 * realistic model and what keeps `transferSize <= rawSize` true. brotli is clamped
 * the same way for consistency; it is informational and never gates anything.
 *
 * @param contents - The asset's bytes
 * @returns Raw, transfer and brotli sizes, and whether compression actually won
 */
export function measureCompressible(contents: Buffer): AssetSizes {
  const rawSize = contents.length;
  const gzipSize = gzipSync(contents, { level: GZIP_LEVEL }).length;
  const brotliSize = brotliCompressSync(contents, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY },
  }).length;

  return {
    rawSize,
    transferSize: Math.min(rawSize, gzipSize),
    brotliSize: Math.min(rawSize, brotliSize),
    compressed: gzipSize < rawSize,
  };
}

/**
 * Get asset sizes with caching to avoid duplicate file reads and compression
 *
 * The file's bytes are read ONLY when its content type is compressible —
 * otherwise a multi-MB video would be loaded into memory purely to not compress
 * it. Everything else is sized from `statSync` alone.
 *
 * @param assetPath - Absolute path to the asset file
 * @returns Asset sizes, or null if the file doesn't exist or can't be read
 */
function getAssetInfo(assetPath: string): AssetSizes | null {
  const cached = assetCache.get(assetPath);
  if (cached) return cached;

  try {
    const rawSize = statSync(assetPath).size;
    const sizes = isCompressible(extname(assetPath))
      ? measureCompressible(readFileSync(assetPath))
      : { rawSize, transferSize: rawSize, brotliSize: null, compressed: false };

    assetCache.set(assetPath, sizes);
    return sizes;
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
 * External assets report `rawSize: null`: the fetched `content-length` describes
 * what came over the wire (undici sends `accept-encoding` by default), so it is a
 * transfer size and must not be echoed as a size on disk.
 *
 * @param assetPath - Local file path or external URL
 * @param isExternal - Whether this is an external URL
 * @param discoveredVia - The route discovery took to this asset
 * @returns Promise resolving to asset info or null
 */
export async function getUnifiedAssetInfo(
  assetPath: string,
  isExternal: boolean,
  discoveredVia: DiscoverySource,
): Promise<AssetInfo | null> {
  const type = getAssetExtension(assetPath, isExternal);

  if (isExternal) {
    const { size, isEstimate } = await getExternalAssetSize(assetPath);
    return {
      path: assetPath,
      type,
      rawSize: null,
      transferSize: size,
      brotliSize: null,
      compressed: false,
      estimated: isEstimate,
      external: true,
      discoveredVia,
    };
  }

  const sizes = getAssetInfo(assetPath);
  if (!sizes) return null;

  return { path: assetPath, type, ...sizes, estimated: false, external: false, discoveredVia };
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

// =============================================================================
// FONT SUBSETS — `unicode-range`
// =============================================================================

/** An inclusive code-point interval */
type CodePointRange = readonly [number, number];

const MAX_CODE_POINT = 0x10ffff;

/** Elements whose text is never rendered as page text */
const NON_TEXT_ELEMENTS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE']);

/** One `unicode-range` token: `U+26`, `U+0-7F`, `U+4??` */
const UNICODE_RANGE_TOKEN = /^u\+([0-9a-f?]{1,6})(?:-([0-9a-f]{1,6}))?$/i;

/** An `@font-face` rule; its descriptors never nest braces */
const FONT_FACE_BLOCK = /@font-face\s*\{[^}]*\}/gi;

/** The `unicode-range` descriptor inside one `@font-face` block */
const UNICODE_RANGE_DESCRIPTOR = /(?:^|[{;\s])unicode-range\s*:\s*([^;}]+)/gi;

/**
 * Collect the code points of the text a page renders from its built HTML
 *
 * @param document - The page's parsed document
 * @returns Every code point of the page's text
 */
function collectTextCodePoints(document: Document): Set<number> {
  const codePoints = new Set<number>();
  const add = (text: string | null | undefined): void => {
    for (const char of text ?? '') codePoints.add(char.codePointAt(0)!);
  };
  const visit = (node: Node): void => {
    if (node.nodeType === node.TEXT_NODE) {
      add(node.nodeValue);
      return;
    }
    if (NON_TEXT_ELEMENTS.has(node.nodeName)) return;
    node.childNodes.forEach(visit);
  };

  visit(document.documentElement);
  document.querySelectorAll('input').forEach((input) => {
    add(input.getAttribute('value'));
    add(input.getAttribute('placeholder'));
  });
  document.querySelectorAll('textarea').forEach((el) => add(el.getAttribute('placeholder')));

  return codePoints;
}

/**
 * Parse a `unicode-range` descriptor value
 *
 * Accepts single points (`U+26`), ranges (`U+0-7F`) and trailing `?` wildcards
 * (`U+4??` is `U+400-4FF`). A value with any malformed token returns null: a
 * browser drops the whole declaration, and the face then covers every code point.
 *
 * @param value - The descriptor value, e.g. `U+0000-00FF, U+0131`
 * @returns The ranges, or null when the descriptor is invalid
 */
function parseUnicodeRange(value: string): CodePointRange[] | null {
  const ranges: CodePointRange[] = [];
  for (const token of value.split(',').map((t) => t.trim())) {
    const match = UNICODE_RANGE_TOKEN.exec(token);
    if (!match) return null;
    const [, start, end] = match;
    let low: number;
    let high: number;
    if (start!.includes('?')) {
      if (end !== undefined || !/^[0-9a-f]*\?+$/i.test(start!)) return null;
      low = parseInt(start!.replace(/\?/g, '0'), 16);
      high = parseInt(start!.replace(/\?/g, 'f'), 16);
    } else {
      low = parseInt(start!, 16);
      high = end === undefined ? low : parseInt(end, 16);
    }
    if (low > high || low > MAX_CODE_POINT) return null;
    ranges.push([low, Math.min(high, MAX_CODE_POINT)]);
  }
  return ranges;
}

/**
 * Whether a browser would fetch this `@font-face` block's files for the page
 *
 * @param block - One `@font-face { … }` rule
 * @param textCodePoints - Code points of the page's text
 * @returns False only when the face has a valid `unicode-range` that misses every code point
 */
function fontFaceIsFetched(block: string, textCodePoints: ReadonlySet<number>): boolean {
  const descriptors = block.replace(/\/\*[\s\S]*?\*\//g, '');
  // The last declaration of a descriptor wins, as in any CSS block.
  const value = [...descriptors.matchAll(UNICODE_RANGE_DESCRIPTOR)].at(-1)?.[1];
  if (value === undefined) return true;

  const ranges = parseUnicodeRange(value);
  if (ranges === null) return true;

  for (const codePoint of textCodePoints) {
    if (ranges.some(([low, high]) => codePoint >= low && codePoint <= high)) return true;
  }
  return false;
}

/**
 * Remove the `@font-face` blocks the page never fetches
 *
 * @param css - Raw CSS content
 * @param textCodePoints - Code points of the page's text
 * @returns The CSS without those blocks
 */
function dropUnfetchedFontFaces(css: string, textCodePoints: ReadonlySet<number>): string {
  return css.replace(FONT_FACE_BLOCK, (block) =>
    fontFaceIsFetched(block, textCodePoints) ? block : '',
  );
}

/**
 * Extract URLs from CSS content (for @import statements and url() functions)
 *
 * Parses CSS content to find asset references in @import rules and url() functions.
 * Handles both quoted and unquoted URLs, with and without url() wrapper for imports.
 *
 * An `@font-face` block whose `unicode-range` misses every code point of the
 * page's text is skipped, so its `src` files are not returned.
 *
 * @param css - Raw CSS content as a string
 * @param textCodePoints - Code points of the page's text
 * @returns Array of extracted URLs from the CSS
 *
 * @example
 * extractCssUrls("@import 'styles.css'; background: url('bg.png')", cps) → ["styles.css", "bg.png"]
 */
function extractCssUrls(css: string, textCodePoints: ReadonlySet<number>): string[] {
  const urls = new Set<string>();
  const cssContent = dropUnfetchedFontFaces(css, textCodePoints);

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
 * Whether a URL names something the browser actually goes and fetches
 *
 * Inline (`data:`), scripted (`javascript:`), handler (`mailto:`, `tel:`),
 * in-memory (`blob:`) and same-document (`#…`) references cost no extra request,
 * so they are not page weight.
 *
 * @param url - A raw attribute or specifier value
 * @returns The trimmed URL when it is fetchable, else null
 */
function toFetchableUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const value = url.trim();
  if (!value) return null;
  const lower = value.toLowerCase();
  if (
    lower.startsWith('data:') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('tel:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('about:') ||
    value.startsWith('#')
  ) {
    return null;
  }
  return value;
}

/**
 * Helper function to validate and add URLs to the collection
 */
function createUrlValidator(urls: Set<string>) {
  return (u: string | null | undefined) => {
    const value = toFetchableUrl(u);
    if (value !== null) urls.add(value);
  };
}

/**
 * Read every `<astro-island>` on the page and the entry URLs it hydrates from
 *
 * Only `component-url` is always present. A missing `renderer-url` or
 * `before-hydration-url` is the normal case for @astrojs/svelte: the
 * attribute is simply omitted from the island's entry list.
 *
 * @param document - The page's parsed document
 * @returns One descriptor per island, in document order
 */
export function extractIslands(document: Document): IslandElement[] {
  return Array.from(document.querySelectorAll('astro-island')).map((el, index) => {
    const entryUrls: { attribute: string; url: string }[] = [];

    for (const attribute of ISLAND_ENTRY_ATTRIBUTES) {
      const url = toFetchableUrl(el.getAttribute(attribute));
      if (url !== null) entryUrls.push({ attribute, url });
    }

    return {
      uid: el.getAttribute('uid') ?? `island-${index + 1}`,
      componentExport: el.getAttribute('component-export'),
      client: el.getAttribute('client'),
      entryUrls,
    };
  });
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
  textCodePoints: ReadonlySet<number>,
): void {
  // Inline CSS in <style> tags
  document.querySelectorAll('style').forEach((el) => {
    const css = el.textContent || '';
    if (css?.includes('url(') || css.includes('@import')) {
      extractCssUrls(css, textCodePoints).forEach(addUrl);
    }
  });

  // CSS in style attributes
  document.querySelectorAll('[style]').forEach((el) => {
    const css = el.getAttribute('style') ?? '';
    if (css) {
      extractCssUrls(css, textCodePoints).forEach(addUrl);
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
 * sub-functions for different asset categories. Island entry URLs are NOT here —
 * they are read separately by `extractIslands`, which keeps each entry attached
 * to the island that needs it so the report can attribute payload per island.
 *
 * @param document - The page's parsed document
 * @param textCodePoints - Code points of the page's text, for `unicode-range`
 * @returns Array of extracted asset URLs
 */
function extractAssetUrls(document: Document, textCodePoints: ReadonlySet<number>): string[] {
  const urls = new Set<string>();
  const addUrl = createUrlValidator(urls);

  // Extract assets from different HTML element types
  extractScriptAndLinkAssets(document, addUrl);
  extractImageAndMediaAssets(document, addUrl);
  extractEmbeddedContentAssets(document, addUrl);
  extractInlineCssAssets(document, addUrl, textCodePoints);
  extractDataAttributeAssets(document, addUrl);

  return Array.from(urls);
}

// =============================================================================
// JS IMPORT GRAPH
// =============================================================================

/** A chunk's lexed imports, or the reason it could not be lexed */
type LexedChunk = { imports: readonly ImportSpecifier[] } | { error: string };

// Lexing a chunk is pure with respect to its bytes, so the result is cached per
// absolute path: a runtime chunk shared by every page is read and parsed once per
// run, not once per page.
const chunkImportCache = new Map<string, LexedChunk>();

/** One followable edge out of a chunk */
interface ImportEdge {
  path: string;
  reach: ImportReach;
}

/**
 * Lex one emitted chunk, caching the result for the rest of the run
 *
 * @param file - Absolute path to a JS chunk
 * @returns Its import specifiers, or the failure that stopped it being read
 */
function lexChunk(file: string): LexedChunk {
  const cached = chunkImportCache.get(file);
  if (cached) return cached;

  let result: LexedChunk;
  try {
    result = { imports: parse(readFileSync(file, 'utf-8'), file)[0] };
  } catch (error: unknown) {
    result = { error: error instanceof Error ? error.message : 'Unknown error' };
  }

  chunkImportCache.set(file, result);
  return result;
}

/**
 * Resolve one import specifier to a local chunk the walk can follow
 *
 * @param specifier - One lexed import specifier
 * @param importer - Absolute path of the chunk holding it
 * @param distRoot - Directory every resolved path must stay inside
 * @returns The edge to follow, or why this specifier is not followable
 */
function resolveImportEdge(
  specifier: ImportSpecifier,
  importer: string,
  distRoot: string,
): ImportEdge | { unresolved: Omit<UnresolvedImport, 'from'> } | null {
  // `import.meta.url` is a property access, not a module request.
  if (specifier.t === IMPORT_META) return null;

  // A specifier built at runtime — `import('./' + name)` — has no static value.
  // This is the documented blind spot, not an error.
  if (specifier.n === undefined) return { unresolved: { specifier: null, reason: 'computed' } };

  const raw = specifier.n;
  const reach: ImportReach = EAGER_IMPORT_TYPES.has(specifier.t) ? 'eager' : 'dynamic';

  // Cross-origin first, through the same predicate the resolver uses: a
  // `https://…` specifier is external, not bare, and the walk cannot follow a
  // graph it has no files for. Emitted chunks contain neither.
  if (isExternalUrl(raw)) {
    return { unresolved: { specifier: raw, reason: 'external' } };
  }

  // A bare specifier means the chunk was not fully bundled; there is no file in
  // dist/ to size.
  if (!raw.startsWith('.') && !raw.startsWith('/')) {
    return { unresolved: { specifier: raw, reason: 'bare' } };
  }

  let resolved: { path: string; isExternal: boolean };
  try {
    resolved = validateAndClassifyAssetUrl(raw, importer, distRoot);
  } catch {
    return { unresolved: { specifier: raw, reason: 'outside-dist' } };
  }

  // Defensive: the two checks above already caught every external form.
  if (resolved.isExternal) return { unresolved: { specifier: raw, reason: 'external' } };

  // Source maps are fetched only with devtools open, so they are not page weight.
  if (extname(resolved.path).toLowerCase() === SOURCE_MAP_EXTENSION) return null;

  if (!existsSync(resolved.path)) return { unresolved: { specifier: raw, reason: 'missing' } };

  return { path: resolved.path, reach };
}

/**
 * Every followable edge out of one chunk
 *
 * @param file - Absolute path to a JS chunk
 * @param distRoot - Directory every resolved path must stay inside
 * @param unresolved - Accumulator for specifiers that could not be followed
 * @returns The edges to walk next
 */
function readImportEdges(
  file: string,
  distRoot: string,
  unresolved: UnresolvedImport[],
): ImportEdge[] {
  const lexed = lexChunk(file);
  const from = toDistRelative(file, distRoot);

  if ('error' in lexed) {
    unresolved.push({ from, specifier: null, reason: 'parse-error' });
    return [];
  }

  const edges: ImportEdge[] = [];
  for (const specifier of lexed.imports) {
    const edge = resolveImportEdge(specifier, file, distRoot);
    if (edge === null) continue;
    if ('unresolved' in edge) unresolved.push({ from, ...edge.unresolved });
    else edges.push(edge);
  }

  return edges;
}

/**
 * Walk the ESM import graph of emitted chunks from a set of entries
 *
 * Emitted chunks are ESM with relative specifiers (`import{x}from"./chunk.js"`),
 * so the whole graph is reachable from any entry the page fetches directly —
 * `<script src>` and `<astro-island>` entry attributes alike.
 *
 * The EAGER closure is walked to exhaustion before any dynamic edge, so a chunk
 * reachable both ways is recorded as eager, which is the conservative reading.
 * Anything past a dynamic `import()` is marked deferred, including its own static
 * imports: the browser fetches those only once the dynamic chunk loads.
 *
 * Termination: `reached` only ever grows and a file is expanded at most once, so
 * a cyclic chunk graph (`a.js` ⇄ `b.js`) terminates on the second visit.
 *
 * @param entries - Absolute paths of the JS files the page fetches directly
 * @param distRoot - Directory every resolved path must stay inside
 * @returns Every reachable file with how it is reached, plus unfollowable edges
 */
export function walkJsImportGraph(entries: string[], distRoot: string = DIST_PATH): JsGraphWalk {
  const reached = new Map<string, ImportReach>();
  const unresolved: UnresolvedImport[] = [];
  const deferredFrontier: string[] = [];

  const drain = (queue: string[], reach: ImportReach): void => {
    while (queue.length > 0) {
      const file = queue.shift()!;
      // The visited check: also what terminates a cycle.
      if (reached.has(file)) continue;
      reached.set(file, reach);

      // A non-JS file (a `.css` specifier, say) is still payload the page fetches,
      // so it is recorded and categorised by extension like any other asset — it
      // just has no ESM to lex.
      if (!JAVASCRIPT_MODULE_EXTENSIONS.has(extname(file).toLowerCase())) continue;

      for (const edge of readImportEdges(file, distRoot, unresolved)) {
        if (edge.reach === 'eager') queue.push(edge.path);
        else deferredFrontier.push(edge.path);
      }
    }
  };

  drain([...entries], 'eager');
  while (deferredFrontier.length > 0) {
    drain(deferredFrontier.splice(0, deferredFrontier.length), 'dynamic');
  }

  return { reached, unresolved };
}

// =============================================================================
// PAGE DISCOVERY
// =============================================================================

/** Mutable state threaded through one page's discovery */
interface DiscoveryState {
  /** Absolute paths (and external URLs) already sized, so nothing is counted twice */
  processed: Set<string>;
  /** CSS files already scanned for `url()` / `@import` — separate from `processed` */
  visitedCss: Set<string>;
  /** Every asset found so far, in discovery order */
  assets: AssetInfo[];
  /** Build output directory every resolved path must stay inside */
  distRoot: string;
  /** Code points of the page's text, which decide the `@font-face` files fetched */
  textCodePoints: ReadonlySet<number>;
}

/** One reference to follow: the URL, the file it was read from, and how it was found */
interface AssetReference {
  url: string;
  /** Absolute path of the file holding the reference — relative URLs resolve against its directory */
  referrer: string;
  source: DiscoverySource;
}

/** An asset reference already resolved to a path (or external URL) */
interface ResolvedReference {
  path: string;
  isExternal: boolean;
  source: DiscoverySource;
}

/**
 * Size one resolved asset, add it to the page, and follow it if it is CSS
 *
 * @param state - The page's discovery state
 * @param resolved - The asset's absolute path or external URL
 * @returns The asset's absolute path when it is a countable local file, else null
 */
async function addResolvedAsset(
  state: DiscoveryState,
  resolved: ResolvedReference,
): Promise<string | null> {
  const { path: assetPath, isExternal } = resolved;

  if (state.processed.has(assetPath)) return isExternal ? null : assetPath;

  const assetInfo = await getUnifiedAssetInfo(assetPath, isExternal, resolved.source);
  if (!assetInfo) return null;

  state.assets.push(assetInfo);
  state.processed.add(assetPath);

  // Follow imported stylesheets and their url() targets. `visitedCss` is a
  // SEPARATE set from `processed` on purpose: guarding recursion on the same set
  // that marks an asset counted makes the guard always true at the call site, and
  // no CSS url() reference is ever followed.
  if (!isExternal && extname(assetPath).toLowerCase() === '.css') {
    await extractCssAssets(assetPath, state);
  }

  return isExternal ? null : assetPath;
}

/**
 * Resolve one referenced URL, then size and follow it
 *
 * @param state - The page's discovery state
 * @param ref - The reference to resolve
 * @returns The asset's absolute path when it is a countable local file, else null
 */
async function recordAsset(state: DiscoveryState, ref: AssetReference): Promise<string | null> {
  let resolved: { path: string; isExternal: boolean };

  try {
    resolved = validateAndClassifyAssetUrl(ref.url, ref.referrer, state.distRoot);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.warn(
      `⚠️  Skipping invalid asset URL "${ref.url}" referenced from ${ref.referrer}: ${message}. ` +
        `Tip: ensure the URL is within dist/ or use http(s) for external assets.`,
    );
    return null;
  }

  return addResolvedAsset(state, { ...resolved, source: ref.source });
}

/**
 * Recursively extract assets from CSS files
 *
 * Follows `url()` targets and `@import` chains, so fonts and background images
 * that appear nowhere in the HTML are counted. A CSS cycle
 * (`a.css` → `b.css` → `a.css`) terminates on `visitedCss`.
 *
 * @param cssPath - Absolute path to the CSS file to process
 * @param state - The page's discovery state
 */
async function extractCssAssets(cssPath: string, state: DiscoveryState): Promise<void> {
  if (state.visitedCss.has(cssPath)) return;
  state.visitedCss.add(cssPath);

  let cssContent: string;
  try {
    cssContent = readFileSync(cssPath, 'utf-8');
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.warn(`⚠️  Could not read stylesheet ${cssPath}: ${message}`);
    return;
  }

  for (const url of extractCssUrls(cssContent, state.textCodePoints)) {
    const fetchable = toFetchableUrl(url);
    if (fetchable === null) continue;
    await recordAsset(state, { url: fetchable, referrer: cssPath, source: 'css-url' });
  }
}

/** What one page's discovery produced */
export interface PageDiscovery {
  assets: AssetInfo[];
  hydration: HydrationSummary;
}

/** The page being discovered, plus the state accumulating its assets */
interface PageContext {
  document: Document;
  /** Absolute path of the HTML file — the referrer for every markup URL */
  htmlFile: string;
  state: DiscoveryState;
}

/**
 * Record every `<astro-island>` entry and remember which island needs which file
 *
 * @param context - The page being discovered
 * @returns One entry-path list per island, aligned with the island descriptors
 */
async function recordIslandEntries(
  context: PageContext,
): Promise<{ island: IslandElement; entryPaths: string[] }[]> {
  const islands = extractIslands(context.document);
  const recorded: { island: IslandElement; entryPaths: string[] }[] = [];

  for (const island of islands) {
    const entryPaths: string[] = [];
    for (const entry of island.entryUrls) {
      const assetPath = await recordAsset(context.state, {
        url: entry.url,
        referrer: context.htmlFile,
        source: 'island',
      });
      if (assetPath !== null) entryPaths.push(assetPath);
    }
    recorded.push({ island, entryPaths });
  }

  return recorded;
}

/**
 * Record every `<script src>` and return the local JS among them
 *
 * @param context - The page being discovered
 * @returns Absolute paths of the local JS entries the page fetches directly
 */
async function recordScriptEntries(context: PageContext): Promise<string[]> {
  const entryPaths: string[] = [];

  for (const el of Array.from(context.document.querySelectorAll('script[src]'))) {
    const url = toFetchableUrl(el.getAttribute('src'));
    if (url === null) continue;

    const assetPath = await recordAsset(context.state, {
      url,
      referrer: context.htmlFile,
      source: 'html',
    });
    if (assetPath !== null && JAVASCRIPT_MODULE_EXTENSIONS.has(extname(assetPath).toLowerCase())) {
      entryPaths.push(assetPath);
    }
  }

  return entryPaths;
}

/**
 * Size everything the import walk reached that markup did not already cover
 *
 * @param state - The page's discovery state
 * @param walk - The result of walking the page's JS entries
 */
async function recordWalkedAssets(state: DiscoveryState, walk: JsGraphWalk): Promise<void> {
  for (const [assetPath, reach] of walk.reached) {
    // The walk already resolved and existence-checked every path, so these skip
    // URL resolution entirely — they are absolute file paths, not URLs.
    await addResolvedAsset(state, {
      path: assetPath,
      isExternal: false,
      source: reach === 'eager' ? 'import-eager' : 'import-dynamic',
    });
  }
}

/**
 * Attribute the walked payload to the island that pulls it in
 *
 * Islands that share a chunk each carry its full size, flagged `shared` — the
 * page downloads it once, but neither island works without it, so neither can be
 * credited with a smaller payload than it actually needs.
 *
 * @param recorded - Islands and their entry paths, from `recordIslandEntries`
 * @param sized - Every asset the page discovered, keyed by absolute path
 * @param distRoot - Build output directory the reported paths are relative to
 * @returns One payload summary per island, in document order
 */
function attributeIslandPayloads(
  recorded: { island: IslandElement; entryPaths: string[] }[],
  sized: Map<string, AssetInfo>,
  distRoot: string,
): IslandPayload[] {
  const walks = recorded.map((r) => walkJsImportGraph(r.entryPaths, distRoot));
  const timesNeeded = new Map<string, number>();
  for (const walk of walks) {
    for (const file of walk.reached.keys()) {
      timesNeeded.set(file, (timesNeeded.get(file) ?? 0) + 1);
    }
  }

  return recorded.map(({ island, entryPaths }, index) => {
    const payload: IslandPayload = {
      uid: island.uid,
      componentExport: island.componentExport,
      client: island.client,
      entries: entryPaths.map((entry) => toDistRelative(entry, distRoot)),
      rawSize: 0,
      transferSize: 0,
      eagerTransferSize: 0,
      dynamicTransferSize: 0,
      files: [],
    };

    for (const [file, reach] of walks[index]!.reached) {
      const asset = sized.get(file);
      if (!asset) continue;

      payload.rawSize += asset.rawSize ?? 0;
      payload.transferSize += asset.transferSize;
      if (reach === 'eager') payload.eagerTransferSize += asset.transferSize;
      else payload.dynamicTransferSize += asset.transferSize;
      payload.files.push({
        file: toDistRelative(file, distRoot),
        reach,
        transferSize: asset.transferSize,
        shared: (timesNeeded.get(file) ?? 0) > 1,
      });
    }

    return payload;
  });
}

/**
 * Discover every asset one page causes the browser to fetch
 *
 * Markup first, then island entries, then the transitive import graph of both —
 * deduplicated by absolute path throughout, so a chunk reached three ways is
 * sized once.
 *
 * @param htmlContent - Raw HTML content as a string
 * @param htmlFile - Absolute path to the HTML file (used for resolving relative paths)
 * @param distRoot - Build output directory every resolved path must stay inside
 * @returns The page's assets and its island payload breakdown
 */
export async function extractExternalAssets(
  htmlContent: string,
  htmlFile: string,
  distRoot: string = DIST_PATH,
): Promise<PageDiscovery> {
  const document = new JSDOM(htmlContent).window.document;
  const state: DiscoveryState = {
    processed: new Set(),
    visitedCss: new Set(),
    assets: [],
    distRoot,
    textCodePoints: collectTextCodePoints(document),
  };
  const context: PageContext = { document, htmlFile, state };

  // JS entries first: they are sized as ordinary markup/island references here,
  // and are also the roots the import walk starts from below.
  const scriptEntries = await recordScriptEntries(context);
  const islandEntries = await recordIslandEntries(context);

  for (const url of extractAssetUrls(document, state.textCodePoints)) {
    await recordAsset(state, { url, referrer: htmlFile, source: 'html' });
  }

  const entries = [...scriptEntries, ...islandEntries.flatMap((r) => r.entryPaths)];
  const walk = walkJsImportGraph(entries, distRoot);
  await recordWalkedAssets(state, walk);

  const sized = new Map(state.assets.filter((a) => !a.external).map((a) => [a.path, a]));

  // PAGE-WIDE totals: `entries` above includes `<script src>` chunks, so these
  // are the whole page's import-graph payload, not the islands' share of it.
  let walkedEagerTransferSize = 0;
  let walkedDynamicTransferSize = 0;
  for (const [file, reach] of walk.reached) {
    const asset = sized.get(file);
    if (!asset) continue;
    if (reach === 'eager') walkedEagerTransferSize += asset.transferSize;
    else walkedDynamicTransferSize += asset.transferSize;
  }

  return {
    assets: state.assets,
    hydration: {
      islandCount: islandEntries.length,
      walkedEagerTransferSize,
      walkedDynamicTransferSize,
      islands: attributeIslandPayloads(islandEntries, sized, distRoot),
      unresolvedImports: walk.unresolved,
    },
  };
}

/** A page's markup without the text of its `<style>` elements, and that text. */
export function withoutInlineStyles(html: string): { markup: string; css: string } {
  let css = '';
  const markup = html.replace(
    /(<style\b[^>]*>)([^]*?)(<\/style>)/gi,
    (_element, open: string, text: string, close: string) => {
      css += text;
      return open + close;
    },
  );
  return { markup, css };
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
 * Cap every fallback ESTIMATE at the budget of the category it lands in
 *
 * A fallback estimate is a stand-in for a measurement the checker could not take
 * (an external asset whose size could not be fetched). Left uncapped, a single
 * such asset can breach its category budget on its own — a failure with no real
 * payload behind it, non-actionable because the bytes are cross-origin and
 * unverifiable, and dependent on nothing but which extension happened to carry a
 * large guess. Capping at the category budget is the LARGEST value that cannot
 * breach alone, so it gives up the least possible while removing that class.
 *
 * Scope, precisely: one estimated asset cannot breach its own category.
 * It still consumes the whole category budget, so any measured asset in the same
 * category pushes the category over; it still counts toward `total`; and two
 * estimated assets in one category still breach it. Measured assets — every file
 * inside `dist/` — are never touched, only `estimated` ones.
 *
 * A category with no configured budget has nothing to clamp to and is left alone.
 *
 * @param categorized - Assets grouped by category
 * @param budget - The resolved budget for this page
 * @returns The same grouping with estimated assets capped
 */
export function clampEstimatesToBudget(
  categorized: Record<AssetCategory, AssetInfo[]>,
  budget: PageBudgetConfig,
): Record<AssetCategory, AssetInfo[]> {
  const clamped = {} as Record<AssetCategory, AssetInfo[]>;

  (Object.keys(categorized) as AssetCategory[]).forEach((category) => {
    const assets = categorized[category];
    const maxSize = getBudgetForCategory(budget, category)?.maxSize;

    clamped[category] =
      maxSize === undefined
        ? assets
        : assets.map((asset) =>
            asset.estimated && asset.transferSize > maxSize
              ? { ...asset, transferSize: maxSize }
              : asset,
          );
  });

  return clamped;
}

/**
 * Sum a set of assets into one category total
 *
 * External assets contribute nothing to `rawSize` — their size on disk is
 * unknowable — so a category holding any of them reports a partial raw figure,
 * which `externalCount` flags.
 *
 * @param assets - Assets belonging to one category
 * @returns Aggregated raw, transfer and brotli sizes plus provenance counts
 */
export function sumAssets(assets: AssetInfo[]): CategoryTotals {
  return assets.reduce<CategoryTotals>(
    (totals, asset) => ({
      rawSize: totals.rawSize + (asset.rawSize ?? 0),
      transferSize: totals.transferSize + asset.transferSize,
      brotliSize: totals.brotliSize + (asset.brotliSize ?? asset.transferSize),
      count: totals.count + 1,
      estimatedCount: totals.estimatedCount + (asset.estimated ? 1 : 0),
      externalCount: totals.externalCount + (asset.external ? 1 : 0),
    }),
    { rawSize: 0, transferSize: 0, brotliSize: 0, count: 0, estimatedCount: 0, externalCount: 0 },
  );
}

/**
 * Check a page's measured sizes against its budgets
 *
 * Budgets are compared against `transferSize` and nothing else. `rawSize` is
 * carried through the report for diagnosis — a category whose raw figure dwarfs
 * its transfer figure is compressing well — but it never decides pass or fail,
 * because it is not what a user downloads.
 *
 * Every budget the table prints is checked here, INCLUDING the document's own
 * `html` budget. The HTML document is page weight like any other byte on the
 * wire — it carries the inlined `astro-island` runtime and every scaffolded
 * page's markup — so a budget that was displayed but never enforced was a
 * status column that could print ❌ while the process exited 0.
 *
 * @param assets - The page's measured document and categorized assets
 * @param budget - The resolved budget for this page
 * @returns One human-readable message per breached budget; empty when compliant
 */
export function computeViolations(assets: PageAssets, budget: PageBudgetConfig): string[] {
  const violations: string[] = [];

  if (budget.totalSize && assets.totals.transferSize > budget.totalSize) {
    violations.push(
      `Total transfer size: ${formatBytes(assets.totals.transferSize)} > ${formatBytes(budget.totalSize)}`,
    );
  }

  if (budget.html?.maxSize && assets.html.transferSize > budget.html.maxSize) {
    violations.push(
      `html transfer size: ${formatBytes(assets.html.transferSize)} > ${formatBytes(budget.html.maxSize)}`,
    );
  }

  // Check category-specific budgets (external assets only)
  Object.entries(assets.externalAssets).forEach(([category, categoryAssets]) => {
    const categoryTransfer = sumAssets(categoryAssets).transferSize;
    const categoryBudget = getBudgetForCategory(budget, category);

    if (categoryBudget?.maxSize && categoryTransfer > categoryBudget.maxSize) {
      violations.push(
        `${category} transfer size: ${formatBytes(categoryTransfer)} > ${formatBytes(categoryBudget.maxSize)}`,
      );
    }
  });

  return violations;
}

/**
 * Analyze a single page for performance budget compliance
 *
 * Comprehensive analysis of a single HTML page including:
 * - HTML document raw and transfer sizes
 * - External asset extraction and categorization
 * - Budget retrieval and violation checking, in transfer units
 * - Performance metrics aggregation
 *
 * @param htmlFile - Absolute path to the HTML file to analyze
 * @returns Promise resolving to complete page analysis with assets, budgets, and violations
 */
async function analyzePage(htmlFile: string): Promise<PageAnalysis> {
  const pagePath = htmlFileToPagePath(htmlFile);
  const source = readFileSync(htmlFile, 'utf-8');
  const { markup, css } = withoutInlineStyles(source);
  const html = measureCompressible(Buffer.from(markup));

  // Resolved before sizing, because the clamp below needs it.
  const budget = getPageBudget(pagePath);

  // Discover everything the page fetches: markup, CSS url() chains, island
  // entries, and the transitive import graph of every JS entry.
  const { assets: discoveredAssets, hydration } = await extractExternalAssets(source, htmlFile);
  if (css !== '') {
    discoveredAssets.push({
      path: '<style>',
      type: '.css',
      ...measureCompressible(Buffer.from(css)),
      estimated: false,
      external: false,
      discoveredVia: 'html',
    });
  }
  // Cap fallback estimates here, before anything is summed, so the table, the
  // JSON report and the violations all report the same number.
  const categorizedAssets = clampEstimatesToBudget(categorizeAssets(discoveredAssets), budget);

  // Calculate totals — the document plus every asset it pulls in
  const assetTotals = sumAssets(Object.values(categorizedAssets).flat());
  const totals: CategoryTotals = {
    ...assetTotals,
    rawSize: assetTotals.rawSize + html.rawSize,
    transferSize: assetTotals.transferSize + html.transferSize,
    brotliSize: assetTotals.brotliSize + (html.brotliSize ?? html.transferSize),
    count: assetTotals.count + 1,
  };

  const assets: PageAssets = {
    html,
    externalAssets: categorizedAssets,
    totals,
  };

  return {
    pagePath,
    htmlFile,
    assets,
    hydration,
    budget,
    violations: computeViolations(assets, budget),
  };
}

// =============================================================================
// REPORT GENERATION
// =============================================================================

/** One asset as it appears in the JSON report — local paths relative to dist/ */
interface ReportedAsset extends Omit<AssetInfo, 'path'> {
  /** Path relative to dist/ for a local asset, or the absolute URL for an external one */
  file: string;
}

interface PerformanceBudgetReport {
  timestamp: string;
  /** What the numbers below mean — budgets are compared against `transferSize` only */
  units: {
    budgets: 'transferSize';
    transferSize: string;
    brotliSize: string;
  };
  summary: {
    totalPages: number;
    pagesWithViolations: number;
    totalViolations: number;
    combinedRawSize: number;
    combinedTransferSize: number;
  };
  pages: {
    pagePath: string;
    htmlFile: string;
    totals: CategoryTotals;
    violations: string[];
    assets: {
      html: AssetSizes;
      external: Record<string, CategoryTotals & { files: ReportedAsset[] }>;
    };
    /** Island payload attributed per island, plus the eager/deferred split */
    hydration: HydrationSummary;
    budget: PageBudgetConfig;
  }[];
}

/**
 * Convert an analyzed asset into its report form
 *
 * @param asset - The analyzed asset
 * @returns The same asset with a dist-relative (or external URL) `file` key
 */
function toReportedAsset(asset: AssetInfo): ReportedAsset {
  const { path: assetPath, ...rest } = asset;
  return {
    file: asset.external || !path.isAbsolute(assetPath) ? assetPath : toDistRelative(assetPath),
    ...rest,
  };
}

/**
 * Generate JSON report for CI artifacts
 *
 * Creates a structured JSON report containing performance budget analysis results
 * suitable for CI/CD integration, monitoring dashboards, and historical tracking.
 * Every asset carries both units, and the estimate/external flags that say how
 * trustworthy each number is.
 *
 * @param analyses - Array of page analysis results
 * @returns Structured report with summary statistics and detailed page data
 */
function generateReport(analyses: PageAnalysis[]): PerformanceBudgetReport {
  const totalViolations = analyses.reduce((sum, a) => sum + a.violations.length, 0);

  return {
    timestamp: new Date().toISOString(),
    units: {
      budgets: 'transferSize',
      transferSize: `min(rawSize, gzip -${GZIP_LEVEL}) for compressible types, rawSize otherwise`,
      brotliSize: `brotli -${BROTLI_QUALITY}, informational only`,
    },
    summary: {
      totalPages: analyses.length,
      pagesWithViolations: analyses.filter((a) => a.violations.length > 0).length,
      totalViolations,
      combinedRawSize: analyses.reduce((sum, a) => sum + a.assets.totals.rawSize, 0),
      combinedTransferSize: analyses.reduce((sum, a) => sum + a.assets.totals.transferSize, 0),
    },
    pages: analyses.map((analysis) => ({
      pagePath: analysis.pagePath,
      htmlFile: analysis.htmlFile,
      totals: analysis.assets.totals,
      violations: analysis.violations,
      assets: {
        html: analysis.assets.html,
        external: Object.fromEntries(
          Object.entries(analysis.assets.externalAssets).map(([category, assets]) => [
            category,
            { ...sumAssets(assets), files: assets.map(toReportedAsset) },
          ]),
        ),
      },
      hydration: analysis.hydration,
      budget: analysis.budget,
    })),
  };
}

// =============================================================================
// DISPLAY AND REPORTING HELPERS
// =============================================================================

/** One rendered table row: both units, the budget it is checked against, and provenance */
interface CategoryRow {
  name: string;
  totals: CategoryTotals;
  budget: { maxSize?: number } | undefined;
  /** The total row is checked against `totalSize` and never shows a "no budget" warning */
  isTotal: boolean;
  /** Whether the row's file count is meaningful (the document row is always one file) */
  showCount: boolean;
}

/** The document's own sizes, shaped like any other category so the table stays uniform */
function documentTotals(html: AssetSizes): CategoryTotals {
  return {
    rawSize: html.rawSize,
    transferSize: html.transferSize,
    brotliSize: html.brotliSize ?? html.transferSize,
    count: 1,
    estimatedCount: 0,
    externalCount: 0,
  };
}

/**
 * Prepare category data for table display
 */
function prepareCategoryData(analysis: PageAnalysis): CategoryRow[] {
  return [
    {
      name: 'Total Page',
      totals: analysis.assets.totals,
      budget: { maxSize: analysis.budget.totalSize },
      isTotal: true,
      showCount: false,
    },
    {
      name: 'HTML',
      totals: documentTotals(analysis.assets.html),
      budget: analysis.budget.html,
      isTotal: false,
      showCount: false,
    },
    ...Object.entries(analysis.assets.externalAssets).map(([category, assets]) => ({
      name: category,
      totals: sumAssets(assets),
      budget: getBudgetForCategory(analysis.budget, category),
      isTotal: false,
      showCount: true,
    })),
  ];
}

/**
 * Render one table row's cells
 *
 * The raw column is informational — the budgets gate on transfer size — so a
 * category whose raw figure is incomplete (external assets have no size on disk)
 * is marked rather than silently under-reported.
 */
function formatCategoryRow(row: CategoryRow): {
  category: string;
  raw: string;
  transfer: string;
  budget: string;
  status: string;
} {
  const { totals } = row;
  // Every asset in the row is external, so nothing contributed a size on disk.
  // An empty category still reports 0 B rather than "unknown".
  const rawUnknown = totals.count > 0 && totals.count === totals.externalCount;
  const rawText = !rawUnknown
    ? formatBytes(totals.rawSize) + (totals.externalCount > 0 ? CELL_MARKERS.EXTERNAL : '')
    : '—';
  const transferText =
    formatBytes(totals.transferSize) + (totals.estimatedCount > 0 ? CELL_MARKERS.ESTIMATE : '');

  const maxSize = row.budget?.maxSize;
  let status: string = STATUS_INDICATORS.SUCCESS;
  if (maxSize !== undefined && totals.transferSize > maxSize) {
    status = STATUS_INDICATORS.VIOLATION;
  } else if (maxSize === undefined && !row.isTotal) {
    status = STATUS_INDICATORS.NO_BUDGET;
  }

  return {
    category: row.name + (row.showCount && totals.count > 1 ? ` (${totals.count})` : ''),
    raw: rawText,
    transfer: transferText,
    budget: maxSize !== undefined ? formatBytes(maxSize) : '—',
    status,
  };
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

  // Table formatting — budgets are checked against the Transfer column
  const headers = ['Category', 'Raw', 'Transfer', 'Budget', 'Status'];
  const colWidths = [
    TABLE_COLUMN_WIDTHS.CATEGORY,
    TABLE_COLUMN_WIDTHS.RAW,
    TABLE_COLUMN_WIDTHS.TRANSFER,
    TABLE_COLUMN_WIDTHS.BUDGET,
    TABLE_COLUMN_WIDTHS.STATUS,
  ];
  const rule = (left: string, mid: string, right: string): string =>
    left + colWidths.map((w) => '─'.repeat(w)).join(mid) + right;

  // Header
  console.log(rule('┌', '┬', '┐'));
  console.log(`│${headers.map((h, i) => h.padEnd(colWidths[i]!)).join('│')}│`);
  console.log(rule('├', '┼', '┤'));

  // Table rows
  allCategories.forEach((row) => {
    const { category, raw, transfer, budget, status } = formatCategoryRow(row);
    const centeredStatus = status.padStart(Math.floor(colWidths[4]! / 2) + 1).padEnd(colWidths[4]!);
    console.log(
      `│${category.padEnd(colWidths[0]!)}│${raw.padStart(colWidths[1]!)}│${transfer.padStart(colWidths[2]!)}│${budget.padStart(colWidths[3]!)}│${centeredStatus}│`,
    );
  });

  console.log(rule('└', '┴', '┘'));
  displayTableLegend(analysis);
  displayHydrationBreakdown(analysis.hydration);

  // Show violations summary
  if (analysis.violations.length > 0) {
    console.log(`❌ ${analysis.violations.length} violation(s):`);
    analysis.violations.forEach((violation) => console.log(`   ${violation}`));
  }

  console.log('');
}

/**
 * Explain the table's markers and print the informational brotli figure
 *
 * Only the notes that apply to this page are printed, so a scaffold with no
 * external assets gets the brotli line and nothing else.
 */
function displayTableLegend(analysis: PageAnalysis): void {
  const { totals } = analysis.assets;

  console.log(
    `   Budgets gate on Transfer (gzip -${GZIP_LEVEL} for compressible types, raw otherwise).` +
      ` brotli -${BROTLI_QUALITY}: ${formatBytes(totals.brotliSize)} (informational)`,
  );
  if (totals.externalCount > 0) {
    console.log(
      `   ${CELL_MARKERS.EXTERNAL} raw size excludes ${totals.externalCount} external asset(s) — only their transfer size is knowable`,
    );
  }
  if (totals.estimatedCount > 0) {
    console.log(
      `   ${CELL_MARKERS.ESTIMATE} transfer size includes a fallback estimate for ${totals.estimatedCount} asset(s) whose size could not be fetched` +
        ` — each capped at its category budget, so the figure is a FLOOR, not a measurement`,
    );
  }
}

/**
 * Print the page's import-graph payload, what each island costs, and what the
 * walk could not follow
 *
 * The graph line is PAGE-WIDE — it covers `<script src>` chunks as well as
 * island entries — so it gets its own line rather than being presented as island
 * payload. Per-island figures below it overlap when islands share a chunk, so
 * they are shown as what each island needs rather than as a partition of
 * anything.
 */
function displayHydrationBreakdown(hydration: HydrationSummary): void {
  const { walkedEagerTransferSize, walkedDynamicTransferSize } = hydration;

  if (walkedEagerTransferSize > 0 || walkedDynamicTransferSize > 0) {
    console.log(
      `   Import graph (whole page): ${formatBytes(walkedEagerTransferSize)} eager` +
        ` + ${formatBytes(walkedDynamicTransferSize)} deferred`,
    );
  }

  if (hydration.islandCount > 0) {
    console.log(`   ${hydration.islandCount} island(s), each with everything it needs:`);
    hydration.islands.forEach((island) => {
      const name = island.componentExport ?? island.uid;
      const directive = island.client ? ` [client:${island.client}]` : '';
      const shared = island.files.filter((f) => f.shared).length;
      console.log(
        `     • ${name}${directive} ${formatBytes(island.transferSize)}` +
          ` across ${island.files.length} file(s)` +
          ` — eager ${formatBytes(island.eagerTransferSize)},` +
          ` deferred ${formatBytes(island.dynamicTransferSize)}` +
          (shared > 0 ? `, ${shared} shared with another island` : ''),
      );
    });
  }

  if (hydration.unresolvedImports.length > 0) {
    const reasons = new Map<string, number>();
    hydration.unresolvedImports.forEach((entry) => {
      reasons.set(entry.reason, (reasons.get(entry.reason) ?? 0) + 1);
    });
    const summary = Array.from(reasons)
      .map(([reason, count]) => `${count} ${reason}`)
      .join(', ');
    console.log(
      `   ⚠️  ${hydration.unresolvedImports.length} import(s) not followed (${summary})` +
        ` — payload behind them is NOT counted; see the JSON report`,
    );
  }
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

  const combinedRaw = analyses.reduce((sum, a) => sum + a.assets.totals.rawSize, 0);
  const combinedTransfer = analyses.reduce((sum, a) => sum + a.assets.totals.transferSize, 0);
  console.log(`   Combined raw size: ${formatBytes(combinedRaw)}`);
  console.log(`   Combined transfer size: ${formatBytes(combinedTransfer)}`);
}

/**
 * Name of the JSON report for a run at `now`
 *
 * The `page-weight-` prefix is the documented artifact name (`portfolio/rules/frontend/
 * performance.md`); the CI step uploads the whole `.performance` directory, so a
 * silent rename here would only surface as a broken doc and a reader who cannot
 * find the file.
 *
 * @param now - Run timestamp
 * @returns `page-weight-<ISO-8601 with : and . replaced by ->.json`
 */
export function buildReportFileName(now: Date): string {
  const timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, -5); // 2024-01-15T10-30-00
  return `page-weight-${timestamp}.json`;
}

/**
 * Save performance budget report to disk
 */
function savePerformanceBudgetReport(analyses: PageAnalysis[]): void {
  const report = generateReport(analyses);
  const reportDir = resolve('.performance');
  const reportPath = join(reportDir, buildReportFileName(new Date()));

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

  // Get all HTML files: `dist/`, or in SSR mode, which writes none, the pages the built Worker serves
  DIST_PATH = await servedPages();
  const htmlFiles = getHtmlFiles();
  if (htmlFiles.length === 0) {
    throw new Error(
      `No HTML files found in ${relative(process.cwd(), DIST_PATH)}. Please run 'pnpm build' first.`,
    );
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
