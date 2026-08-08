/**
 * The string-coverage sweep's EXTRACTION, against a hand-built `dist/` tree.
 *
 * Built by hand rather than by `astro build` so that surfaces which do NOT
 * exist in today's template — a hidden subtree, a `<template>`, an unclassified
 * `<meta>`, an SVG `alt` — can still be constructed and observed. The day-zero
 * shape is covered end-to-end by the acceptance suite and by `quality:local`,
 * which runs this sweep against a real build.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { scanPseudoDocuments, UNKEYED_META } from './string-coverage-scan.ts';
import type { AllowlistEntry } from './string-coverage.ts';

const TAG = 'en-XA';
const SOLE_FRONTEND = '/';
const created: string[] = [];

afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function makeDist(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'gco-strcov-'));
  created.push(root);
  const dist = path.join(root, 'dist');
  for (const [file, content] of Object.entries(files)) {
    const absolute = path.join(dist, file);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content, 'utf-8');
  }
  return dist;
}

async function scan(files: Record<string, string>, allowlist: readonly AllowlistEntry[] = []) {
  return scanPseudoDocuments({
    distDir: await makeDist(files),
    pseudoTag: TAG,
    basePath: SOLE_FRONTEND,
    allowlist,
  });
}

/** `<attribute>=<value>` for every locus, so a case reads as a set. */
function pairs(loci: readonly { attribute: string; value: string }[]): string[] {
  return loci.map((entry) => `${entry.attribute}=${entry.value}`).sort();
}

const page = (head: string, body: string): string =>
  `<!doctype html><html lang="en-XA"><head>${head}</head><body>${body}</body></html>`;

describe('which documents are graded', () => {
  it('grades PSEUDO documents only, and counts every html document as the denominator', async () => {
    const result = await scan({
      'en/index.html': page('<title>en</title>', '<p>English copy</p>'),
      'de/index.html': page('<title>de</title>', '<p>Deutscher Text</p>'),
      'en-XA/index.html': page('<title>xa</title>', '<p>[þšéûðö ·]</p>'),
    });
    expect(result.documents).toBe(3);
    expect(result.pseudoDocuments).toBe(1);
    expect(result.loci.every((entry) => entry.file === 'en-XA/index.html')).toBe(true);
  });

  it('reads the locale as the segment AFTER the Astro base on a multi-frontend project', async () => {
    const result = await scanPseudoDocuments({
      distDir: await makeDist({
        'main/en-XA/index.html': page('<title>xa</title>', '<p>[þšéûðö ·]</p>'),
      }),
      pseudoTag: TAG,
      basePath: '/main/',
      allowlist: [],
    });
    expect(result.pseudoDocuments).toBe(1);
  });

  it('is 0 documents, not a crash, when `dist/` does not exist', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'gco-strcov-'));
    created.push(root);
    const result = await scanPseudoDocuments({
      distDir: path.join(root, 'dist'),
      pseudoTag: TAG,
      basePath: SOLE_FRONTEND,
      allowlist: [],
    });
    expect(result.documents).toBe(0);
  });
});

describe('the covered-surface contract', () => {
  it('takes body text, the five user-facing attributes, and the <title>', async () => {
    const result = await scan({
      'en-XA/index.html': page(
        '<title>[Ţîţļé ·]</title>',
        '<p title="[Ţööļţîþ ·]">[Ƀöðý ·]</p>' +
          '<img alt="[Áļţ ·]" src="/x.png">' +
          '<nav aria-label="[Ñáṽ ·]"></nav>' +
          '<input placeholder="[Þļáçé ·]">' +
          '<option label="[Ļáƀéļ ·]"></option>' +
          '<a href="/y" class="developer-string">[Ļîñķ ·]</a>',
      ),
    });
    expect(pairs(result.loci)).toEqual(
      [
        '#text=[Ţîţļé ·]',
        '#text=[Ƀöðý ·]',
        '#text=[Ļîñķ ·]',
        'alt=[Áļţ ·]',
        'aria-label=[Ñáṽ ·]',
        'label=[Ļáƀéļ ·]',
        'placeholder=[Þļáçé ·]',
        'title=[Ţööļţîþ ·]',
      ].sort(),
    );
    // `href` and `class` carry developer strings and are deliberately not here.
    expect(pairs(result.loci).some((entry) => entry.startsWith('href='))).toBe(false);
  });

  it('never takes <script>, <style>, <template> or <noscript> text', async () => {
    const result = await scan({
      'en-XA/index.html': page(
        '<title>[Ţ ·]</title>',
        '<script>const leaked = "Executable copy";</script>' +
          '<style>body { content: "Stylesheet copy"; }</style>' +
          '<template><p>Template copy</p></template>' +
          '<noscript>Noscript copy</noscript>',
      ),
    });
    expect(result.loci.map((entry) => entry.value)).toEqual(['[Ţ ·]']);
  });

  it('never takes anything under [hidden] or [aria-hidden="true"]', async () => {
    const result = await scan({
      'en-XA/index.html': page(
        '<title>[Ţ ·]</title>',
        '<div hidden><p>Hidden copy</p></div>' +
          '<div aria-hidden="true"><span aria-label="Decorative">Aria hidden copy</span></div>',
      ),
    });
    expect(result.loci.map((entry) => entry.value)).toEqual(['[Ţ ·]']);
  });

  it('skips whitespace-only text', async () => {
    const result = await scan({
      'en-XA/index.html': page('<title>[Ţ ·]</title>', '<div>\n   \n  <p>[Ƀ ·]</p>\n</div>'),
    });
    expect(result.loci.map((entry) => entry.value).sort()).toEqual(['[Ƀ ·]', '[Ţ ·]'].sort());
  });
});

