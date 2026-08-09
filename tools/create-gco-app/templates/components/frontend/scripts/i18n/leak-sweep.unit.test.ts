/**
 * The leak sweep's PROPERTY, tested without a parser and without a build.
 *
 * Every case here is one of the three rules or the positive precondition. The
 * extraction that feeds them is `leak-sweep-scan.unit.test.ts`'s subject.
 */

import { describe, expect, it } from 'vitest';

import {
  LEAK_REMEDIES,
  classifyIndexability,
  classifyReference,
  classifySelfReference,
  isSelfReference,
  localeTagPattern,
  namesPseudoTag,
  formatReport,
  openGraphForm,
  sweep,
  type LocaleReference,
  type SweptDocument,
  type TransformEvidence,
} from './leak-sweep.ts';

const TAG = 'en-XA';

function doc(overrides: Partial<SweptDocument> = {}): SweptDocument {
  return {
    file: 'en/index.html',
    kind: 'html',
    selfPath: '/en/',
    isPseudo: false,
    references: [],
    robots: [],
    canonicalOrigin: 'https://example.com',
    ...overrides,
  };
}

function reference(overrides: Partial<LocaleReference> = {}): LocaleReference {
  return {
    file: 'en/index.html',
    element: 'html (#1)',
    attribute: 'lang',
    value: TAG,
    surface: 'document',
    ...overrides,
  };
}

/** Evidence that satisfies the precondition, so a test can assert the rules. */
const PROVEN: TransformEvidence = {
  catalogKeys: 7,
  comparableKeys: 5,
  transformedKeys: 5,
  renderedKeys: ['home.tagline'],
  foundIn: 'en-XA/index.html',
};

describe('naming the pseudo tag', () => {
  it('matches both separator forms, because Open Graph is not BCP 47', () => {
    // `og:locale` emits `language_TERRITORY`. A sweep matching only the hyphen
    // form reads straight past the one metadata surface social crawlers consume
    // — the surface a robots `noindex` does not protect.
    expect(namesPseudoTag('en-XA', TAG)).toBe(true);
    expect(namesPseudoTag('en_XA', TAG)).toBe(true);
    expect(namesPseudoTag('EN-xa', TAG)).toBe(true);
    expect(openGraphForm(TAG)).toBe('en_XA');
  });

  it('matches the tag inside a path or a sentence', () => {
    expect(namesPseudoTag('https://example.com/en-XA/guide/', TAG)).toBe(true);
    expect(namesPseudoTag('  hreflang list: en, de, en-XA  ', TAG)).toBe(true);
  });

  it('does not match a longer token that merely starts the same way', () => {
    expect(namesPseudoTag('en-XAB', TAG)).toBe(false);
    expect(namesPseudoTag('/_astro/token-XA9en-XA1.js', TAG)).toBe(false);
    expect(namesPseudoTag('en-US', TAG)).toBe(false);
    expect(namesPseudoTag('de', TAG)).toBe(false);
  });

  it('is fresh per call, so a global-flag regex cannot go stateful', () => {
    // `localeTagPattern` carries `g` for `matchAll`. Reusing ONE such regex
    // across `.test()` calls advances `lastIndex` and returns false on every
    // other call — a bug that shows up as half the leaks going unreported.
    const pattern = localeTagPattern(TAG);
    expect(pattern.test('en-XA')).toBe(true);
    expect(namesPseudoTag('en-XA', TAG)).toBe(true);
    expect(namesPseudoTag('en-XA', TAG)).toBe(true);
  });
});

describe('rule 1 — no document may OFFER the pseudo-locale', () => {
  it('rejects an alternate reference on a NON-pseudo document', () => {
    const reason = classifyReference(
      reference({ attribute: 'hreflang', surface: 'alternate' }),
      doc(),
      TAG,
    );
    expect(reason).toContain('alternate/discovery surface');
  });

  it('rejects an alternate reference on the PSEUDO document too', () => {
    // The one place the cross-referential rule is deliberately not enough: a
    // self-hreflang is still an entry in an hreflang set, which §3 bars outright.
    const reason = classifyReference(
      reference({
        file: 'en-XA/index.html',
        attribute: 'content',
        value: 'en_XA',
        element: 'meta[property="og:locale:alternate"] (#3)',
        surface: 'alternate',
      }),
      doc({ file: 'en-XA/index.html', selfPath: '/en-XA/', isPseudo: true }),
      TAG,
    );
    expect(reason).toContain('alternate/discovery surface');
  });
});

