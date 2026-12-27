/**
 * Unit tests for the per-page performance budget checker's sizing and discovery.
 *
 * Size assertions state RELATIONS and THRESHOLDS, never exact compressed byte
 * counts: zlib's output shifts by a few bytes across toolchain upgrades, and a
 * test pinned to `2992` would fail on a Node bump without anything being wrong.
 *
 * Discovery assertions are the opposite — they name exact files, because "which
 * files does this page fetch?" has one right answer, and the failures this layer
 * exists to prevent are all of the form "a file the browser fetches was never
 * counted". Every discovery fixture is a real `dist/` tree on disk: the walk
 * reads, lexes and stats real files, so nothing here can pass against a mock
 * that no longer resembles the build output.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { JSDOM } from 'jsdom';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  analyzePage,
  buildReportFileName,
  clampEstimatesToBudget,
  computeViolations,
  extractExternalAssets,
  extractIslands,
  getFallbackTransferEstimate,
  getUnifiedAssetInfo,
  isCompressible,
  measureCompressible,
  sumAssets,
  walkJsImportGraph,
  type AssetInfo,
  type PageAssets,
} from './assert-page-weight-budgets.ts';
import { type PageBudgetConfig } from './performance-budgets-parser.ts';

const KB = 1024;

/**
 * Compressible content big enough that gzip comfortably wins. Repetitive on
 * purpose — the assertions are about direction, not about a ratio.
 */
const REALISTIC_CSS = '.btn { color: rebeccapurple; padding: 0.5rem 1rem; }\n'.repeat(200);

/** Below gzip's ~18-20 B of framing, so compressing it makes it bigger */
const TINY_SVG = '<svg/>';
const TINY_JSON = '{"a":1}';

let fixtureDir: string;

/** Write a fixture file and return its absolute path */
function writeFixture(name: string, contents: string | Buffer): string {
  const filePath = join(fixtureDir, name);
  writeFileSync(filePath, contents);
  return filePath;
}

/**
 * Write a file into the fixture `dist/` tree, creating parent directories.
 * `fixtureDir` doubles as the dist root for every discovery test.
 */
function writeDist(relativePath: string, contents: string): string {
  const filePath = join(fixtureDir, relativePath);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, contents);
  return filePath;
}

/** Parse an HTML string the way the checker parses a built page */
function parseHtml(html: string): Document {
  return new JSDOM(html).window.document;
}

/** Absolute paths of the assets a discovery run found */
function pathsOf(assets: AssetInfo[]): string[] {
  return assets.map((asset) => asset.path);
}

beforeEach(() => {
  fixtureDir = mkdtempSync(join(tmpdir(), 'perf-budgets-'));
  // The checker warns on unreachable assets by design; keep the suite output clean.
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  rmSync(fixtureDir, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('isCompressible()', () => {
  it('routes every text content type a host serves gzipped to compression', () => {
    const compressible = ['.js', '.css', '.html', '.svg', '.json', '.xml', '.txt', '.webmanifest'];

    compressible.forEach((extension) => {
      expect(isCompressible(extension)).toBe(true);
    });
  });

  it('leaves already-compressed formats alone', () => {
    // Images, fonts and media are compressed containers already; re-encoding them
    // costs CPU and wins nothing, and `.woff2` is internally brotli to begin with.
    const binary = ['.png', '.jpg', '.webp', '.avif', '.ico', '.gif', '.woff', '.woff2', '.mp4'];

    binary.forEach((extension) => {
      expect(isCompressible(extension)).toBe(false);
    });
  });

  it('treats an unknown extension as uncompressed, so the gate over-counts', () => {
    expect(isCompressible('.wasm')).toBe(false);
    expect(isCompressible('')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(isCompressible('.JS')).toBe(true);
    expect(isCompressible('.WebManifest')).toBe(true);
  });
});

describe('measureCompressible()', () => {
  it('reports a transfer size below raw for realistic text', () => {
    const sizes = measureCompressible(Buffer.from(REALISTIC_CSS, 'utf-8'));

    expect(sizes.rawSize).toBe(Buffer.byteLength(REALISTIC_CSS, 'utf-8'));
    expect(sizes.transferSize).toBeLessThan(sizes.rawSize);
    expect(sizes.compressed).toBe(true);
    // brotli is the informational column and beats gzip on text of this size.
    // STRICTLY less: `<=` would also hold if brotli quietly became the gate unit,
    // so the strict comparison is what pins gzip as the denominator budgets use.
    expect(sizes.brotliSize).not.toBeNull();
    expect(sizes.brotliSize!).toBeLessThan(sizes.transferSize);
  });

  it.each([
    ['svg', TINY_SVG],
    ['json', TINY_JSON],
  ])('clamps a tiny %s file that gzip would expand', (_label, contents) => {
    const buffer = Buffer.from(contents, 'utf-8');

    // Precondition for the clamp being the thing under test: gzip's framing
    // really does exceed what it saves here.
    const unclamped = measureCompressible(Buffer.from(contents.repeat(80), 'utf-8'));
    expect(unclamped.transferSize).toBeLessThan(unclamped.rawSize);

    const sizes = measureCompressible(buffer);

    expect(sizes.rawSize).toBe(buffer.length);
    expect(sizes.transferSize).toBe(sizes.rawSize);
    expect(sizes.compressed).toBe(false);
    expect(sizes.brotliSize!).toBeLessThanOrEqual(sizes.rawSize);
  });

  it('never reports a transfer size above raw', () => {
    // The invariant the clamp exists to guarantee, swept across the size range
    // where gzip flips from a loss to a win.
    for (let length = 0; length <= 200; length += 7) {
      const sizes = measureCompressible(Buffer.from('<svg/>'.padEnd(length, ' '), 'utf-8'));
      expect(sizes.transferSize).toBeLessThanOrEqual(sizes.rawSize);
      expect(sizes.brotliSize!).toBeLessThanOrEqual(sizes.rawSize);
    }
  });
});

describe('getUnifiedAssetInfo() — local assets', () => {
  it('compresses a text asset and reports both units', async () => {
    const cssPath = writeFixture('styles.css', REALISTIC_CSS);

    const asset = await getUnifiedAssetInfo(cssPath, false, 'html');

    expect(asset).not.toBeNull();
    expect(asset!.type).toBe('.css');
    expect(asset!.rawSize).toBe(Buffer.byteLength(REALISTIC_CSS, 'utf-8'));
    expect(asset!.transferSize).toBeLessThan(asset!.rawSize!);
    expect(asset!.compressed).toBe(true);
    expect(asset!.external).toBe(false);
    expect(asset!.estimated).toBe(false);
  });

  it('leaves a binary asset at its size on disk', async () => {
    // Deliberately compressible BYTES behind an image extension: routing is by
    // content type, not by entropy, because that is what a host does.
    const pngPath = writeFixture('logo.png', Buffer.alloc(4 * KB, 0));

    const asset = await getUnifiedAssetInfo(pngPath, false, 'html');

    expect(asset!.rawSize).toBe(4 * KB);
    expect(asset!.transferSize).toBe(asset!.rawSize);
    expect(asset!.compressed).toBe(false);
    expect(asset!.brotliSize).toBeNull();
  });

  it('never reads the bytes of a non-compressible asset', async () => {
    // A directory is statable but NOT readable — `readFileSync` throws EISDIR —
    // so it discriminates the one thing an output assertion cannot see: whether
    // the bytes were touched at all. An unconditional read would be caught by
    // `getAssetInfo` and return null here. This is the multi-MB-video property:
    // sizing a binary must be a `statSync` and nothing more.
    //
    // A permissions-based fixture (chmod 000) would go vacuous when the suite
    // runs as root, which CI containers often do; EISDIR does not care who you
    // are. `vi.spyOn(fs, …)` is not an option either — an ESM module namespace
    // is not configurable, and a `vi.mock('fs')` wrapper reaches this test file
    // without reaching the module under test, so it would assert nothing.
    const notReadable = join(fixtureDir, 'trailer.mp4');
    mkdirSync(notReadable);

    const asset = await getUnifiedAssetInfo(notReadable, false, 'html');

    expect(asset).not.toBeNull();
    expect(asset!.transferSize).toBe(asset!.rawSize);
    expect(asset!.compressed).toBe(false);
  });

  it('serves a repeat lookup of the same path from the cache', async () => {
    // Compression cost must be O(total dist text bytes) once per run, not per
    // page — a chunk shared by ten pages is read and gzipped once. Rewriting the
    // file between calls proves the second lookup never went back to disk.
    const jsPath = writeFixture('chunk.js', REALISTIC_CSS);
    const first = await getUnifiedAssetInfo(jsPath, false, 'html');

    writeFileSync(jsPath, REALISTIC_CSS.repeat(3));
    const second = await getUnifiedAssetInfo(jsPath, false, 'html');

    expect(second!.rawSize).toBe(first!.rawSize);
    expect(second!.transferSize).toBe(first!.transferSize);
  });

  it('clamps a tiny compressible asset on disk to its raw size', async () => {
    const svgPath = writeFixture('spacer.svg', TINY_SVG);

    const asset = await getUnifiedAssetInfo(svgPath, false, 'html');

    expect(asset!.transferSize).toBe(asset!.rawSize);
    expect(asset!.compressed).toBe(false);
  });

  it('tolerates a missing file rather than failing the run', async () => {
    const asset = await getUnifiedAssetInfo(join(fixtureDir, 'never-emitted.js'), false, 'html');

    expect(asset).toBeNull();
  });
});

describe('getUnifiedAssetInfo() — external assets', () => {
  it('reports the fetched content-length as transfer size and no raw size', async () => {
    // The fetched figure is what came over the wire — undici sends
    // `accept-encoding` — so echoing it as a size on disk would be a lie.
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, headers: new Headers({ 'content-length': '4321' }) }),
    );

    const asset = await getUnifiedAssetInfo('https://cdn.example.com/measured.js', true, 'html');

    expect(asset!.rawSize).toBeNull();
    expect(asset!.transferSize).toBe(4321);
    expect(asset!.external).toBe(true);
    expect(asset!.estimated).toBe(false);
    expect(asset!.brotliSize).toBeNull();
  });

  it('flags a fallback estimate when the size cannot be determined', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ENOTFOUND')));

    const url = 'https://cdn.example.com/unreachable.js';
    const asset = await getUnifiedAssetInfo(url, true, 'html');

    expect(asset!.rawSize).toBeNull();
    expect(asset!.estimated).toBe(true);
    expect(asset!.transferSize).toBe(getFallbackTransferEstimate(url));
  });
});