describe('the <meta> classification, and its completeness alarm', () => {
  it('takes copy-bearing content, skips machine values, and counts both', async () => {
    const result = await scan({
      'en-XA/index.html': page(
        '<title>[Ţ ·]</title>' +
          '<meta name="description" content="A description">' +
          '<meta property="og:title" content="A title">' +
          '<meta name="viewport" content="width=device-width">' +
          '<meta property="og:locale" content="en_XA">',
        '<p>[Ƀ ·]</p>',
      ),
    });
    expect(result.metasSeen).toBe(4);
    expect(result.metasCopyBearing).toBe(2);
    expect(result.metasNonCopy).toBe(2);
    expect(result.unclassifiedMetas).toEqual([]);
    expect(
      result.loci
        .filter((entry) => entry.kind === 'meta')
        .map((entry) => entry.value)
        .sort(),
    ).toEqual(['A description', 'A title']);
  });

  it('REPORTS a <meta> in neither bucket rather than silently skipping it', async () => {
    const result = await scan({
      'en-XA/index.html': page(
        '<title>[Ţ ·]</title><meta name="dc.subject" content="Quarterly earnings">',
        '<p>[Ƀ ·]</p>',
      ),
    });
    expect(result.unclassifiedMetas).toEqual([
      { file: 'en-XA/index.html', name: 'dc.subject', content: 'Quarterly earnings' },
    ]);
  });

  it('does not classify a <meta> off the prototype chain', async () => {
    // `'toString' in COPY_BEARING_META` is true. An `in` check would have
    // silently graded this one as copy and skipped the completeness alarm.
    const result = await scan({
      'en-XA/index.html': page(
        '<title>[Ţ ·]</title><meta name="toString" content="Inherited">',
        '<p>[Ƀ ·]</p>',
      ),
    });
    expect(result.unclassifiedMetas.map((entry) => entry.name)).toEqual(['toString']);
    expect(result.metasCopyBearing).toBe(0);
    expect(result.metasNonCopy).toBe(0);
  });

  it('classifies by `itemprop` when there is no name or property', async () => {
    // Microdata metadata IS copy — `itemprop="name"` is a title. Keying only on
    // `name`/`property` let a whole vocabulary through without the alarm firing.
    const result = await scan({
      'en-XA/index.html': page(
        '<title>[Ţ ·]</title><meta itemprop="dateModified" content="2026-08-08">',
        '<p>[Ƀ ·]</p>',
      ),
    });
    expect(result.metasSeen).toBe(1);
    expect(result.unclassifiedMetas).toEqual([
      { file: 'en-XA/index.html', name: 'dateModified', content: '2026-08-08' },
    ]);
  });

  it('counts a pragma directive as machine, and needs no bucket entry for it', async () => {
    // `http-equiv` is an HTTP response header in element form — machine by
    // specification. Reporting it would demand a bucket entry per header name.
    const result = await scan({
      'en-XA/index.html': page(
        '<title>[Ţ ·]</title><meta http-equiv="content-security-policy" content="default-src \'self\'">',
        '<p>[Ƀ ·]</p>',
      ),
    });
    expect(result.metasSeen).toBe(1);
    expect(result.metasNonCopy).toBe(1);
    expect(result.unclassifiedMetas).toEqual([]);
  });

  it('does not count a <meta> that carries no content at all', async () => {
    const result = await scan({
      'en-XA/index.html': page('<title>[Ţ ·]</title><meta charset="utf-8">', '<p>[Ƀ ·]</p>'),
    });
    expect(result.metasSeen).toBe(0);
    expect(result.unclassifiedMetas).toEqual([]);
  });

  it('REPORTS a <meta content> keyed by nothing, rather than skipping it', async () => {
    // The alarm's claim is about every `<meta>` carrying `content`. This one
    // has a value and no key to classify it by, and it used to `continue`
    // BEFORE `metasSeen` was incremented — invisible in the counts and in the
    // findings alike.
    const result = await scan({
      'en-XA/index.html': page('<title>[Ţ ·]</title><meta content="orphan">', '<p>[Ƀ ·]</p>'),
    });
    expect(result.metasSeen).toBe(1);
    expect(result.metasCopyBearing).toBe(0);
    expect(result.metasNonCopy).toBe(0);
    expect(result.unclassifiedMetas).toEqual([
      { file: 'en-XA/index.html', name: UNKEYED_META, content: 'orphan' },
    ]);
  });
});

