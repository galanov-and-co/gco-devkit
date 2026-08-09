/**
 * The pseudo-locale leak sweep — the PREDICATE half.
 *
 * DOM-free on purpose: everything with a decision in it lives here, over plain
 * data, so it is testable without a parser and without a build. The driver that
 * turns a `dist/` tree into that data is `./leak-sweep-scan.ts`, and it uses a
 * real HTML parser rather than a regex over markup — the value of this sweep is
 * catching what nobody anticipated, and a regex only ever finds the shapes its
 * author already thought of.
 *
 * ## The property is CROSS-REFERENTIAL, not "the tag appears nowhere"
 *
 * A pseudo page necessarily carries its own `lang`, its own canonical, its own
 * `og:locale` and its own JSON-LD `inLanguage` — a page that did not name its
 * own locale would be describing itself wrongly. So "the tag appears nowhere"
 * is red the moment the locale routes at all, and the usual repair for that —
 * a list of excluded elements nobody reviewed — is worse: it exempts exactly the
 * surfaces a future leak would arrive on.
 *
 * Stated cross-referentially instead, in three rules — two of them cross-
 * referential, and one (rule 2) the indexability directive that rides with them:
 *
 *  1. **No document may OFFER the pseudo-locale to a crawler.** `hreflang`
 *     anywhere (a `<link>`, an `<a>`, a sitemap's `xhtml:link`) and
 *     `og:locale:alternate` are alternate/discovery surfaces, and
 *     `portfolio/rules/i18n.md` §3 bars the pseudo-locale from every one of them —
 *     including on the pseudo page itself, where a self-alternate is still an
 *     entry in an `hreflang` set.
 *  2. **A pseudo page must not be indexable.** `noindex` — not a `robots.txt`
 *     `Disallow` — is §3's mechanism, and it is the one pseudo-locale filter
 *     that is artifact-visible without naming the tag anywhere. It belongs here
 *     rather than in a second gate because it fails the same way the others do:
 *     silently, on a page nothing links to.
 *  3. **Everywhere else: a non-pseudo document may not name the tag at all, and
 *     a pseudo document may name only ITSELF.** Self means the bare tag (in its
 *     BCP 47 or Open Graph form), or a URL whose route is EXACTLY this
 *     document's own — same origin, same path, no prefix freedom. A pseudo page
 *     linking to a DIFFERENT pseudo page is still a leak: it is how the route
 *     stops being unlinked, and on a multi-frontend project `/admin/en-XA/`
 *     linked from `/main/en-XA/` is the realistic instance.
 *
 * ## WHAT THIS SWEEP MATCHES, AND WHAT IT DOES NOT
 *
 * It matches the **locale TAG**. It does not match pseudo-localized **strings**.
 * Paste a real `en-XA` catalog value — brackets, accents, padding and all — into
 * `dist/en/index.html` and this sweep reports clean, by design: it is a
 * cross-referential check on locale identity, not a content check. The defect
 * class "pseudo text reached a market page" belongs to the string-coverage sweep
 * (plan Phase 5), which reads the pseudo page and asks the opposite question.
 * Stated because a boundary nobody wrote down is indistinguishable from a bug,
 * and because a reader who assumes otherwise will stop looking for the gate that
 * actually owns it.
 *
 * ## And it has a POSITIVE PRECONDITION
 *
 * All three rules above are ABSENCE assertions, and a build where the locale
 * silently failed to emit satisfies every one of them. So the sweep first
 * proves there was something to sweep: at least one pseudo document, carrying at
 * least one string that the transform actually changed — matched against the
 * catalog on disk, not merely "looks bracketed". A build whose `en-XA.json` was
 * replaced with an English copy fails here rather than passing quietly.
 *
 * That evidence is drawn from a SELECTION of the catalog — placeholder-carrying
 * values are skipped, because `{name}` is substituted at render time and the
 * catalog value is not what reaches the page — so the selection is reported with
 * the count. A catalog in which every value carries a placeholder yields an
 * empty selection, and that is a different state from "the catalog is an English
 * copy"; the two have separate messages, because reporting the second when the
 * first is true would be a false statement about the project's catalog.
 *
 * @see ../../../../.gco.spec.json — the declaration this all derives from
 */