describe('rule 2 — a non-pseudo document may not name it; a pseudo one may name only itself', () => {
  it('rejects any reference on a non-pseudo document', () => {
    expect(classifyReference(reference(), doc(), TAG)).toContain('non-pseudo document');
  });

  it('permits the pseudo document’s own lang, og:locale and canonical', () => {
    const pseudo = doc({ file: 'en-XA/index.html', selfPath: '/en-XA/', isPseudo: true });
    for (const value of ['en-XA', 'en_XA', 'https://example.com/en-XA/', '/en-XA/']) {
      expect(classifyReference(reference({ value }), pseudo, TAG), value).toBeUndefined();
    }
  });

  it('permits the self URL on a MULTI-FRONTEND project, where the base is in both', () => {
    // `base` and `outDir` move in lockstep, so a two-frontend project emits
    // `dist/main/en-XA/index.html` AND serves it at `/main/en-XA/`. The prefix
    // is in the file path as well as the URL, so `selfPath` already carries it
    // and the route test is EQUALITY.
    //
    // The inverse belief — "the base is in the URL and not in the file path" —
    // is what produced the suffix match this test replaced, and a fixture built
    // on it could not see the defect it caused.
    const pseudo = doc({
      file: 'main/en-XA/index.html',
      selfPath: '/main/en-XA/',
      isPseudo: true,
    });
    for (const value of ['https://example.com/main/en-XA/', '/main/en-XA/', 'en-XA', 'en_XA']) {
      expect(classifyReference(reference({ value }), pseudo, TAG), value).toBeUndefined();
    }
  });

  it('rejects the paths a SUFFIX match would have accepted as self', () => {
    // Both were verified against a real build: each raised the self-reference
    // count and the sweep still reported `no leak`. They are exactly the
    // unlinked-path leak rule 3 exists to catch.
    const pseudo = doc({ file: 'en-XA/index.html', selfPath: '/en-XA/', isPseudo: true });
    for (const value of ['/de/en-XA/', 'https://evil.example/hidden/en-XA/']) {
      expect(classifyReference(reference({ value }), pseudo, TAG), value).toContain(
        'OTHER than itself',
      );
    }
  });

  it('rejects a same-path URL on ANOTHER ORIGIN, and SAYS the origin is what differs', () => {
    // The message matters as much as the verdict. "names something OTHER than
    // itself" in front of a URL whose path is IDENTICAL reads as a broken gate:
    // the reader compares the paths, sees them match, and stops trusting it.
    const pseudo = doc({ file: 'en-XA/index.html', selfPath: '/en-XA/', isPseudo: true });
    const reason = classifyReference(
      reference({ value: 'https://other.example/en-XA/' }),
      pseudo,
      TAG,
    );

    expect(reason).toContain('ANOTHER ORIGIN');
    expect(reason).toContain('https://other.example');
    expect(reason).toContain('https://example.com');
    expect(reason).not.toContain('OTHER than itself');
  });

  it('names the CANONICAL as the cause when the document has no usable one', () => {
    // Fail-closed, but the reader has to be told why: two findings on a page's
    // own head tags with no hint that the canonical is the reason is worse than
    // no finding at all.
    const anonymous = doc({
      file: 'en-XA/index.html',
      selfPath: '/en-XA/',
      isPseudo: true,
      canonicalOrigin: undefined,
    });

    expect(isSelfReference('https://example.com/en-XA/', anonymous, TAG)).toBe(false);
    const reason = classifyReference(
      reference({ value: 'https://example.com/en-XA/' }),
      anonymous,
      TAG,
    );
    expect(reason).toContain('rel="canonical"');
    expect(reason).toContain('The canonical is the likely defect');
    expect(reason).toContain('named above');
    expect(reason).not.toContain('reference below');
    expect(reason).not.toContain('OTHER than itself');

    // A root-relative path still resolves, because it carries no origin to doubt.
    expect(isSelfReference('/en-XA/', anonymous, TAG)).toBe(true);
  });

  it('names a bare text mention as what it is, not as a route', () => {
    const pseudo = doc({ file: 'en-XA/index.html', selfPath: '/en-XA/', isPseudo: true });
    const reason = classifyReference(
      reference({ attribute: '#text', value: 'read more about en-XA here' }),
      pseudo,
      TAG,
    );

    expect(reason).toContain('neither its own self-description nor a link');
    expect(reason).not.toContain('OTHER than itself');
  });

  it('rejects the pseudo document naming a DIFFERENT pseudo route', () => {
    // How the route stops being unlinked: one pseudo page linking to another.
    const pseudo = doc({ file: 'en-XA/index.html', selfPath: '/en-XA/', isPseudo: true });
    const reason = classifyReference(
      reference({ attribute: 'href', value: '/en-XA/guide/' }),
      pseudo,
      TAG,
    );
    expect(reason).toContain('OTHER than itself');
  });

  it('classifies each rejection by its own cause', () => {
    const pseudo = doc({ file: 'en-XA/index.html', selfPath: '/en-XA/', isPseudo: true });

    expect(classifySelfReference('/en-XA/', pseudo, TAG)).toBe('self');
    expect(classifySelfReference('https://example.com/en-XA/', pseudo, TAG)).toBe('self');
    expect(classifySelfReference('/de/en-XA/', pseudo, TAG)).toBe('other-route');
    expect(classifySelfReference('https://other.example/en-XA/', pseudo, TAG)).toBe('other-origin');
    expect(classifySelfReference('en-XA in prose', pseudo, TAG)).toBe('not-a-reference');
    // Both differ: the ROUTE is the more fundamental thing to report.
    expect(classifySelfReference('https://other.example/de/en-XA/', pseudo, TAG)).toBe(
      'other-route',
    );
  });

  it('rejects a URL that merely contains the self path', () => {
    const pseudo = doc({ file: 'en-XA/index.html', selfPath: '/en-XA/', isPseudo: true });
    for (const value of ['/en-XA/en-XA/', '/en-XA/guide/', '/prefix/en-XA/']) {
      expect(isSelfReference(value, pseudo, TAG), value).toBe(false);
    }
  });
});