describe('JSON-LD', () => {
  const ld = (data: unknown): string =>
    page(
      `<title>[Ţ ·]</title><script type="application/ld+json">${JSON.stringify(data)}</script>`,
      '<p>[Ƀ ·]</p>',
    );

  it('takes copy leaves by JSON pointer and skips keywords and absolute URLs', async () => {
    const result = await scan({
      'en-XA/index.html': ld({
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: 'A name',
        url: 'https://example.com/en-XA/',
        publisher: {
          '@type': 'Organization',
          name: 'A publisher',
          logo: 'https://example.com/l.svg',
        },
      }),
    });
    expect(pairs(result.loci.filter((entry) => entry.kind === 'json-ld'))).toEqual([
      '$.name=A name',
      '$.publisher.name=A publisher',
    ]);
  });

  it('skips an unparseable structured-data block rather than crashing', async () => {
    const result = await scan({
      'en-XA/index.html': page(
        '<title>[Ţ ·]</title><script type="application/ld+json">{ not json</script>',
        '<p>[Ƀ ·]</p>',
      ),
    });
    expect(result.loci.filter((entry) => entry.kind === 'json-ld')).toEqual([]);
  });
});

describe('allowlist matching, which is the half that has a DOM', () => {
  it('matches on the selector AND the exact locus', async () => {
    const allowlist: AllowlistEntry[] = [
      { selector: 'h1', attribute: '#text', reason: 'the project name' },
    ];
    const result = await scan(
      {
        'en-XA/index.html': page(
          '<title>[Ţ ·]</title>',
          '<h1 title="A tooltip">A name</h1><p>[Ƀ ·]</p>',
        ),
      },
      allowlist,
    );
    const byLocus = new Map(
      result.loci.map((entry) => [`${entry.element}|${entry.attribute}`, entry]),
    );
    expect(byLocus.get('h1 (#1)|#text')?.allowlistMatches).toEqual([0]);
    // Same element, different locus: the `attribute` narrows, so the tooltip is
    // NOT exempted by an entry written for the heading text.
    expect(byLocus.get('h1 (#1)|title')?.allowlistMatches).toEqual([]);
  });

  it('matches any locus on the element when `attribute` is omitted', async () => {
    const allowlist: AllowlistEntry[] = [{ selector: 'h1', reason: 'the project name' }];
    const result = await scan(
      { 'en-XA/index.html': page('<title>[Ţ ·]</title>', '<h1 title="A tooltip">A name</h1>') },
      allowlist,
    );
    expect(result.loci.filter((entry) => entry.allowlistMatches.length > 0)).toHaveLength(2);
  });

  it('THROWS on an unusable selector, naming the entry', async () => {
    // Not "matched nothing", which would be reported as a dead entry and send
    // the reader hunting a surface that was never the problem.
    await expect(
      scan({ 'en-XA/index.html': page('<title>[Ţ ·]</title>', '<p>[Ƀ ·]</p>') }, [
        { selector: 'h1[[[', reason: 'malformed' },
      ]),
    ).rejects.toThrow(/entry #0 has an unusable selector/u);
  });
});