describe('getFallbackTransferEstimate()', () => {
  /*
   * NOTE — deliberately no assertion here relating an estimate to a budget.
   *
   * `performance-budgets.json` is project-owned data: any project may set
   * `image: 150` for hero photos or `other: 2` for a lean page, and a shipped
   * template test that read the live file would then fail inside code the project
   * did not write. It would also break the documented one-file backout, because
   * `quality:local` runs `test:all` BEFORE `performance:page-weight`.
   *
   * The property those assertions were reaching for — an unmeasurable asset must
   * not fail the gate on a guess alone — is enforced structurally instead, by
   * `clampEstimatesToBudget`, and tested below against SYNTHETIC budgets. That
   * makes it true for every extension and every budget rather than for the
   * handful an `it.each` table happened to enumerate.
   */

  it('keeps binary estimates at their raw size, which is what they transfer at', () => {
    // Exact values, not relations: these are policy constants, and the point of
    // the assertion is that re-denominating one by accident is caught. There is
    // no budget relation to assert — the runtime clamp owns that property.
    const binaries: [string, number][] = [
      ['photo.png', 100 * KB],
      ['photo.jpg', 80 * KB],
      ['photo.jpeg', 80 * KB],
      ['photo.webp', 60 * KB],
      ['loop.gif', 200 * KB],
      ['text.woff', 30 * KB],
      ['text.woff2', 25 * KB],
      ['text.ttf', 40 * KB],
      ['clip.mp4', 2000 * KB],
    ];

    binaries.forEach(([file, expected]) => {
      expect(getFallbackTransferEstimate(`https://cdn.example.com/${file}`)).toBe(expected);
    });
  });

  it('falls back to the default estimate for an unknown extension', () => {
    expect(getFallbackTransferEstimate('https://cdn.example.com/thing.unknown')).toBe(
      getFallbackTransferEstimate('https://cdn.example.com/other.alsounknown'),
    );
  });
});