/** The rule every finding in this file cites. */
export const PSEUDO_LEAK_RULE = 'portfolio/rules/i18n.md §3';

/**
 * What to DO about each failing status, printed with the report.
 *
 * A gate that reports a defect and not its remedy makes every reader rediscover
 * the fix, and the two statuses here need opposite ones: `leaked` is a filter
 * that stopped filtering, `unproven` is a build that never carried the thing
 * being looked for. Telling a reader with an unproven build to go narrowing
 * locale arguments would send them hunting a defect that is not there.
 */
export const LEAK_REMEDIES: Readonly<Record<'leaked' | 'unproven', string>> = {
  leaked:
    'each finding names the file, element and value. A leak is a locale list that was not ' +
    'narrowed: pass USER_FACING_LOCALES rather than LOCALES at that argument, or exclude the ' +
    'route from that surface. See the project README, "Locales and the pseudo-locale"',
  unproven:
    'the build carried no transformed pseudo page, so a clean result here would mean nothing. ' +
    'Run `pnpm i18n:pseudo && pnpm build`, then re-run `pnpm i18n:leak-sweep`',
};

/**
 * Where a reference sits, as far as this predicate is concerned.
 *
 * `alternate` is the crawler-facing discovery surface — `hreflang` in any
 * element, and `og:locale:alternate`. It is the one surface where even a
 * self-reference is forbidden, so the driver has to label it; the predicate
 * cannot recover it from the value.
 */
export type ReferenceSurface = 'alternate' | 'document';

/** One place a document named the pseudo-locale tag. */
export interface LocaleReference {
  /** Where the reference was found, relative to `dist/`. */
  readonly file: string;
  /** The element that carried it, with whatever distinguishes it (`meta[property="og:locale"]`). */
  readonly element: string;
  /** The attribute, or `#text` for character data. */
  readonly attribute: string;
  /** The value exactly as emitted. */
  readonly value: string;
  /** @see ReferenceSurface */
  readonly surface: ReferenceSurface;
}

/** One document the sweep looked at. */
export interface SweptDocument {
  /** Path relative to `dist/`. */
  readonly file: string;
  /** How it was read — reported so a zero in one kind is visible. */
  readonly kind: 'html' | 'xml' | 'text';
  /**
   * This document's own route, exactly as served, with a trailing slash:
   * `/en-XA/`, `/en/guide/`, and `/main/en-XA/` on a project with two or more
   * frontends.
   *
   * Derived from the file's position under `dist/`, so it is the route the build
   * emits rather than anything the page claims about itself — which is what
   * makes it usable as the identity a self-reference is checked against. It
   * INCLUDES the Astro `base`, because `base` and `outDir` move in lockstep and
   * the prefix is a real directory in the output tree.
   */
  readonly selfPath: string;
  /**
   * The origin of this document's `<link rel="canonical">`, when it has one.
   *
   * `undefined` for a document that declares none (every non-HTML document, and
   * any page missing a canonical). An absolute reference is then never self —
   * see `isSelfReference`.
   */
  readonly canonicalOrigin?: string;
  /** True when this document IS the pseudo-locale's. */
  readonly isPseudo: boolean;
  /** Every place this document named the pseudo tag. */
  readonly references: readonly LocaleReference[];
  /**
   * The `content` of every `<meta name="robots">`, in document order.
   *
   * Empty for a non-markup document, and for markup that declares none — which
   * for a pseudo page is itself the failure, so an absent tag and an
   * `index,follow` one are both caught.
   */
  readonly robots?: readonly string[];
}

