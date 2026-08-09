/**
 * The leak sweep's EXTRACTION, against a hand-built `dist/` tree.
 *
 * Every case here is a surface the sweep has to find on its own — none of them
 * is a shape the predicate knows about. The tree is built by hand rather than by
 * `astro build` so a surface that does NOT exist in today's template (a leaking
 * `og:locale:alternate`, a sitemap that kept the pseudo URL) can still be
 * constructed and observed.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { catalogEvidence, isPseudoRoute, routeForFile, scanDist } from './leak-sweep-scan.ts';

const TAG = 'en-XA';
const created: string[] = [];

afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function makeDist(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'gco-sweep-'));
  created.push(root);
  const dist = path.join(root, 'dist');
  for (const [file, content] of Object.entries(files)) {
    const absolute = path.join(dist, file);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content, 'utf-8');
  }
  return dist;
}

const SOLE_FRONTEND = '/';

/** Every reference the sweep found, flattened. */
async function referencesIn(files: Record<string, string>, basePath = SOLE_FRONTEND) {
  const scanned = await scanDist(await makeDist(files), TAG, basePath);
  return scanned.flatMap((entry) => entry.document.references);
}

describe('route identity', () => {
  it('derives the served route from the file, not from the document', () => {
    // The identity a self-reference is checked against has to come from
    // somewhere the document cannot influence, or a leaking page could declare
    // itself into legitimacy.
    expect(routeForFile('index.html')).toBe('/');
    expect(routeForFile('en-XA/index.html')).toBe('/en-XA/');
    expect(routeForFile('en/guide/index.html')).toBe('/en/guide/');
    expect(routeForFile('robots.txt')).toBe('/robots.txt');
  });

  it('calls a document pseudo by the segment AFTER the base, on both project shapes', () => {
    // Sole frontend: `base: '/'` + `outDir: 'dist/'`.
    expect(isPseudoRoute('en-XA/index.html', TAG, '/')).toBe(true);
    expect(isPseudoRoute('en/index.html', TAG, '/')).toBe(false);
    expect(isPseudoRoute('sitemap-0.xml', TAG, '/')).toBe(false);

    // Two or more frontends: `base: '/main'` + `outDir: 'dist/main/'`. Reading
    // segment 0 here finds `main`, classifies every pseudo document as
    // non-pseudo, and fails the sweep permanently — the defect this argument
    // exists to close.
    expect(isPseudoRoute('main/en-XA/index.html', TAG, '/main/')).toBe(true);
    expect(isPseudoRoute('main/en/index.html', TAG, '/main/')).toBe(false);
    expect(isPseudoRoute('main/sitemap-0.xml', TAG, '/main/')).toBe(false);
  });

  it('carries the base into the served route, so self-reference can be an equality', () => {
    expect(routeForFile('main/en-XA/index.html')).toBe('/main/en-XA/');
  });
});

describe('what the parser finds that a regex would not', () => {
  it('finds the Open Graph `language_TERRITORY` spelling', async () => {
    const found = await referencesIn({
      'en/index.html':
        '<html lang="en"><head><meta property="og:locale:alternate" content="en_XA"></head><body></body></html>',
    });

    expect(found).toHaveLength(1);
    expect(found[0]?.value).toBe('en_XA');
    expect(found[0]?.attribute).toBe('content');
    expect(found[0]?.element).toContain('og:locale:alternate');
    expect(found[0]?.surface).toBe('alternate');
  });

  it('labels any element carrying `hreflang` an alternate surface, href included', async () => {
    // The leak can be in the `href` rather than in the `hreflang`: an alternate
    // declared for `en` that points at the pseudo route.
    const found = await referencesIn({
      'en/index.html':
        '<html lang="en"><head><link rel="alternate" hreflang="en" href="https://x/en-XA/"></head><body></body></html>',
    });

    expect(found).toHaveLength(1);
    expect(found[0]?.attribute).toBe('href');
    expect(found[0]?.surface).toBe('alternate');
  });

  it('walks JSON-LD as data and reports the pointer that carried it', async () => {
    const found = await referencesIn({
      'en/index.html':
        '<html lang="en"><head><script type="application/ld+json">' +
        JSON.stringify({
          '@type': 'WebPage',
          inLanguage: 'en',
          publisher: { sameAs: ['https://x/en-XA/'] },
        }) +
        '</script></head><body></body></html>',
    });

    expect(found).toHaveLength(1);
    expect(found[0]?.attribute).toBe('$.publisher.sameAs[0]');
    expect(found[0]?.element).toContain('script');
  });

  it('finds it in a sitemap’s `loc` and in its `xhtml:link`', async () => {
    const found = await referencesIn({
      'sitemap-0.xml':
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<urlset xmlns:xhtml="http://www.w3.org/1999/xhtml">' +
        '<url><loc>https://x/en-XA/</loc>' +
        '<xhtml:link rel="alternate" hreflang="en-XA" href="https://x/en-XA/"/>' +
        '</url></urlset>',
    });

    expect(found.map((reference) => reference.attribute).sort()).toEqual([
      '#text',
      'href',
      'hreflang',
    ]);
    expect(found.filter((reference) => reference.surface === 'alternate')).toHaveLength(2);
  });

  it('finds it in `robots.txt`, with the line number', async () => {
    const found = await referencesIn({
      'robots.txt': 'User-agent: *\nAllow: /\nDisallow: /en-XA/\n',
    });

    expect(found).toHaveLength(1);
    expect(found[0]?.element).toContain('line 3');
    expect(found[0]?.value).toBe('Disallow: /en-XA/');
  });

  it('reports a text node once, on the element that owns it', async () => {
    // Every ancestor's `textContent` carries it too; reporting per ancestor
    // would turn one leak into six findings and bury the element that matters.
    const found = await referencesIn({
      'en/index.html': '<html lang="en"><body><div><p>visit en-XA now</p></div></body></html>',
    });

    expect(found).toHaveLength(1);
    expect(found[0]?.element).toContain('p');
  });
});