describe('the positive precondition', () => {
  const pseudo = doc({
    file: 'en-XA/index.html',
    selfPath: '/en-XA/',
    isPseudo: true,
    references: [reference({ file: 'en-XA/index.html' })],
    robots: ['noindex, follow'],
  });

  it('fails on an empty tree rather than passing for free', () => {
    const report = sweep({ pseudoTag: TAG, documents: [], evidence: PROVEN });
    expect(report.status).toBe('unproven');
    expect(report.message).toContain('swept 0 documents');
  });

  it('fails when the build emitted no pseudo document', () => {
    const report = sweep({ pseudoTag: TAG, documents: [doc()], evidence: PROVEN });
    expect(report.status).toBe('unproven');
    expect(report.message).toContain('no pseudo document');
  });

  it('fails when the catalog was replaced with an English copy, naming the selection', () => {
    // The build this box exists for: every absence assertion below passes, and
    // the page a reader sees is plain English.
    const report = sweep({
      pseudoTag: TAG,
      documents: [pseudo],
      evidence: { catalogKeys: 7, comparableKeys: 5, transformedKeys: 0, renderedKeys: [] },
    });
    expect(report.status).toBe('unproven');
    expect(report.message).toContain('byte-equal to the default');
    // The DENOMINATOR, not just the verdict: "every key" would be false here.
    expect(report.message).toContain('5 placeholder-free key(s) (of 7 total)');
  });

  it('distinguishes an all-placeholder catalog from an English copy', () => {
    // Different state, different message. A fully parameterized catalog leaves
    // the sweep with no instrument; saying "byte-equal to the default locale's
    // for every key" there would be a false statement about the catalog.
    const report = sweep({
      pseudoTag: TAG,
      documents: [pseudo],
      evidence: { catalogKeys: 4, comparableKeys: 0, transformedKeys: 0, renderedKeys: [] },
    });
    expect(report.status).toBe('unproven');
    expect(report.message).toContain('carries a `{placeholder}`');
    expect(report.message).not.toContain('byte-equal');
  });

  it('fails when a transformed catalog never reached the page', () => {
    const report = sweep({
      pseudoTag: TAG,
      documents: [pseudo],
      evidence: { catalogKeys: 7, comparableKeys: 5, transformedKeys: 5, renderedKeys: [] },
    });
    expect(report.status).toBe('unproven');
    expect(report.message).toContain('reached a rendered pseudo document');
  });

  it('passes, with counts, once there was something to sweep', () => {
    const report = sweep({ pseudoTag: TAG, documents: [doc(), pseudo], evidence: PROVEN });
    expect(report.status).toBe('clean');
    expect(report.documents).toBe(2);
    expect(report.pseudoDocuments).toBe(1);
    expect(report.references).toBe(1);
    expect(report.documentsByKind).toEqual({ html: 2, xml: 0, text: 0 });
    // The clean line carries the selection too, so a reader of a CI log can tell
    // "3 of 3 transformed values rendered" from "3 of 40 keys were comparable".
    expect(report.message).toContain('5 of 7 catalog key(s) are placeholder-free');
  });

  /**
   * A gate that reports a defect and not its remedy makes every reader
   * rediscover the fix. Asserted on the FORMATTED report, which is what the CLI
   * writes — `report.message` is what callers parse and must stay parseable.
   */
  it('prints the matching remedy on each failing status, and none when clean', () => {
    const unproven = sweep({
      pseudoTag: TAG,
      documents: [doc()],
      evidence: { catalogKeys: 7, comparableKeys: 5, transformedKeys: 5, renderedKeys: [] },
    });
    expect(unproven.status).toBe('unproven');
    expect(formatReport(unproven)).toContain(LEAK_REMEDIES.unproven);
    // The remedies must not be interchangeable: telling a reader with an
    // unproven build to go narrowing locale arguments sends them after a defect
    // that is not there.
    expect(formatReport(unproven)).not.toContain(LEAK_REMEDIES.leaked);

    // THE POSITIVE DIRECTION, on the status that matters most: a `leaked`
    // report must CARRY its remedy. Asserting only that the leaked remedy is
    // absent from an unproven report is satisfied by a `LEAK_REMEDIES.leaked`
    // that never prints anywhere at all.
    const leaked = sweep({
      pseudoTag: TAG,
      documents: [
        doc({ references: [reference({ element: 'link[rel="alternate"] (#2)' })] }),
        pseudo,
      ],
      evidence: PROVEN,
    });
    expect(leaked.status).toBe('leaked');
    expect(leaked.findings.length, 'no finding, so the remedy has nothing to accompany').toBe(1);
    expect(formatReport(leaked)).toContain(LEAK_REMEDIES.leaked);
    expect(formatReport(leaked)).not.toContain(LEAK_REMEDIES.unproven);

    const clean = sweep({ pseudoTag: TAG, documents: [doc(), pseudo], evidence: PROVEN });
    expect(clean.status).toBe('clean');
    expect(formatReport(clean)).not.toContain('\u2192');
  });
});