describe('clampEstimatesToBudget()', () => {
  /**
   * SYNTHETIC budgets on purpose — never `getPageBudget()`. `performance-budgets.json`
   * is project-owned data, so a shipped test that read it would fail whenever a
   * project changed its own budgets, and would break the one-file backout.
   */
  const CLAMP_BUDGET: PageBudgetConfig = {
    totalSize: 300 * KB,
    javascript: { maxSize: 25 * KB },
    css: { maxSize: 25 * KB },
    images: { maxSize: 40 * KB },
    fonts: { maxSize: 10 * KB },
    other: { maxSize: 5 * KB },
  };

  /** An external asset whose size could not be fetched, charged a fallback estimate */
  function estimated(path: string, type: string, transferSize: number): AssetInfo {
    return {
      path,
      type,
      rawSize: null,
      transferSize,
      brotliSize: null,
      compressed: false,
      estimated: true,
      external: true,
      discoveredVia: 'html',
    };
  }

  /** A real file on disk, measured — never an estimate */
  function measured(path: string, type: string, transferSize: number): AssetInfo {
    return {
      path,
      type,
      rawSize: transferSize,
      transferSize,
      brotliSize: transferSize,
      compressed: false,
      estimated: false,
      external: false,
      discoveredVia: 'html',
    };
  }

  function categorize(overrides: Partial<PageAssets['externalAssets']>) {
    return {
      javascript: [],
      css: [],
      images: [],
      fonts: [],
      other: [],
      ...overrides,
    };
  }

  it('caps an estimate at the budget of the category it lands in', () => {
    const clamped = clampEstimatesToBudget(
      categorize({ images: [estimated('https://cdn.example.com/hero.webp', '.webp', 60 * KB)] }),
      CLAMP_BUDGET,
    );

    expect(clamped.images[0]!.transferSize).toBe(40 * KB);
  });

  it('leaves an estimate that is already inside the budget untouched', () => {
    // The clamp caps; it must never inflate a small estimate up to the budget.
    const clamped = clampEstimatesToBudget(
      categorize({ images: [estimated('https://cdn.example.com/icon.svg', '.svg', 3 * KB)] }),
      CLAMP_BUDGET,
    );

    expect(clamped.images[0]!.transferSize).toBe(3 * KB);
  });

  it('never touches a MEASURED asset, however far over budget it is', () => {
    // The load-bearing assertion. Clamping measured bytes would cap every real
    // payload at its budget and make the gate incapable of ever failing.
    const clamped = clampEstimatesToBudget(
      categorize({ images: [measured('/dist/hero.png', '.png', 500 * KB)] }),
      CLAMP_BUDGET,
    );

    expect(clamped.images[0]!.transferSize).toBe(500 * KB);
  });

  it('leaves a category with no configured budget alone', () => {
    const clamped = clampEstimatesToBudget(
      categorize({ images: [estimated('https://cdn.example.com/hero.webp', '.webp', 60 * KB)] }),
      { totalSize: 300 * KB },
    );

    expect(clamped.images[0]!.transferSize).toBe(60 * KB);
  });

  it('caps every category independently, not just the first', () => {
    const clamped = clampEstimatesToBudget(
      categorize({
        images: [estimated('https://cdn.example.com/hero.png', '.png', 100 * KB)],
        fonts: [estimated('https://cdn.example.com/body.ttf', '.ttf', 40 * KB)],
        other: [estimated('https://cdn.example.com/clip.mp4', '.mp4', 2000 * KB)],
      }),
      CLAMP_BUDGET,
    );

    expect(clamped.images[0]!.transferSize).toBe(40 * KB);
    expect(clamped.fonts[0]!.transferSize).toBe(10 * KB);
    expect(clamped.other[0]!.transferSize).toBe(5 * KB);
  });

  /**
   * The WIRING, not the function: a clamp that is never called from `analyzePage`
   * is exactly as broken as one that does not exist, and every assertion above
   * would still pass.
   *
   * The expectation is DERIVED from whatever budget the project configured — a
   * `min()`, which holds for every possible budget — rather than asserting a
   * relation the project could falsify. That is what makes it safe to ship, and
   * it is the distinction the deleted `it.each` blocks got wrong.
   */
  it('is applied on the real analysis path, not only when called directly', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ENOTFOUND')));
    const url = 'https://cdn.example.com/hero.webp';
    const htmlFile = writeFixture(
      'index.html',
      `<html><body><img src="${url}" alt="hero" /></body></html>`,
    );

    const analysis = await analyzePage(htmlFile);
    const hero = analysis.assets.externalAssets.images[0];

    expect(hero, 'the external image was not discovered at all').toBeDefined();
    expect(hero!.estimated).toBe(true);

    const expected = Math.min(
      getFallbackTransferEstimate(url),
      analysis.budget.images?.maxSize ?? Number.POSITIVE_INFINITY,
    );
    expect(hero!.transferSize).toBe(expected);
    // The totals are summed from the CLAMPED assets, so the table, the report
    // and the violations cannot disagree about what the page weighs.
    expect(analysis.assets.totals.transferSize).toBe(analysis.assets.html.transferSize + expected);
  });

  it('counts the styles written into the page as CSS, not as HTML', async () => {
    const css = '.a{color:red}'.repeat(50);
    const page = (style: string) =>
      writeFixture('index.html', `<html><head><style>${style}</style></head><body></body></html>`);

    const plain = await analyzePage(page(''));
    const styled = await analyzePage(page(css));

    expect(plain.assets.externalAssets.css).toEqual([]);
    expect(styled.assets.html).toEqual(plain.assets.html);
    expect(styled.assets.externalAssets.css.map(({ rawSize }) => rawSize)).toEqual([css.length]);
    expect(styled.assets.totals.transferSize).toBeGreaterThan(plain.assets.totals.transferSize);
  });

  /**
   * The property the clamp exists for, stated end-to-end through the gate rather
   * than as a number: an asset the checker could not size cannot fail the page on
   * its own, but it consumes the whole category, so any real payload beside it
   * still does.
   */
  it('lets no single unmeasurable asset breach its category, while real payload beside it still does', () => {
    const hero = estimated('https://cdn.example.com/hero.webp', '.webp', 60 * KB);

    const aloneAssets: PageAssets = {
      html: { rawSize: 8 * KB, transferSize: 3 * KB, brotliSize: 2 * KB, compressed: true },
      externalAssets: clampEstimatesToBudget(categorize({ images: [hero] }), CLAMP_BUDGET),
      totals: {
        rawSize: 8 * KB,
        transferSize: 43 * KB,
        brotliSize: 43 * KB,
        count: 2,
        estimatedCount: 1,
        externalCount: 1,
      },
    };

    expect(computeViolations(aloneAssets, CLAMP_BUDGET)).toEqual([]);

    const withRealPayload: PageAssets = {
      ...aloneAssets,
      externalAssets: clampEstimatesToBudget(
        categorize({ images: [hero, measured('/dist/logo.png', '.png', 1 * KB)] }),
        CLAMP_BUDGET,
      ),
    };

    const violations = computeViolations(withRealPayload, CLAMP_BUDGET);

    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/^images transfer size:/);
  });
});

describe('buildReportFileName()', () => {
  it('names the report after the check, with a filesystem-safe timestamp', () => {
    // `portfolio/rules/frontend/performance.md` documents this path; the CI step uploads
    // the whole `.performance` directory, so a silent rename would surface only as
    // a stale doc and a reader who cannot find the file.
    expect(buildReportFileName(new Date('2026-07-21T17:39:46.123Z'))).toBe(
      'page-weight-2026-07-21T17-39-46.json',
    );
  });
});