describe('what is deliberately out of scope', () => {
  it('skips compiled JavaScript, whether it is a file or an inline script', async () => {
    // Paraglide compiles every locale's variant of a message into ONE module
    // selected at runtime, so a declaring project's bundles necessarily carry
    // the tag. That is a recorded known cliff, not a leak this gate can act on,
    // and sweeping it would make the gate permanently red on day zero.
    const found = await referencesIn({
      '_astro/index.abc123.js': 'const locales=["en","de","en-XA"];',
      'en/index.html':
        '<html lang="en"><body><script>const l=["en","en-XA"];</script></body></html>',
    });

    expect(found).toEqual([]);
  });

  it('still sweeps a data script whose JSON will not parse', async () => {
    // A malformed JSON-LD block is a page defect, not an exemption.
    const found = await referencesIn({
      'en/index.html':
        '<html lang="en"><head><script type="application/ld+json">{ oops "en-XA"</script></head><body></body></html>',
    });

    expect(found).toHaveLength(1);
    expect(found[0]?.attribute).toBe('#text');
  });

  it('is 0 documents, not a crash, when there is no build', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'gco-sweep-'));
    created.push(root);
    await expect(scanDist(path.join(root, 'dist'), TAG, SOLE_FRONTEND)).resolves.toEqual([]);
  });

  it('matches the TAG and never the pseudo-localized STRINGS', async () => {
    // A stated boundary, not an oversight: a real `en-XA` catalog value pasted
    // into a market page sweeps clean here. That defect class belongs to the
    // string-coverage sweep (plan Phase 5). Asserted so the boundary cannot
    // drift silently in either direction.
    const found = await referencesIn({
      'en/index.html':
        '<html lang="en"><body><p>[Ýöûŕ áþþļîçáţîöñ îš ŕéáðý. · · · ]</p></body></html>',
    });

    expect(found).toEqual([]);
  });
});

describe('the transform evidence', () => {
  async function evidenceFor(options: {
    source: Record<string, string>;
    pseudo: Record<string, string>;
    html: string;
  }) {
    const dist = await makeDist({ 'en-XA/index.html': options.html });
    const messagesDir = path.join(path.dirname(dist), 'messages');
    await mkdir(messagesDir, { recursive: true });
    await writeFile(path.join(messagesDir, 'en.json'), JSON.stringify(options.source), 'utf-8');
    await writeFile(path.join(messagesDir, `${TAG}.json`), JSON.stringify(options.pseudo), 'utf-8');
    return catalogEvidence({
      messagesDir,
      defaultLocale: 'en',
      pseudoLocale: TAG,
      documents: await scanDist(dist, TAG, SOLE_FRONTEND),
    });
  }

  it('counts a key as transformed only where its value DIFFERS from the default', async () => {
    const evidence = await evidenceFor({
      source: { $schema: 'x', 'home.tagline': 'Ready.' },
      pseudo: { $schema: 'x', 'home.tagline': 'Ready.' },
      html: '<html lang="en-XA"><body><p>Ready.</p></body></html>',
    });

    // The English-copy build. Its rendered page contains every catalog value, so
    // a presence check alone would call this proven.
    expect(evidence.transformedKeys).toBe(0);
    expect(evidence.renderedKeys).toEqual([]);
    // The selection is reported: `$schema` is metadata, `home.tagline` is the
    // one comparable key, and it is not transformed.
    expect(evidence.catalogKeys).toBe(1);
    expect(evidence.comparableKeys).toBe(1);
  });

  it('counts a key as rendered only where the transformed value reached the page', async () => {
    const evidence = await evidenceFor({
      source: { 'home.tagline': 'Ready.', 'home.other': 'Other.' },
      pseudo: { 'home.tagline': '[Ŕéáðý. · ]', 'home.other': '[Óţĥéŕ. · ]' },
      html: '<html lang="en-XA"><body><p>[Ŕéáðý. · ]</p></body></html>',
    });

    expect(evidence.transformedKeys).toBe(2);
    expect(evidence.renderedKeys).toEqual(['home.tagline']);
    expect(evidence.foundIn).toBe('en-XA/index.html');
    expect(evidence.comparableKeys).toBe(2);
  });

  it('skips placeholder values, which are not what reaches the page', async () => {
    const evidence = await evidenceFor({
      source: { 'seo.ogImageAlt': 'Cover for {title}' },
      pseudo: { 'seo.ogImageAlt': '[Çövéŕ ƒöŕ {title} · ]' },
      html: '<html lang="en-XA"><body><p>[Çövéŕ ƒöŕ main · ]</p></body></html>',
    });

    // The SELECTION is empty — a different state from an English copy, and the
    // counts are what let the predicate tell them apart.
    expect(evidence.catalogKeys).toBe(1);
    expect(evidence.comparableKeys).toBe(0);
    expect(evidence.transformedKeys).toBe(0);
  });
});