describe('rule 2 — a pseudo page must not be indexable', () => {
  const pseudo = (robots: string[]): SweptDocument =>
    doc({ file: 'en-XA/index.html', selfPath: '/en-XA/', isPseudo: true, robots });

  it('accepts the robots value astro-seo emits for a noindex page', () => {
    expect(classifyIndexability(pseudo(['noindex, follow']), TAG)).toBeUndefined();
    expect(classifyIndexability(pseudo(['index,follow', 'noindex,nofollow']), TAG)).toBeUndefined();
  });

  it('rejects an indexable pseudo page, and one with no robots meta at all', () => {
    // The absent case is the shape that matters: `noindex` arriving by default
    // is exactly what a refactor drops without noticing.
    expect(classifyIndexability(pseudo(['index,follow']), TAG)?.value).toBe('index,follow');
    expect(classifyIndexability(pseudo([]), TAG)?.value).toBe('(absent)');
    expect(classifyIndexability(pseudo([]), TAG)?.reason).toContain('INDEXABLE');
  });

  it('does not ask a non-pseudo page, or a sitemap, for one', () => {
    expect(classifyIndexability(doc({ robots: [] }), TAG)).toBeUndefined();
    expect(
      classifyIndexability(
        doc({ file: 'sitemap-0.xml', kind: 'xml', isPseudo: true, robots: [] }),
        TAG,
      ),
    ).toBeUndefined();
  });

  it('does not match a substring of another directive', () => {
    expect(classifyIndexability(pseudo(['max-snippet:-1, noindexable']), TAG)).not.toBeUndefined();
  });
});

describe('the report', () => {
  it('names file, element and value on every finding', () => {
    const report = sweep({
      pseudoTag: TAG,
      documents: [
        doc({
          references: [reference({ element: 'link[rel="alternate"] (#2)', attribute: 'hreflang' })],
        }),
        doc({
          file: 'en-XA/index.html',
          selfPath: '/en-XA/',
          isPseudo: true,
          references: [reference({ file: 'en-XA/index.html' })],
          robots: ['noindex, follow'],
        }),
      ],
      evidence: PROVEN,
    });

    expect(report.status).toBe('leaked');
    expect(report.findings).toHaveLength(1);
    const [finding] = report.findings;
    expect(finding?.file).toBe('en/index.html');
    expect(finding?.element).toBe('link[rel="alternate"] (#2)');
    expect(finding?.value).toBe(TAG);
  });
});