describe('sumAssets()', () => {
  const local: AssetInfo = {
    path: '/dist/app.js',
    type: '.js',
    rawSize: 1000,
    transferSize: 400,
    brotliSize: 350,
    compressed: true,
    estimated: false,
    external: false,
    discoveredVia: 'html',
  };
  const external: AssetInfo = {
    path: 'https://cdn.example.com/lib.js',
    type: '.js',
    rawSize: null,
    transferSize: 200,
    brotliSize: null,
    compressed: false,
    estimated: true,
    external: true,
    discoveredVia: 'html',
  };

  it('sums both units and counts how trustworthy the total is', () => {
    const totals = sumAssets([local, external]);

    // The external asset has no size on disk, so it contributes to transfer only —
    // which is exactly why the raw column is marked when externalCount > 0.
    expect(totals.rawSize).toBe(1000);
    expect(totals.transferSize).toBe(600);
    expect(totals.count).toBe(2);
    expect(totals.externalCount).toBe(1);
    expect(totals.estimatedCount).toBe(1);
  });

  it('falls back to transfer size for assets with no brotli figure', () => {
    expect(sumAssets([local, external]).brotliSize).toBe(350 + 200);
  });

  it('returns zeroes for an empty category', () => {
    expect(sumAssets([])).toEqual({
      rawSize: 0,
      transferSize: 0,
      brotliSize: 0,
      count: 0,
      estimatedCount: 0,
      externalCount: 0,
    });
  });
});

describe('computeViolations()', () => {
  const BUDGET: PageBudgetConfig = {
    totalSize: 300 * KB,
    html: { maxSize: 30 * KB },
    javascript: { maxSize: 100 * KB },
    css: { maxSize: 100 * KB },
    images: { maxSize: 150 * KB },
    fonts: { maxSize: 30 * KB },
    other: { maxSize: 20 * KB },
  };

  /** A page whose one stylesheet carries the given sizes */
  function pageWithStylesheet(rawSize: number, transferSize: number): PageAssets {
    const stylesheet: AssetInfo = {
      path: '/dist/index.css',
      type: '.css',
      rawSize,
      transferSize,
      brotliSize: transferSize,
      compressed: true,
      estimated: false,
      external: false,
      discoveredVia: 'html',
    };

    return {
      html: { rawSize: 8 * KB, transferSize: 3 * KB, brotliSize: 2 * KB, compressed: true },
      externalAssets: { javascript: [], css: [stylesheet], images: [], fonts: [], other: [] },
      totals: {
        rawSize: rawSize + 8 * KB,
        transferSize: transferSize + 3 * KB,
        brotliSize: transferSize + 2 * KB,
        count: 2,
        estimatedCount: 0,
        externalCount: 0,
      },
    };
  }

  it('passes a page that is over budget raw but inside it on the wire', () => {
    // 400 KB on disk against a 300 KB total and a 100 KB stylesheet budget, but
    // 20 KB on the wire. This is the ONLY assertion that discriminates the gate
    // unit: comparing `rawSize` here yields two violations instead of none.
    const assets = pageWithStylesheet(400 * KB, 20 * KB);

    expect(assets.totals.rawSize).toBeGreaterThan(BUDGET.totalSize!);
    expect(assets.externalAssets.css[0]!.rawSize!).toBeGreaterThan(BUDGET.css!.maxSize);

    expect(computeViolations(assets, BUDGET)).toEqual([]);
  });

  it('fails a page whose transfer size breaches a category budget', () => {
    const violations = computeViolations(pageWithStylesheet(600 * KB, 120 * KB), BUDGET);

    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/^css transfer size:/);
  });

  it('fails a page whose transfer size breaches the total budget', () => {
    // Under every category budget, over the total — so the total is checked
    // against transfer too, not just the categories.
    const violations = computeViolations(pageWithStylesheet(900 * KB, 99 * KB), {
      ...BUDGET,
      totalSize: 50 * KB,
    });

    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/^Total transfer size:/);
  });

  it('fails a page whose HTML document breaches the document budget', () => {
    // The document is page weight like any other byte on the wire, and it is
    // the row that carries the inlined `astro-island` runtime. A `budget.html`
    // printed in the table but never checked lets the status column show a
    // breach while the process exits 0.
    const assets = pageWithStylesheet(10 * KB, 4 * KB);
    assets.html = {
      rawSize: 90 * KB,
      transferSize: 31 * KB,
      brotliSize: 24 * KB,
      compressed: true,
    };
    assets.totals = { ...assets.totals, transferSize: 35 * KB, rawSize: 100 * KB };

    // Preconditions: nothing else can produce a violation, so the assertion
    // below fails the moment the html check is dropped.
    expect(assets.totals.transferSize).toBeLessThan(BUDGET.totalSize!);
    expect(assets.externalAssets.css[0]!.transferSize).toBeLessThan(BUDGET.css!.maxSize);

    const violations = computeViolations(assets, BUDGET);

    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/^html transfer size:/);
  });

  it('passes an HTML document over budget raw but inside it on the wire', () => {
    // The other side of the html check, and the one that pins its UNIT: a 90 KB
    // document that gzips to 3 KB is inside a 30 KB budget. Comparing `rawSize`
    // here — the pre-transfer semantics — yields a violation instead of none.
    const assets = pageWithStylesheet(10 * KB, 4 * KB);
    assets.html = {
      rawSize: 90 * KB,
      transferSize: 3 * KB,
      brotliSize: 2 * KB,
      compressed: true,
    };

    expect(assets.html.rawSize).toBeGreaterThan(BUDGET.html!.maxSize);
    expect(assets.html.transferSize).toBeLessThan(BUDGET.html!.maxSize);
    expect(computeViolations(assets, BUDGET)).toEqual([]);
  });

  it('checks every category, not just javascript and css', () => {
    // Guards the loop's breadth: restricting it to the two categories the tests
    // above happen to exercise must not go unnoticed. One breach per remaining
    // category, each just over its own budget and all under the total.
    const overBudget = (path: string, type: string, transferSize: number): AssetInfo => ({
      path,
      type,
      rawSize: transferSize,
      transferSize,
      brotliSize: transferSize,
      compressed: false,
      estimated: false,
      external: false,
      discoveredVia: 'html',
    });

    const assets: PageAssets = {
      html: { rawSize: 8 * KB, transferSize: 3 * KB, brotliSize: 2 * KB, compressed: true },
      externalAssets: {
        javascript: [],
        css: [],
        images: [overBudget('/dist/hero.png', '.png', 151 * KB)],
        fonts: [overBudget('/dist/body.woff2', '.woff2', 31 * KB)],
        other: [overBudget('/dist/data.bin', '.bin', 21 * KB)],
      },
      totals: {
        rawSize: 206 * KB,
        transferSize: 206 * KB,
        brotliSize: 206 * KB,
        count: 4,
        estimatedCount: 0,
        externalCount: 0,
      },
    };

    // Precondition: the total is inside budget, so each violation below comes
    // from its own category rather than from the total check.
    expect(assets.totals.transferSize).toBeLessThan(BUDGET.totalSize!);

    const violations = computeViolations(assets, BUDGET);

    expect(violations).toHaveLength(3);
    expect(violations[0]).toMatch(/^images transfer size:/);
    expect(violations[1]).toMatch(/^fonts transfer size:/);
    expect(violations[2]).toMatch(/^other transfer size:/);
  });
});