/** What the catalog proved about this build, before any absence was asserted. */
export interface TransformEvidence {
  /** Every key in the pseudo catalog, `$`-prefixed metadata excluded. */
  readonly catalogKeys: number;
  /**
   * The SELECTION the evidence is drawn from: keys whose value carries no
   * `{placeholder}`, and so reaches the page verbatim.
   *
   * Reported because it is a denominator. A catalog in which every value is
   * parameterized has an empty selection, which is a different state from "the
   * catalog is an English copy" and must not be reported as one.
   */
  readonly comparableKeys: number;
  /** Of the selection: keys whose pseudo value DIFFERS from the default's. */
  readonly transformedKeys: number;
  /** Those whose transformed value was found verbatim in a pseudo document. */
  readonly renderedKeys: readonly string[];
  /** The document a rendered value was found in, when one was. */
  readonly foundIn?: string;
}

/** One leak. Names file, element and value, per the sweep's own contract. */
export interface LeakFinding extends LocaleReference {
  /** Why this reference is a leak, in the words a reader needs. */
  readonly reason: string;
}

/** The sweep's verdict. */
export interface LeakSweepReport {
  /**
   * `clean` — swept something and found no leak.
   * `leaked` — found at least one.
   * `unproven` — the positive precondition failed, so no absence below it means
   * anything. Deliberately NOT `clean`: this is the state a build whose locale
   * silently failed to emit lands in, and it must fail.
   */
  readonly status: 'clean' | 'leaked' | 'unproven';
  readonly pseudoTag: string;
  /** Documents swept, and the same figure split by kind — a denominator per kind. */
  readonly documents: number;
  readonly documentsByKind: Readonly<Record<SweptDocument['kind'], number>>;
  readonly pseudoDocuments: number;
  /** References to the tag found, across every document. */
  readonly references: number;
  readonly findings: readonly LeakFinding[];
  readonly evidence: TransformEvidence;
  /** A one-line verdict for a CI log; `formatReport` is the long form. */
  readonly message: string;
}

/**
 * A locale tag as it can legitimately appear in a document.
 *
 * Two separators, because Open Graph is not BCP 47: `og:locale` wants
 * `language_TERRITORY` (`en_XA`), and a sweep matching only the hyphen form
 * reads straight past the one metadata surface social crawlers actually consume
 * — which is exactly the surface a robots `noindex` does not protect.
 *
 * Bounded on both sides so `en-XA` does not match inside `en-XAB` or a
 * content-hashed asset name.
 */
export function localeTagPattern(tag: string): RegExp {
  const [language = '', region = ''] = tag.split('-');
  return new RegExp(`(?<![a-z0-9])${language}[-_]${region}(?![a-z0-9])`, 'gi');
}

/** Does this value name the pseudo tag, in either separator form? */
export function namesPseudoTag(value: string, tag: string): boolean {
  return localeTagPattern(tag).test(value);
}

/** The `language_TERRITORY` form Open Graph uses. */
export function openGraphForm(tag: string): string {
  return tag.replace('-', '_');
}

/** Where a value points: its origin when it carries one, and its path. */
interface ReferenceTarget {
  /** Present only for an absolute URL; `undefined` for a root-relative path. */
  readonly origin?: string;
  readonly pathname: string;
}

