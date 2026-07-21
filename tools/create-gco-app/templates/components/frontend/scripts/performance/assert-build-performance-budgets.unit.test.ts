/**
 * Unit tests for the per-page performance budget checker's sizing layer.
 *
 * These assert RELATIONS and THRESHOLDS, never exact compressed byte counts:
 * zlib's output shifts by a few bytes across toolchain upgrades, and a test
 * pinned to `2992` would fail on a Node bump without anything being wrong.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  computeViolations,
  getFallbackTransferEstimate,
  getUnifiedAssetInfo,
  isCompressible,
  measureCompressible,
  sumAssets,
  type AssetInfo,
  type PageAssets,
} from './assert-build-performance-budgets.ts';
import { getPageBudget, type PageBudgetConfig } from './performance-budgets-parser.ts';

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

    const asset = await getUnifiedAssetInfo(cssPath, false);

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

    const asset = await getUnifiedAssetInfo(pngPath, false);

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

    const asset = await getUnifiedAssetInfo(notReadable, false);

    expect(asset).not.toBeNull();
    expect(asset!.transferSize).toBe(asset!.rawSize);
    expect(asset!.compressed).toBe(false);
  });

  it('serves a repeat lookup of the same path from the cache', async () => {
    // Compression cost must be O(total dist text bytes) once per run, not per
    // page — a chunk shared by ten pages is read and gzipped once. Rewriting the
    // file between calls proves the second lookup never went back to disk.
    const jsPath = writeFixture('chunk.js', REALISTIC_CSS);
    const first = await getUnifiedAssetInfo(jsPath, false);

    writeFileSync(jsPath, REALISTIC_CSS.repeat(3));
    const second = await getUnifiedAssetInfo(jsPath, false);

    expect(second!.rawSize).toBe(first!.rawSize);
    expect(second!.transferSize).toBe(first!.transferSize);
  });

  it('clamps a tiny compressible asset on disk to its raw size', async () => {
    const svgPath = writeFixture('spacer.svg', TINY_SVG);

    const asset = await getUnifiedAssetInfo(svgPath, false);

    expect(asset!.transferSize).toBe(asset!.rawSize);
    expect(asset!.compressed).toBe(false);
  });

  it('tolerates a missing file rather than failing the run', async () => {
    const asset = await getUnifiedAssetInfo(join(fixtureDir, 'never-emitted.js'), false);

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

    const asset = await getUnifiedAssetInfo('https://cdn.example.com/measured.js', true);

    expect(asset!.rawSize).toBeNull();
    expect(asset!.transferSize).toBe(4321);
    expect(asset!.external).toBe(true);
    expect(asset!.estimated).toBe(false);
    expect(asset!.brotliSize).toBeNull();
  });

  it('flags a fallback estimate when the size cannot be determined', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ENOTFOUND')));

    const url = 'https://cdn.example.com/unreachable.js';
    const asset = await getUnifiedAssetInfo(url, true);

    expect(asset!.rawSize).toBeNull();
    expect(asset!.estimated).toBe(true);
    expect(asset!.transferSize).toBe(getFallbackTransferEstimate(url));
  });
});

describe('getFallbackTransferEstimate()', () => {
  /**
   * The binding constraint: an estimate is what an UNMEASURABLE asset contributes,
   * so if it exceeds the budget of the category it lands in, that asset fails the
   * gate on its own with no real payload behind it. Read against the live budgets
   * file rather than hard-coded, so a re-baseline re-checks the invariant instead
   * of silently invalidating it.
   */
  const budget: PageBudgetConfig = getPageBudget('/');

  it.each([
    ['https://cdn.example.com/lib.js', 'javascript'],
    ['https://cdn.example.com/theme.css', 'css'],
    ['https://cdn.example.com/icon.svg', 'images'],
    ['https://cdn.example.com/thing.unknown', 'other'],
  ] as const)('estimates %s below its own %s budget', (url, category) => {
    const categoryBudget = budget[category]?.maxSize;

    expect(categoryBudget).toBeDefined();
    expect(getFallbackTransferEstimate(url)).toBeLessThan(categoryBudget!);
  });

  it('keeps binary estimates at their raw size, which is what they transfer at', () => {
    // Exact values, not relations: these are policy constants, and the point of
    // the assertion is that re-denominating one by accident is caught. Binaries
    // are exempt from the budget constraint above — a real 2MB video IS over
    // budget, and a fallback that said otherwise would hide it.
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

describe('sumAssets()', () => {
  const local = {
    path: '/dist/app.js',
    type: '.js',
    rawSize: 1000,
    transferSize: 400,
    brotliSize: 350,
    compressed: true,
    estimated: false,
    external: false,
  };
  const external = {
    path: 'https://cdn.example.com/lib.js',
    type: '.js',
    rawSize: null,
    transferSize: 200,
    brotliSize: null,
    compressed: false,
    estimated: true,
    external: true,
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