describe('extractIslands()', () => {
  it('reads both entry attributes plus the island identity', () => {
    const islands = extractIslands(
      parseHtml(`<astro-island uid="Z2vHpBk" component-url="/_astro/index.CJ8b4Hrh.js"
        component-export="Counter" renderer-url="/_astro/client.svelte.DYUw0lLy.js"
        props="{&quot;label&quot;:[0,&quot;Count&quot;]}" ssr client="visible"
        opts="{&quot;name&quot;:&quot;Counter&quot;}" await-children></astro-island>`),
    );

    expect(islands).toHaveLength(1);
    expect(islands[0]!.uid).toBe('Z2vHpBk');
    expect(islands[0]!.componentExport).toBe('Counter');
    expect(islands[0]!.client).toBe('visible');
    // Both entries, each tagged with the attribute it came from. Dropping either
    // one silently un-counts a file the browser fetches to hydrate.
    expect(islands[0]!.entryUrls).toEqual([
      { attribute: 'component-url', url: '/_astro/index.CJ8b4Hrh.js' },
      { attribute: 'renderer-url', url: '/_astro/client.svelte.DYUw0lLy.js' },
    ]);
  });

  it('treats an absent renderer-url and before-hydration-url as the normal case', () => {
    // Astro emits `renderer-url` only when the renderer declares a client
    // entrypoint and `before-hydration-url` only when an integration injects one.
    // @astrojs/svelte does not, so this shape is what the
    // default scaffold actually ships — it must produce an island with one entry,
    // not an error and not a null hiding in the list.
    const islands = extractIslands(
      parseHtml('<astro-island uid="Z1" component-url="/_astro/only.js"></astro-island>'),
    );

    expect(islands[0]!.entryUrls).toEqual([{ attribute: 'component-url', url: '/_astro/only.js' }]);
    expect(islands[0]!.componentExport).toBeNull();
    expect(islands[0]!.client).toBeNull();
  });

  it('picks up before-hydration-url when an integration does inject one', () => {
    const islands = extractIslands(
      parseHtml(`<astro-island uid="Z1" component-url="/a.js"
        before-hydration-url="/hydrate.js"></astro-island>`),
    );

    expect(islands[0]!.entryUrls.map((e) => e.attribute)).toEqual([
      'component-url',
      'before-hydration-url',
    ]);
  });

  it('keeps every island on the page separate, in document order', () => {
    const islands = extractIslands(
      parseHtml(`<astro-island uid="A" component-url="/a.js" component-export="Alpha"></astro-island>
        <astro-island uid="B" component-url="/b.js" component-export="Beta"></astro-island>`),
    );

    expect(islands.map((i) => i.uid)).toEqual(['A', 'B']);
    expect(islands.map((i) => i.componentExport)).toEqual(['Alpha', 'Beta']);
  });

  it('falls back to an ordinal when Astro emitted no uid', () => {
    const islands = extractIslands(
      parseHtml(`<astro-island component-url="/a.js"></astro-island>
        <astro-island component-url="/b.js"></astro-island>`),
    );

    // Distinct labels matter: the report keys per-island payload on this.
    expect(islands.map((i) => i.uid)).toEqual(['island-1', 'island-2']);
  });

  it('skips an entry the browser never fetches over the network', () => {
    const islands = extractIslands(
      parseHtml(`<astro-island uid="Z1" component-url="data:text/javascript,void 0"
        renderer-url="/_astro/real.js"></astro-island>`),
    );

    // Inline `data:` payload costs no request; counting it as a file would look
    // for it on disk and quietly report nothing at all.
    expect(islands[0]!.entryUrls).toEqual([{ attribute: 'renderer-url', url: '/_astro/real.js' }]);
  });
});