/** Resolve a value that is a URL or an absolute path; otherwise `undefined`. */
function resolveTarget(value: string): ReferenceTarget | undefined {
  const trimmed = value.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      return { origin: url.origin, pathname: url.pathname };
    } catch {
      return undefined;
    }
  }
  if (!trimmed.startsWith('/')) return undefined;
  return { pathname: trimmed.split(/[?#]/)[0] ?? trimmed };
}

/**
 * Does this reference name THIS document and nothing else?
 *
 * Two shapes qualify, and they are the two a page uses to describe itself:
 *
 *  - the bare tag, in either separator form — `lang`, `og:locale`, JSON-LD
 *    `inLanguage`;
 *  - a URL or path that resolves to EXACTLY this document — same origin, same
 *    pathname. The canonical, `og:url`, JSON-LD `url`.
 *
 * ## The route test is EQUALITY, and the Astro `base` is why it can be
 *
 * `base` and `outDir` move in lockstep (`astro.config.ts`): a sole frontend gets
 * `base: '/'` + `outDir: 'dist/'`, and two or more get `base: '/<name>'` +
 * `outDir: 'dist/<name>/'`. So the serving prefix is present in the emitted file
 * path AND in the emitted URL, and `selfPath` — derived from the file — already
 * carries it. `dist/main/en-XA/index.html` is served at `/main/en-XA/` and its
 * canonical reads `https://host/main/en-XA/`. The two agree exactly.
 *
 * An earlier version of this function believed the opposite ("the base is in the
 * URL and not in the file path") and compensated with a SUFFIX match plus an
 * occurrence count. That was exploitable and did not need to be: `/de/en-XA/`
 * and `https://evil.example/hidden/en-XA/` both end in `/en-XA/`, both carry the
 * tag exactly once, and both passed as "self" on `dist/en-XA/index.html` — which
 * is precisely the unlinked-path leak rule 3 exists to catch. Equality closes it
 * with no special case.
 *
 * ## The origin is checked, and FAIL-CLOSED
 *
 * Equality on the path alone would still admit `https://other.example/en-XA/`.
 * An absolute URL must therefore share this document's own origin, taken from
 * its `<link rel="canonical">`. When no canonical origin could be read, an
 * absolute URL is NOT self: a document whose own identity cannot be established
 * cannot vouch for a link.
 */
export function isSelfReference(value: string, document: SweptDocument, tag: string): boolean {
  return classifySelfReference(value, document, tag) === 'self';
}

/**
 * WHY a reference is or is not this document itself.
 *
 * Separate from the boolean because the three rejections have three different
 * causes and a reader has to be told which one. "Names something other than
 * itself" in front of a URL whose path is IDENTICAL to the page's own reads as a
 * broken gate: the reader compares the paths, sees them match, and stops
 * trusting the tool. This gate's whole value is that its message names what is
 * wrong.
 */
export type SelfReferenceVerdict =
  /** The document itself: the bare tag, or its exact origin + path. */
  | 'self'
  /** A different route — the unlinked-path leak rule 3 exists to catch. */
  | 'other-route'
  /** This document's route, on a different origin. */
  | 'other-origin'
  /** This document's route, but its OWN origin is unknown, so nothing is provable. */
  | 'unverifiable-origin'
  /** Not a URL or path at all: a bare mention of the tag in text or an attribute. */
  | 'not-a-reference';

export function classifySelfReference(
  value: string,
  document: SweptDocument,
  tag: string,
): SelfReferenceVerdict {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === tag.toLowerCase()) return 'self';
  if (trimmed.toLowerCase() === openGraphForm(tag).toLowerCase()) return 'self';

  const target = resolveTarget(trimmed);
  if (target === undefined) return 'not-a-reference';

  // Path first: when BOTH the path and the origin differ, the path is the more
  // fundamental thing to report — it is a genuinely different route.
  if (target.pathname.toLowerCase() !== document.selfPath.toLowerCase()) return 'other-route';
  if (target.origin === undefined) return 'self';
  if (document.canonicalOrigin === undefined) return 'unverifiable-origin';
  return target.origin === document.canonicalOrigin ? 'self' : 'other-origin';
}

/** The reason a reference is a leak, or `undefined` when it is legitimate. */
export function classifyReference(
  reference: LocaleReference,
  document: SweptDocument,
  tag: string,
): string | undefined {
  if (reference.surface === 'alternate') {
    return (
      `an alternate/discovery surface names the pseudo-locale — ${PSEUDO_LEAK_RULE} bars ` +
      `"${tag}" from every \`hreflang\` set and from \`og:locale:alternate\`, on every ` +
      'document including its own'
    );
  }
  if (!document.isPseudo) {
    return (
      `a non-pseudo document names the pseudo-locale — "${tag}" is a build-time ` +
      `provenance tag and ${PSEUDO_LEAK_RULE} keeps it off every surface a reader, ` +
      'crawler or operating system sees'
    );
  }
  const verdict = classifySelfReference(reference.value, document, tag);
  if (verdict === 'self') return undefined;

  if (verdict === 'other-origin') {
    return (
      `the pseudo document links to ITS OWN ROUTE ON ANOTHER ORIGIN — the path matches ` +
      `this document's (${document.selfPath}) and the ORIGIN is what differs: ` +
      `"${resolveTarget(reference.value)?.origin ?? '?'}" against this document's own ` +
      `"${document.canonicalOrigin ?? '?'}". Compare the origins, not the paths`
    );
  }

  if (verdict === 'not-a-reference') {
    // Neither a self-description nor a link: a bare mention of the tag in text
    // or in some other attribute. Worth its own wording, because "a reference to
    // any other ROUTE" in front of a text node sends the reader looking for a
    // URL that is not there.
    return (
      `the pseudo document names the tag somewhere that is neither its own ` +
      'self-description nor a link — a bare mention in text or an attribute. Only this ' +
      "page's own `lang`, canonical, `og:url`, `og:locale` and JSON-LD `inLanguage` may " +
      'carry it'
    );
  }

  if (verdict === 'unverifiable-origin') {
    return (
      `this document declares no usable <link rel="canonical">, so its own origin is unknown ` +
      `and an absolute reference to its route (${document.selfPath}) cannot be shown to be ` +
      'self. The canonical is the likely defect here, not the reference named above — fix ' +
      'that first and re-run'
    );
  }

  return (
    `the pseudo document names something OTHER than itself — a pseudo document may ` +
    `carry its own \`lang\`, canonical, \`og:locale\` and \`inLanguage\` (this document ` +
    `is ${document.selfPath}), but a reference to any other route publishes an ` +
    'otherwise-unlinked path'
  );
}

/**
 * Rule 2, as a finding: a pseudo HTML document that a crawler may index.
 *
 * Only HTML documents carry a robots meta, so an XML or text document is not
 * asked for one. A pseudo page with NO robots meta at all fails here, which is
 * the shape the check exists for — `noindex` arriving by default is exactly what
 * a refactor removes without noticing.
 */
export function classifyIndexability(
  document: SweptDocument,
  tag: string,
): LeakFinding | undefined {
  if (!document.isPseudo || document.kind !== 'html') return undefined;
  const robots = document.robots ?? [];
  if (robots.some((content) => /(^|[\s,])noindex([\s,]|$)/i.test(content))) return undefined;
  return {
    file: document.file,
    element: 'meta[name="robots"]',
    attribute: 'content',
    value: robots.length === 0 ? '(absent)' : robots.join(' | '),
    surface: 'document',
    reason:
      `a pseudo document is INDEXABLE — ${PSEUDO_LEAK_RULE} makes "${tag}" ` +
      'non-indexable, and `noindex` is the mechanism (a `robots.txt` `Disallow` ' +
      'defeats it: a disallowed URL is never fetched, so its `noindex` is never read)',
  };
}

/** Everything the sweep needs, once the driver has read the tree. */
export interface SweepInput {
  readonly pseudoTag: string;
  readonly documents: readonly SweptDocument[];
  readonly evidence: TransformEvidence;
}

/** Run the property over the swept tree. */
export function sweep({ pseudoTag, documents, evidence }: SweepInput): LeakSweepReport {
  const documentsByKind = { html: 0, xml: 0, text: 0 };
  for (const document of documents) documentsByKind[document.kind] += 1;

  const pseudoDocuments = documents.filter((document) => document.isPseudo).length;
  const references = documents.reduce((total, document) => total + document.references.length, 0);

  const findings: LeakFinding[] = [];
  for (const document of documents) {
    for (const reference of document.references) {
      const reason = classifyReference(reference, document, pseudoTag);
      if (reason !== undefined) findings.push({ ...reference, reason });
    }
    const indexable = classifyIndexability(document, pseudoTag);
    if (indexable !== undefined) findings.push(indexable);
  }

  const base = {
    pseudoTag,
    documents: documents.length,
    documentsByKind,
    pseudoDocuments,
    references,
    evidence,
  } as const;

  // PRECONDITION FIRST. Every rule above is an absence assertion, so a build
  // that emitted no pseudo page — or emitted one carrying an untransformed
  // English catalog — satisfies all of them while proving nothing. That state is
  // `unproven`, and it fails.
  const unproven = precondition({ documents: documents.length, pseudoDocuments, evidence });
  if (unproven !== undefined) {
    return { ...base, status: 'unproven', findings, message: unproven };
  }

  if (findings.length > 0) {
    return {
      ...base,
      status: 'leaked',
      findings,
      message:
        `${findings.length} leak(s) of "${pseudoTag}" across ${documents.length} document(s) ` +
        `(${describeKinds(documentsByKind)})`,
    };
  }

  return {
    ...base,
    status: 'clean',
    findings,
    message:
      `no leak of "${pseudoTag}" across ${documents.length} document(s) ` +
      `(${describeKinds(documentsByKind)}), of which ${pseudoDocuments} pseudo; ` +
      `${references} self-reference(s); ` +
      `${evidence.renderedKeys.length}/${evidence.transformedKeys} transformed catalog value(s) ` +
      `found rendered (selection: ${evidence.comparableKeys} of ${evidence.catalogKeys} ` +
      'catalog key(s) are placeholder-free)',
  };
}

/** The reason the precondition failed, or `undefined` when it held. */
function precondition(counts: {
  documents: number;
  pseudoDocuments: number;
  evidence: TransformEvidence;
}): string | undefined {
  if (counts.documents === 0) {
    return 'swept 0 documents — an assertion over an empty set passes for free. Build first (`pnpm build`)';
  }
  if (counts.pseudoDocuments === 0) {
    return (
      'the manifest declares a pseudo-locale but the build emitted no pseudo document — ' +
      'every exclusion below would pass against a locale that never rendered'
    );
  }
  if (counts.evidence.comparableKeys === 0) {
    // NOT the same state as an English copy, and reporting it as one would be a
    // false statement about the project's catalog: every value here carries a
    // `{placeholder}`, is substituted at render time, and so cannot be matched
    // verbatim against the page at all. The sweep has no instrument here, rather
    // than a verdict.
    return (
      `every one of the ${counts.evidence.catalogKeys} pseudo catalog value(s) carries a ` +
      '`{placeholder}`, so none reaches the page verbatim and the transform cannot be ' +
      'confirmed from the catalog. Add one placeholder-free message, or verify the ' +
      'pseudo build by hand'
    );
  }
  if (counts.evidence.transformedKeys === 0) {
    return (
      "the pseudo catalog is byte-equal to the default locale's for all " +
      `${counts.evidence.comparableKeys} placeholder-free key(s) (of ${counts.evidence.catalogKeys} ` +
      'total) — nothing was transformed, so a rendered pseudo page is indistinguishable from ' +
      'an English one. Run `pnpm i18n:pseudo`'
    );
  }
  if (counts.evidence.renderedKeys.length === 0) {
    return (
      `none of the ${counts.evidence.transformedKeys} transformed catalog value(s) — drawn from ` +
      `${counts.evidence.comparableKeys} placeholder-free key(s) of ${counts.evidence.catalogKeys} ` +
      'total — reached a rendered pseudo document: the catalog exists but the page is not ' +
      'built from it'
    );
  }
  return undefined;
}

function describeKinds(byKind: Readonly<Record<SweptDocument['kind'], number>>): string {
  return `${byKind.html} html, ${byKind.xml} xml, ${byKind.text} text`;
}

/** The long form: every finding with its file, element, attribute and value. */
export function formatReport(report: LeakSweepReport): string {
  const lines = [report.message];
  for (const finding of report.findings) {
    lines.push(
      `  ${finding.file}`,
      `    ${finding.element} ${finding.attribute}="${finding.value}"`,
      `    ${finding.reason}`,
    );
  }
  // The remedy rides on the FORMATTED report rather than on `report.message`,
  // which callers parse.
  if (report.status !== 'clean') lines.push(`  \u2192 ${LEAK_REMEDIES[report.status]}`);
  return lines.join('\n');
}