describe('walkJsImportGraph()', () => {
  it('follows static imports transitively, not just one level', () => {
    // The whole point of the walk: an island entry is a few hundred bytes and
    // the framework runtime it imports is tens of KB.
    const entry = writeDist('_astro/entry.js', 'import "./mid.js";');
    const mid = writeDist('_astro/mid.js', 'import "./leaf.js";');
    const leaf = writeDist('_astro/leaf.js', 'export const x = 1;');

    const walk = walkJsImportGraph([entry], fixtureDir);

    expect([...walk.reached.keys()].sort()).toEqual([entry, leaf, mid].sort());
    expect(walk.unresolved).toEqual([]);
  });

  it('terminates on a cyclic chunk graph', () => {
    // Without a visited set this recurses forever and the test times out rather
    // than failing an assertion — which is exactly the regression to catch.
    const a = writeDist('_astro/a.js', 'import "./b.js";');
    const b = writeDist('_astro/b.js', 'import "./a.js";');

    const walk = walkJsImportGraph([a], fixtureDir);

    expect([...walk.reached.keys()].sort()).toEqual([a, b].sort());
  });

  it('visits a chunk shared by two entries exactly once', () => {
    const first = writeDist('_astro/first.js', 'import "./shared.js";');
    const second = writeDist('_astro/second.js', 'import "./shared.js";');
    const shared = writeDist('_astro/shared.js', 'export const s = 1;');

    const walk = walkJsImportGraph([first, second], fixtureDir);

    expect([...walk.reached.keys()].sort()).toEqual([first, second, shared].sort());
  });

  it('excludes a source map the chunk imports', () => {
    // The `.map` EXISTS on disk, so its absence from the walk proves the
    // extension check rather than a missing file.
    const entry = writeDist('_astro/entry.js', 'import "./entry.js.map";');
    writeDist('_astro/entry.js.map', '{"version":3}');

    const walk = walkJsImportGraph([entry], fixtureDir);

    expect([...walk.reached.keys()]).toEqual([entry]);
    // Not an unfollowable edge either — a source map is deliberately not payload.
    expect(walk.unresolved).toEqual([]);
  });

  it('strips a query string and hash from a specifier', () => {
    const entry = writeDist('_astro/entry.js', 'import "./chunk.js?v=1#frag";');
    const chunk = writeDist('_astro/chunk.js', 'export const c = 1;');

    const walk = walkJsImportGraph([entry], fixtureDir);

    // Without stripping, `chunk.js?v=1#frag` resolves to a path that exists
    // nowhere and the chunk is reported missing instead of counted.
    expect([...walk.reached.keys()].sort()).toEqual([chunk, entry].sort());
    expect(walk.unresolved).toEqual([]);
  });

  it('records a computed specifier instead of throwing on it', () => {
    const entry = writeDist('_astro/entry.js', 'const n = "./x.js"; import(n);');
    writeDist('_astro/x.js', 'export const x = 1;');

    const walk = walkJsImportGraph([entry], fixtureDir);

    // Unresolvable by construction — but reported, because payload the gate
    // cannot see must not look like payload that is not there.
    expect([...walk.reached.keys()]).toEqual([entry]);
    expect(walk.unresolved).toEqual([
      { from: '_astro/entry.js', specifier: null, reason: 'computed' },
    ]);
  });

  it('ignores import.meta rather than reporting it as unresolvable', () => {
    // `import.meta.url` is a property access, not a module request. It also has
    // an undefined specifier, so the ImportMeta check must come FIRST or every
    // chunk using it reports a phantom "computed" edge.
    const entry = writeDist('_astro/entry.js', 'export const u = import.meta.url;');

    const walk = walkJsImportGraph([entry], fixtureDir);

    expect([...walk.reached.keys()]).toEqual([entry]);
    expect(walk.unresolved).toEqual([]);
  });

  it('separates eager from deferred by import type', () => {
    // The provenance split the report is built on. If `EAGER_IMPORT_TYPES` is
    // read inverted, both of these flip and this is the assertion that says so.
    const entry = writeDist('_astro/entry.js', 'import "./eager.js"; import("./lazy.js");');
    const eager = writeDist('_astro/eager.js', 'export const e = 1;');
    const lazy = writeDist('_astro/lazy.js', 'export const l = 1;');

    const walk = walkJsImportGraph([entry], fixtureDir);

    expect(walk.reached.get(entry)).toBe('eager');
    expect(walk.reached.get(eager)).toBe('eager');
    expect(walk.reached.get(lazy)).toBe('dynamic');
  });

  it('treats a deferred chunk`s own static imports as deferred', () => {
    // A static import inside a lazily-loaded chunk is still fetched only when
    // that chunk loads, so the deferred classification has to propagate.
    const entry = writeDist('_astro/entry.js', 'import("./lazy.js");');
    const lazy = writeDist('_astro/lazy.js', 'import "./lazy-dep.js";');
    const lazyDep = writeDist('_astro/lazy-dep.js', 'export const d = 1;');

    const walk = walkJsImportGraph([entry], fixtureDir);

    expect(walk.reached.get(lazy)).toBe('dynamic');
    expect(walk.reached.get(lazyDep)).toBe('dynamic');
  });

  it('records a chunk reachable both ways as eager', () => {
    // The conservative reading: the page fetches it up front regardless of
    // whether the dynamic path ever runs.
    const entry = writeDist('_astro/entry.js', 'import "./shared.js"; import("./shared.js");');
    const shared = writeDist('_astro/shared.js', 'export const s = 1;');

    const walk = walkJsImportGraph([entry], fixtureDir);

    expect(walk.reached.get(shared)).toBe('eager');
  });

  it('counts a phase-variant static import as eager', () => {
    // `import defer` lexes as StaticDeferPhase (7 import types exist, not 3). It
    // defers EVALUATION, not the fetch, so it is eager page weight.
    const entry = writeDist('_astro/entry.js', 'import defer * as d from "./deferred.js";');
    const deferred = writeDist('_astro/deferred.js', 'export const d = 1;');

    const walk = walkJsImportGraph([entry], fixtureDir);

    expect(walk.reached.get(deferred)).toBe('eager');
  });

  it('records a chunk that is not valid ESM instead of aborting the run', () => {
    const entry = writeDist('_astro/entry.js', 'import "./broken.js";');
    const broken = writeDist('_astro/broken.js', 'const a = { ; import "./ghost.js"');
    writeDist('_astro/ghost.js', 'export const g = 1;');

    const walk = walkJsImportGraph([entry], fixtureDir);

    // The chunk itself is still counted — it is bytes the browser downloads —
    // but nothing behind it can be, and that is reported rather than assumed.
    expect([...walk.reached.keys()].sort()).toEqual([broken, entry].sort());
    expect(walk.unresolved).toEqual([
      { from: '_astro/broken.js', specifier: null, reason: 'parse-error' },
    ]);
  });

  it('counts a non-JS import target without lexing it', () => {
    // The CSS below contains text that lexes as a valid `import` statement. If
    // the walk parsed every reached file as a module, `ghost.js` would appear.
    const entry = writeDist('_astro/entry.js', 'import "./styles.css";');
    const styles = writeDist('_astro/styles.css', '.a{color:red} import "./ghost.js";');
    writeDist('_astro/ghost.js', 'export const g = 1;');

    const walk = walkJsImportGraph([entry], fixtureDir);

    expect([...walk.reached.keys()].sort()).toEqual([entry, styles].sort());
    expect(walk.unresolved).toEqual([]);
  });

  it.each([
    ['bare', 'import "svelte";', 'svelte'],
    // A package name that merely BEGINS with "http" is bare, not cross-origin.
    // Matching the prefix instead of the scheme mislabels the diagnostic row.
    ['bare', 'import "http-proxy";', 'http-proxy'],
    ['bare', 'import "https-proxy-agent";', 'https-proxy-agent'],
    ['external', 'import "https://cdn.example.com/lib.js";', 'https://cdn.example.com/lib.js'],
    ['external', 'import "http://cdn.example.com/lib.js";', 'http://cdn.example.com/lib.js'],
    ['external', 'import "//cdn.example.com/lib.js";', '//cdn.example.com/lib.js'],
    ['missing', 'import "./never-emitted.js";', './never-emitted.js'],
    ['outside-dist', 'import "../../etc/secrets.js";', '../../etc/secrets.js'],
  ])('reports a %s specifier it cannot follow', (reason, source, specifier) => {
    const entry = writeDist('_astro/entry.js', source);

    const walk = walkJsImportGraph([entry], fixtureDir);

    expect([...walk.reached.keys()]).toEqual([entry]);
    expect(walk.unresolved).toEqual([{ from: '_astro/entry.js', specifier, reason }]);
  });
});

describe('extractExternalAssets() — page discovery', () => {
  /** Discover the fixture page, with `fixtureDir` as the dist root */
  async function discover(htmlFile: string) {
    return extractExternalAssets(readFileSync(htmlFile, 'utf-8'), htmlFile, fixtureDir);
  }

  it('counts fonts and images reachable only through CSS url()', async () => {
    // The shipped checker once marked a stylesheet processed
    // BEFORE recursing into it, so the recursion`s first-line guard was always
    // true and no CSS url() reference was ever counted — `fonts` read 0 B on a
    // project whose CSS loads 19 woff2 files. That is why this
    // is a fixture.
    const html = writeDist(
      'index.html',
      '<html><head><link rel="stylesheet" href="/styles/main.css"></head><body></body></html>',
    );
    writeDist('styles/main.css', `@import "./fonts.css"; .hero{background:url(../img/hero.png)}`);
    const fonts = writeDist('styles/fonts.css', '@font-face{src:url(inter.woff2)}');
    const woff2 = writeDist('styles/inter.woff2', 'x'.repeat(2048));
    const hero = writeDist('img/hero.png', 'y'.repeat(1024));

    const { assets } = await discover(html);

    expect(pathsOf(assets)).toContain(woff2);
    expect(pathsOf(assets)).toContain(hero);
    // The imported stylesheet is payload in its own right, and the relative
    // url() targets resolve against the DIRECTORY of the file referencing them.
    expect(pathsOf(assets)).toContain(fonts);
    expect(assets.find((a) => a.path === woff2)!.discoveredVia).toBe('css-url');
  });

  it('terminates on a stylesheet cycle', async () => {
    const html = writeDist(
      'index.html',
      '<html><head><link rel="stylesheet" href="/a.css"></head></html>',
    );
    const a = writeDist('a.css', '@import "./b.css";');
    const b = writeDist('b.css', '@import "./a.css";');

    const { assets } = await discover(html);

    expect(pathsOf(assets).sort()).toEqual([a, b].sort());
  });

  it('counts a <script src> chunk`s transitive imports', async () => {
    const html = writeDist(
      'index.html',
      '<html><body><script type="module" src="/_astro/app.js"></script></body></html>',
    );
    const app = writeDist('_astro/app.js', 'import "./dep.js";');
    const dep = writeDist('_astro/dep.js', 'export const d = 1;');

    const { assets } = await discover(html);

    expect(pathsOf(assets).sort()).toEqual([app, dep].sort());
    expect(assets.find((a) => a.path === dep)!.discoveredVia).toBe('import-eager');
  });

  it('counts island JS and attributes it to the island that needs it', async () => {
    const html = writeDist(
      'index.html',
      `<html><body>
        <astro-island uid="Z1" component-url="/_astro/counter.js" component-export="Counter"
          renderer-url="/_astro/client.svelte.js" client="visible"></astro-island>
        <astro-island uid="Z2" component-url="/_astro/toggle.js" component-export="Toggle"
          renderer-url="/_astro/client.svelte.js" client="load"></astro-island>
      </body></html>`,
    );
    const counter = writeDist('_astro/counter.js', 'import "./runtime.js";');
    const toggle = writeDist('_astro/toggle.js', 'import "./runtime.js";');
    const renderer = writeDist('_astro/client.svelte.js', 'import "./runtime.js";');
    const runtime = writeDist('_astro/runtime.js', 'export const r = 1;'.repeat(200));

    const { assets, hydration } = await discover(html);

    // Every file, counted once, despite the renderer and runtime being reached
    // from both islands.
    expect(pathsOf(assets).sort()).toEqual([counter, renderer, runtime, toggle].sort());
    expect(hydration.islandCount).toBe(2);
    expect(hydration.islands.map((i) => i.componentExport)).toEqual(['Counter', 'Toggle']);
    expect(hydration.islands[0]!.client).toBe('visible');

    // Each island carries the full set it needs — neither works without the
    // renderer or the runtime — with the overlap flagged rather than silently
    // split. BOTH islands are asserted: two Svelte islands on one page share a
    // `renderer-url` by construction, and the second island is the one that goes
    // wrong when a shared entry is recorded for the first and then skipped as
    // already-processed for the second.
    const [first, second] = hydration.islands as [
      (typeof hydration.islands)[number],
      (typeof hydration.islands)[number],
    ];

    expect(first.entries).toEqual(['_astro/counter.js', '_astro/client.svelte.js']);
    expect(second.entries).toEqual(['_astro/toggle.js', '_astro/client.svelte.js']);

    expect(first.files.map((f) => f.file).sort()).toEqual([
      '_astro/client.svelte.js',
      '_astro/counter.js',
      '_astro/runtime.js',
    ]);
    expect(second.files.map((f) => f.file).sort()).toEqual([
      '_astro/client.svelte.js',
      '_astro/runtime.js',
      '_astro/toggle.js',
    ]);

    // The renderer and the runtime are needed by both, so both islands flag them
    // shared; each island's own component is its alone.
    const sharedOn = (island: typeof first, file: string): boolean =>
      island.files.find((f) => f.file === file)!.shared;
    expect(sharedOn(first, '_astro/client.svelte.js')).toBe(true);
    expect(sharedOn(second, '_astro/client.svelte.js')).toBe(true);
    expect(sharedOn(first, '_astro/runtime.js')).toBe(true);
    expect(sharedOn(second, '_astro/runtime.js')).toBe(true);
    expect(sharedOn(first, '_astro/counter.js')).toBe(false);
    expect(sharedOn(second, '_astro/toggle.js')).toBe(false);

    // Equal payload for equal islands — a second island silently losing the
    // shared renderer would under-report here while leaving the page total intact.
    expect(second.transferSize).toBe(first.transferSize);
    expect(first.transferSize).toBeGreaterThan(0);
    expect(assets.find((a) => a.path === counter)!.discoveredVia).toBe('island');
  });

  it('sizes a chunk once when markup and the import graph both reach it', async () => {
    // Dedupe across discovery routes: the same file is preloaded in markup, named
    // by an island, and imported by another chunk. Counting it three times would
    // inflate `javascript` by ~3x on any real page.
    const html = writeDist(
      'index.html',
      `<html><head><link rel="modulepreload" href="/_astro/runtime.js"></head><body>
        <astro-island uid="Z1" component-url="/_astro/counter.js"></astro-island>
      </body></html>`,
    );
    const counter = writeDist('_astro/counter.js', 'import "./runtime.js";');
    const runtime = writeDist('_astro/runtime.js', 'export const r = 1;');

    const { assets } = await discover(html);

    expect(pathsOf(assets).sort()).toEqual([counter, runtime].sort());
    expect(pathsOf(assets).filter((p) => p === runtime)).toHaveLength(1);
  });

  it('splits the walked payload into eager and deferred', async () => {
    const html = writeDist(
      'index.html',
      '<html><body><astro-island uid="Z1" component-url="/_astro/counter.js"></astro-island></body></html>',
    );
    writeDist('_astro/counter.js', 'import "./eager.js"; import("./lazy.js");');
    const eager = writeDist('_astro/eager.js', 'export const e = 1;'.repeat(100));
    const lazy = writeDist('_astro/lazy.js', 'export const l = 1;'.repeat(400));

    const { assets, hydration } = await discover(html);

    const sizeOf = (p: string): number => assets.find((a) => a.path === p)!.transferSize;
    expect(hydration.walkedDynamicTransferSize).toBe(sizeOf(lazy));
    expect(hydration.walkedEagerTransferSize).toBeGreaterThanOrEqual(sizeOf(eager));
    // Both are counted — a user who triggers the dynamic path downloads it.
    expect(hydration.walkedEagerTransferSize + hydration.walkedDynamicTransferSize).toBe(
      assets.reduce((sum, a) => sum + a.transferSize, 0),
    );
    expect(assets.find((a) => a.path === lazy)!.discoveredVia).toBe('import-dynamic');
  });

  it('keeps the page-wide walk total separate from island payload', async () => {
    // A page with BOTH a bundled `<script src>` and an island. The walk roots
    // include the script, so `walked*` is page-wide — reporting it as island
    // payload would charge the island for bytes it does not load.
    const html = writeDist(
      'index.html',
      `<html><head><script type="module" src="/_astro/app.js"></script></head><body>
        <astro-island uid="Z1" component-url="/_astro/counter.js" component-export="Counter"></astro-island>
      </body></html>`,
    );
    const app = writeDist('_astro/app.js', 'import "./app-dep.js";');
    const appDep = writeDist('_astro/app-dep.js', 'export const a = 1;'.repeat(300));
    const counter = writeDist('_astro/counter.js', 'export const c = 1;'.repeat(50));

    const { assets, hydration } = await discover(html);

    const sizeOf = (p: string): number => assets.find((a) => a.path === p)!.transferSize;
    const scriptBytes = sizeOf(app) + sizeOf(appDep);

    // Page-wide: script chunks included.
    expect(hydration.walkedEagerTransferSize).toBe(scriptBytes + sizeOf(counter));
    expect(hydration.walkedDynamicTransferSize).toBe(0);

    // Island-scoped: only what the island itself pulls in.
    const island = hydration.islands[0]!;
    expect(island.files.map((f) => f.file)).toEqual(['_astro/counter.js']);
    expect(island.transferSize).toBe(sizeOf(counter));
    expect(island.eagerTransferSize).toBe(sizeOf(counter));

    // The two scopes are genuinely different numbers here — which is the whole
    // reason the page-wide figure must not be printed as island payload.
    expect(hydration.walkedEagerTransferSize).toBeGreaterThan(island.transferSize);
  });

  it('follows url() inside a stylesheet reached through the import graph', async () => {
    // The one discovery route that chains: markup -> JS entry -> import graph ->
    // stylesheet -> url() target. A chunk importing its own CSS is ordinary
    // bundler output, and the font behind it is real payload.
    const html = writeDist(
      'index.html',
      '<html><body><script type="module" src="/_astro/app.js"></script></body></html>',
    );
    const app = writeDist('_astro/app.js', 'import "./styles.css";');
    const styles = writeDist('_astro/styles.css', '@font-face{src:url(inter.woff2)}');
    const woff2 = writeDist('_astro/inter.woff2', 'x'.repeat(2048));

    const { assets } = await discover(html);

    expect(pathsOf(assets).sort()).toEqual([app, woff2, styles].sort());
    // The stylesheet arrives through the graph; the font through its url().
    expect(assets.find((a) => a.path === styles)!.discoveredVia).toBe('import-eager');
    expect(assets.find((a) => a.path === woff2)!.discoveredVia).toBe('css-url');
  });

  it('tolerates an island entry that was never emitted', async () => {
    // The checker skips missing files by design; an island pointing at one must
    // not take the run down with it.
    const html = writeDist(
      'index.html',
      '<html><body><astro-island uid="Z1" component-url="/_astro/gone.js"></astro-island></body></html>',
    );

    const { assets, hydration } = await discover(html);

    expect(assets).toEqual([]);
    expect(hydration.islands[0]!.files).toEqual([]);
    expect(hydration.islands[0]!.transferSize).toBe(0);
  });
});

describe('extractExternalAssets() — @font-face unicode-range', () => {
  // A browser fetches an @font-face file only when the face's unicode-range (or
  // its absence, meaning every code point) meets a code point of the page's text.
  // A product self-hosting several subsets per family must be charged for the
  // ones its page loads, not for all of them (galanov-and-co/gco-devkit#889).
  const LATIN = 'U+0000-00FF, U+0131, U+0152-0153, U+2000-206F';
  const CYRILLIC = 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116';

  /** A page with `text` in its body, linking `/fonts.css` */
  function page(text: string): string {
    return writeDist(
      'index.html',
      `<html><head><link rel="stylesheet" href="/fonts.css"></head><body><p>${text}</p></body></html>`,
    );
  }

  /** Discover the fixture page and return the woff2 files it is charged for */
  async function chargedFonts(htmlFile: string): Promise<string[]> {
    const { assets } = await extractExternalAssets(
      readFileSync(htmlFile, 'utf-8'),
      htmlFile,
      fixtureDir,
    );
    return pathsOf(assets)
      .filter((p) => p.endsWith('.woff2'))
      .sort();
  }

  /** A two-subset face: one file per script, each behind its unicode-range */
  function twoSubsetFace(): { latin: string; cyrillic: string } {
    writeDist(
      'fonts.css',
      `@font-face{font-family:Literata;src:url(/literata-latin.woff2) format("woff2");unicode-range:${LATIN}}` +
        `@font-face{font-family:Literata;src:url(/literata-cyrillic.woff2) format("woff2");unicode-range:${CYRILLIC}}`,
    );
    return {
      latin: writeDist('literata-latin.woff2', 'l'.repeat(2048)),
      cyrillic: writeDist('literata-cyrillic.woff2', 'c'.repeat(1024)),
    };
  }

  it('charges a Latin-only page the Latin file alone', async () => {
    const { latin } = twoSubsetFace();

    expect(await chargedFonts(page('Once upon a time — a lantern.'))).toEqual([latin]);
  });

  it('charges a page with one Cyrillic letter both files', async () => {
    const { latin, cyrillic } = twoSubsetFace();

    expect(await chargedFonts(page('Once upon a time: Ж'))).toEqual([cyrillic, latin].sort());
  });

  it('reads the range from an inline <style>, not only from a linked stylesheet', async () => {
    writeDist('literata-latin.woff2', 'l'.repeat(2048));
    const cyrillic = writeDist('literata-cyrillic.woff2', 'c'.repeat(1024));
    const html = writeDist(
      'index.html',
      `<html><head><style>` +
        `@font-face{src:url(/literata-latin.woff2);unicode-range:${LATIN}}` +
        `@font-face{src:url(/literata-cyrillic.woff2);unicode-range:${CYRILLIC}}` +
        `</style></head><body>Сказка</body></html>`,
    );

    expect(await chargedFonts(html)).toEqual([cyrillic]);
  });

  it('always charges a face without unicode-range', async () => {
    writeDist('fonts.css', '@font-face{font-family:Inter;src:url(/inter.woff2)}');
    const inter = writeDist('inter.woff2', 'i'.repeat(2048));

    expect(await chargedFonts(page('Ж'))).toEqual([inter]);
  });

  it('always charges a face whose unicode-range a browser would drop as invalid', async () => {
    writeDist(
      'fonts.css',
      '@font-face{font-family:Inter;src:url(/inter.woff2);unicode-range:U+0400-zz}',
    );
    const inter = writeDist('inter.woff2', 'i'.repeat(2048));

    expect(await chargedFonts(page('Hello'))).toEqual([inter]);
  });

  it('expands a ? wildcard to the range it stands for', async () => {
    // `U+4??` is U+0400-04FF: Cyrillic, and nothing of ASCII.
    writeDist(
      'fonts.css',
      '@font-face{font-family:Literata;src:url(/wild.woff2);unicode-range:u+4??}',
    );
    const wild = writeDist('wild.woff2', 'w'.repeat(1024));

    expect(await chargedFonts(page('Hello'))).toEqual([]);
    expect(await chargedFonts(page('Hello, Ӂ'))).toEqual([wild]);
  });

  it('ignores the text of scripts and styles', async () => {
    const { latin } = twoSubsetFace();
    const html = writeDist(
      'index.html',
      '<html><head><link rel="stylesheet" href="/fonts.css"></head>' +
        '<body>Hello<script>const greeting = "Привет";</script></body></html>',
    );

    expect(await chargedFonts(html)).toEqual([latin]);
  });
});
