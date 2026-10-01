/**
 * The pseudo-locale STRING-COVERAGE sweep — the PREDICATE half.
 *
 * DOM-free on purpose, exactly as `./leak-sweep.ts` is: everything with a
 * decision in it lives here, over plain data, so it is testable without a parser
 * and without a build. `./string-coverage-scan.ts` is the driver that turns a
 * built `dist/` tree into that data, and `./string-coverage-cli.ts` is the exit
 * code CI reads.
 *
 * ## The defect class this owns, and nothing else does
 *
 * The pseudo transform is a PROVENANCE TAG on rendered text: every catalog value
 * comes back accented, padded and wrapped in `[…]`. So on a pseudo page, a
 * string that is NOT bracket-delimited never reached the catalog — it was
 * written as a literal in markup, concatenated at runtime, or fetched and
 * rendered raw.
 *
 * That is the one defect class no other gate in this plan can see. The leak
 * sweep matches the locale TAG and says so explicitly; `catalog-parity` compares
 * key sets; `gco-doctor` reconciles declarations. None of them reads the text on
 * the page.
 *
 * ## Its relationship to `local/no-hardcoded-user-string` (plan step 5.6)
 *
 * That ESLint rule enforces the SAME property at SOURCE level, over the same
 * five user-facing attributes (`alt`, `aria-label`, `label`, `placeholder`,
 * `title` — reproduced at `USER_FACING_ATTRIBUTES` below, deliberately, because
 * a template cannot import from `packages/eslint-rules`). This sweep enforces it
 * over the RENDERED page, which is where a literal that arrived through an
 * expression, a third-party component or server data becomes visible.
 *
 * **The two exception lists are INDEPENDENT, and that is a decision, not an
 * oversight.** An `eslint-disable-next-line local/no-hardcoded-user-string` does
 * NOT allowlist the rendered string here. See the module's own allowlist
 * (`./string-coverage-allowlist.ts`) for what that costs and the mitigation that
 * bounds it.
 *
 * ## The property, stated so an empty page cannot satisfy it
 *
 * Every COVERED LOCUS on a pseudo document is bracket-delimited — meaning that
 * once every `[…]` run is removed, no letter is left. Stated that way rather
 * than "the value starts with `[`" because a template legitimately composes:
 * Svelte's `{label}: {count}` renders `[Çöûñţ ·]: 0`, whose residue is `: 0` and
 * carries no letter. A partially-hardcoded `[Çöûñţ ·] items` leaves `items` and
 * is reported, which is the whole point.
 *
 * Numbers survive for free and need no exception: `Intl`-formatted values,
 * counts and prices leave a letter-free residue. An allowlist entry for them
 * would be a DEAD entry, and dead entries fail here.
 *
 * ## And it is SELF-PROVING (plan step 5.7)
 *
 * "No uncovered locus" is an absence assertion, and a build whose pseudo catalog
 * was replaced with an English copy satisfies it just as happily as a correct
 * one — there is simply nothing bracketed to compare against. So the sweep first
 * proves it had an instrument: at least one pseudo document, at least one
 * covered locus, and at least one BRACKETED locus. Zero of any of those is
 * `unproven`, which FAILS. It is never reported as clean.
 *
 * @see ./leak-sweep.ts — the sibling sweep, which matches the TAG and never the strings
 * @see ./string-coverage-allowlist.ts — the committed exception list and its reasons
 */

/** The rule every finding in this file cites. */
export const STRING_COVERAGE_RULE = 'portfolio/rules/i18n.md §2';

/**
 * What to DO about each failing status, printed with the report.
 *
 * The two need opposite remedies for the same reason the leak sweep's do:
 * `uncovered` is a string that never reached the catalog, `unproven` is a build
 * that carried no transformed catalog for the sweep to grade at all.
 */
export const COVERAGE_REMEDIES: Readonly<Record<'uncovered' | 'unproven', string>> = {
  uncovered:
    'each finding names the file, element and value. An `uncovered` locus is a string that ' +
    'never reached the catalog: move it into messages/<default>.json and render it through ' +
    'the message runtime — or, when it is legitimately not catalog-sourced, add an entry with ' +
    'a reason to scripts/i18n/string-coverage-allowlist.ts. A `dead-entry` finding is the ' +
    'reverse: an allowlist entry that matched nothing, so delete it. See the project README, ' +
    '"Locales and the pseudo-locale"',
  unproven:
    'the build carried no transformed pseudo page, so a clean result here would mean nothing. ' +
    'Run `pnpm i18n:pseudo && pnpm build`, then re-run `pnpm i18n:string-coverage`',
};

/**
 * The five attributes `portfolio/rules/i18n.md` §2 calls user-facing.
 *
 * The set `local/no-hardcoded-user-string` enforces at source
 * level (`packages/eslint-rules/src/plugin/rules/no-hardcoded-user-string.ts`,
 * `USER_FACING_ATTRIBUTES`), less React Native's `accessibilityLabel` and
 * `accessibilityHint`, which the rule also grades and which a rendered web page
 * never carries. Restated rather than imported because a scaffolded
 * project's `scripts/` cannot import from devkit's `packages/` — the template is
 * not a package. The two lists agreeing is what makes 5.6's "same property, two
 * levels" claim true rather than approximate, so the two FILES are read and
 * compared — by `acceptance/tests/devkit-user-facing-attributes.unit.test.ts` in
 * devkit, which is the only place both trees exist. `./string-coverage.unit.test.ts`
 * pins this set alone; running inside a generated project, it has no
 * `packages/` to compare against.
 */
export const USER_FACING_ATTRIBUTES: readonly string[] = [
  'alt',
  'aria-label',
  'label',
  'placeholder',
  'title',
];

/**
 * `<meta>` names/properties whose `content` renders as human-readable PROSE.
 *
 * Every entry carries the surface it reaches, because "why is this covered" is
 * the question a reader asks first.
 */
export const COPY_BEARING_META: Readonly<Record<string, string>> = {
  description: 'the search-result snippet',
  author: 'a byline, rendered by readers and some search surfaces',
  'apple-mobile-web-app-title': 'the home-screen label on iOS',
  'og:title': 'the headline of a social unfurl card',
  'og:description': 'the body of a social unfurl card',
  'og:site_name': 'the site attribution on a social unfurl card',
  'og:image:alt': 'the alt text of the unfurl image, read by screen readers',
  'twitter:title': 'the headline of a Twitter card',
  'twitter:description': 'the body of a Twitter card',
  'twitter:image:alt': 'the alt text of a Twitter card image',
};

/**
 * `<meta>` names/properties whose `content` is a MACHINE value.
 *
 * A URL, a tag, a dimension, a directive, a colour, an `@handle`. None of these
 * is copy, so none is a covered locus and none needs an allowlist entry.
 */
export const NON_COPY_META: Readonly<Record<string, string>> = {
  viewport: 'a layout directive',
  generator: 'the build tool that emitted the page',
  robots: 'a crawler directive',
  'theme-color': 'a colour',
  'og:type': 'an Open Graph object type',
  'og:url': 'a URL',
  'og:image': 'a URL',
  'og:image:url': 'a URL',
  'og:image:width': 'a pixel dimension',
  'og:image:height': 'a pixel dimension',
  'og:locale': 'a locale tag — the leak sweep owns its correctness',
  'og:locale:alternate': 'a locale tag — the leak sweep owns its correctness',
  'twitter:card': 'a Twitter card type',
  'twitter:image': 'a URL',
  'twitter:site': 'an @handle',
  'twitter:creator': 'an @handle',
};

/** Where a covered value sits. Reported, so a zero in one kind is visible. */
export type LocusKind = 'text' | 'attribute' | 'title' | 'meta' | 'json-ld';

/** One value on a pseudo document that the sweep grades. */
export interface CoveredLocus {
  /** Path relative to `dist/`. */
  readonly file: string;
  /** A locator a reader can find it by: `meta[property="og:title"]`, `h1 (#1)`. */
  readonly element: string;
  /** `#text`, an attribute name, or a JSON pointer for a JSON-LD leaf. */
  readonly attribute: string;
  /** The value exactly as emitted. */
  readonly value: string;
  readonly kind: LocusKind;
  /**
   * Indices into the allowlist of every entry that matched this locus.
   *
   * Resolved by the DRIVER, which is the half that has a DOM and can evaluate a
   * CSS selector. This module counts; it does not match.
   */
  readonly allowlistMatches: readonly number[];
}

/** A `<meta>` the driver could not classify — neither bucket names it. */
export interface UnclassifiedMeta {
  readonly file: string;
  readonly name: string;
  readonly content: string;
}

/**
 * A structural precondition an allowlist entry can depend on.
 *
 * **One member, deliberately.** This is not a general escape hatch from the
 * dead-entry check — it exists because exactly one exempted surface is
 * CONDITIONAL on the project's shape rather than always present, and on the
 * projects where it is absent the entry is inapplicable rather than dead.
 *
 * `locale-switcher`: the switcher is mounted only when the project declares MORE
 * THAN ONE user-facing locale (`src/pages/<default>/index.astro`'s scaffold-time
 * mount guard, which exists so a single-market project does not pay 2.2 kB for a
 * one-option control). A DEFAULT scaffold declares one market locale plus the
 * pseudo-locale, so it mounts no switcher and emits no `a[hreflang]` endonym —
 * and an entry exempting endonyms would be reported DEAD on every new project.
 *
 * The precondition is resolved from the DECLARATION — the same INPUT the mount
 * guard reads — never from "did the element turn up", which would be circular
 * and would silence a genuinely dead entry.
 *
 * It is nonetheless a SECOND IMPLEMENTATION of that guard's threshold, not the
 * same one: the guard is an Eta condition the scaffolder evaluates while
 * rendering the page, this is TypeScript evaluated at sweep time, and neither
 * tree can import the other. The two are held to one number by a gate —
 * `acceptance/tests/devkit-switcher-precondition.unit.test.ts` in the
 * scaffolder's own repository, which reads each threshold out of its own source
 * — exactly as `locale-tag.ts` and `pseudo-locale.ts` are held.
 */
export type AllowlistPrecondition = 'locale-switcher';

/** One entry in the committed allowlist. */
export interface AllowlistEntry {
  /**
   * A CSS selector the element must match. No wildcards — see
   * `validateAllowlist`.
   */
  readonly selector: string;
  /**
   * The exact locus: `#text`, an attribute name, or a JSON pointer. Omitted
   * means "any locus on a matching element", which is deliberately still
   * narrower than a wildcard selector.
   */
  readonly attribute?: string;
  /**
   * Why this string is legitimately not catalog-sourced. Type-required: an
   * exception nobody had to justify is how an allowlist becomes a list of
   * strings someone silenced.
   */
  readonly reason: string;
  /**
   * A structural condition without which the exempted surface does not exist on
   * this project. When it is unmet the entry is INAPPLICABLE: not counted live,
   * and not reported dead.
   */
  readonly requires?: AllowlistPrecondition;
}

/** One thing wrong. `dead-entry` and `unclassified-meta` are gate defects, not page defects. */
export type FindingKind = 'uncovered' | 'dead-entry' | 'unclassified-meta';

export interface CoverageFinding {
  readonly kind: FindingKind;
  readonly file: string;
  readonly element: string;
  readonly attribute: string;
  readonly value: string;
  readonly reason: string;
}

/** Every denominator the sweep reports. A count of zero is a result, not a silence. */
export interface CoverageCounts {
  readonly documents: number;
  readonly pseudoDocuments: number;
  /** Covered loci examined across every pseudo document. */
  readonly loci: number;
  readonly lociByKind: Readonly<Record<LocusKind, number>>;
  /** Of those, the ones whose residue carries no letter. */
  readonly bracketed: number;
  /** Of those, the ones suppressed by an allowlist entry. */
  readonly allowlisted: number;
  /** `<meta content>` elements seen, and how they split. */
  readonly metasSeen: number;
  readonly metasCopyBearing: number;
  readonly metasNonCopy: number;
  /** Allowlist entries declared, and how many matched at least one locus. */
  readonly allowlistEntries: number;
  readonly allowlistMatched: number;
  /** Of those, entries whose precondition is unmet on this project. */
  readonly allowlistInapplicable: number;
  /** User-facing locales declared — what the `locale-switcher` precondition reads. */
  readonly userFacingLocales: number;
}

export interface StringCoverageReport {
  /**
   * `clean` — graded something and every locus is catalog-sourced or allowlisted.
   * `uncovered` — at least one finding.
   * `unproven` — the self-proof failed, so no absence below it means anything.
   * Deliberately NOT `clean`; it fails.
   */
  readonly status: 'clean' | 'uncovered' | 'unproven';
  readonly pseudoTag: string;
  readonly counts: CoverageCounts;
  readonly findings: readonly CoverageFinding[];
  /** A one-line verdict for a CI log; `formatReport` is the long form. */
  readonly message: string;
}

/**
 * Everything between a `[` and the next `]`, removed.
 *
 * Non-greedy and unanchored, so a value composed of several catalog fragments
 * (`[a] · [b]`) loses all of them. An unterminated `[` removes nothing, which is
 * fail-closed: a truncated bracket run is a transform defect and the residue
 * must be reported rather than swallowed.
 */
export function bracketResidue(value: string): string {
  return value.replace(/\[[^\]]*\]/gu, '');
}

/** Does this value carry text that never reached the catalog? */
export function residueHasLetters(value: string): boolean {
  return /\p{L}/u.test(bracketResidue(value));
}

/** Is any part of this value bracket-delimited? The self-proof's numerator. */
export function isBracketed(value: string): boolean {
  return /\[[^\]]*\]/u.test(value);
}

/**
 * Reject an allowlist that cannot be reviewed.
 *
 * Throws rather than reporting a finding: a malformed allowlist means the
 * sweep's verdict is not trustworthy in either direction, which is the
 * `unable to answer` state the CLI maps to exit 2 — not the `found a defect`
 * state it maps to exit 1.
 *
 * **Wildcards are rejected** because a wildcard selector silences a CLASS of
 * strings rather than a named one, and the dead-entry check below cannot see the
 * difference: `*` matches every element forever, so it is permanently live while
 * exempting everything.
 */
export function validateAllowlist(allowlist: readonly AllowlistEntry[]): void {
  const problems: string[] = [];
  allowlist.forEach((entry, index) => {
    const at = `allowlist[${index}]`;
    if (entry.selector.trim() === '') problems.push(`${at}: empty selector`);
    if (entry.selector.includes('*')) {
      problems.push(`${at}: wildcard selector \`${entry.selector}\` — name the element`);
    }
    if (entry.attribute?.includes('*') === true) {
      problems.push(`${at}: wildcard attribute \`${entry.attribute}\` — name the locus`);
    }
    if (entry.reason.trim() === '') {
      problems.push(
        `${at} (\`${entry.selector}\`): empty reason — say why this is not catalog-sourced`,
      );
    }
  });
  if (problems.length > 0) {
    throw new Error(`string-coverage-allowlist.ts is not reviewable:\n  ${problems.join('\n  ')}`);
  }
}

/** Everything the sweep needs, once the driver has read the tree. */
export interface CoverageInput {
  readonly pseudoTag: string;
  readonly documents: number;
  readonly pseudoDocuments: number;
  readonly loci: readonly CoveredLocus[];
  readonly unclassifiedMetas: readonly UnclassifiedMeta[];
  readonly metasSeen: number;
  readonly metasCopyBearing: number;
  readonly metasNonCopy: number;
  readonly allowlist: readonly AllowlistEntry[];
  /**
   * How many USER-FACING locales the project declares — the declared list minus
   * the pseudo-locale. Read only by the `locale-switcher` precondition, and read
   * from the declaration rather than from the page.
   */
  readonly userFacingLocales: number;
}

/** True when a project of this shape does not carry the surface the entry exempts. */
function preconditionUnmet(entry: AllowlistEntry, input: CoverageInput): boolean {
  return entry.requires === 'locale-switcher' && input.userFacingLocales < 2;
}

/** Run the property over the graded tree. */
export function coverage(input: CoverageInput): StringCoverageReport {
  const lociByKind: Record<LocusKind, number> = {
    text: 0,
    attribute: 0,
    title: 0,
    meta: 0,
    'json-ld': 0,
  };
  for (const locus of input.loci) lociByKind[locus.kind] += 1;

  const matchedEntries = new Set<number>();
  for (const locus of input.loci)
    for (const index of locus.allowlistMatches) matchedEntries.add(index);

  const bracketed = input.loci.filter((locus) => isBracketed(locus.value)).length;
  const allowlisted = input.loci.filter((locus) => locus.allowlistMatches.length > 0).length;

  const findings: CoverageFinding[] = [];

  for (const locus of input.loci) {
    if (locus.allowlistMatches.length > 0) continue;
    if (!residueHasLetters(locus.value)) continue;
    findings.push({
      kind: 'uncovered',
      file: locus.file,
      element: locus.element,
      attribute: locus.attribute,
      value: locus.value,
      reason:
        `this ${locus.kind} on a PSEUDO document is not catalog-sourced — every catalog value ` +
        `comes back wrapped in \`[…]\`, and removing every bracketed run here still leaves ` +
        `"${bracketResidue(locus.value).trim()}". ${STRING_COVERAGE_RULE} requires user-facing ` +
        'text to resolve through the message catalog. Move it there, or — if it genuinely ' +
        'cannot be translated — add it to `scripts/i18n/string-coverage-allowlist.ts` with a reason',
    });
  }

  // THE DEAD-ENTRY CHECK, run HERE rather than in a test of its own: this sweep
  // already walks every pseudo document, so it is the one place with a real
  // denominator to count matches against. A test asserting "the allowlist is
  // sound" without a page in front of it can only re-read the file.
  input.allowlist.forEach((entry, index) => {
    if (matchedEntries.has(index)) return;
    // Inapplicable, not dead: the surface this entry exempts does not exist on a
    // project of this shape, so its absence says nothing about the entry.
    if (preconditionUnmet(entry, input)) return;
    findings.push({
      kind: 'dead-entry',
      file: '(allowlist)',
      element: entry.selector,
      attribute: entry.attribute ?? '(any locus)',
      value: entry.reason,
      reason:
        `this allowlist entry matched NOTHING across ${input.pseudoDocuments} pseudo ` +
        `document(s) and ${input.loci.length} covered locus(es). The surface it exempts is ` +
        'gone, or its selector no longer matches — either way the exemption is unreviewable ' +
        'and must be deleted rather than carried',
    });
  });

  for (const meta of input.unclassifiedMetas) {
    findings.push({
      kind: 'unclassified-meta',
      file: meta.file,
      element: `meta[${meta.name}]`,
      attribute: 'content',
      value: meta.content,
      reason:
        `this <meta> is in neither COPY_BEARING_META nor NON_COPY_META in ` +
        '`scripts/i18n/string-coverage.ts`, so the sweep does not know whether its content is ' +
        'prose a reader sees or a machine value. Classify it in one bucket or the other — or, ' +
        'where it carries no `name`, `property`, `itemprop` or `http-equiv` to be classified ' +
        'BY, give it one, because a <meta content> keyed by nothing renders nowhere. Leaving ' +
        'it unclassified is how a new copy-bearing metadata surface goes ungraded',
    });
  }

  const counts: CoverageCounts = {
    documents: input.documents,
    pseudoDocuments: input.pseudoDocuments,
    loci: input.loci.length,
    lociByKind,
    bracketed,
    allowlisted,
    metasSeen: input.metasSeen,
    metasCopyBearing: input.metasCopyBearing,
    metasNonCopy: input.metasNonCopy,
    allowlistEntries: input.allowlist.length,
    allowlistMatched: matchedEntries.size,
    allowlistInapplicable: input.allowlist.filter((entry) => preconditionUnmet(entry, input))
      .length,
    userFacingLocales: input.userFacingLocales,
  };

  // SELF-PROOF FIRST (5.7). Every assertion above is an absence assertion, and a
  // build carrying an untransformed English catalog satisfies all of them while
  // proving nothing.
  const unproven = selfProof(counts);
  if (unproven !== undefined)
    return { status: 'unproven', pseudoTag: input.pseudoTag, counts, findings, message: unproven };

  if (findings.length > 0) {
    return {
      status: 'uncovered',
      pseudoTag: input.pseudoTag,
      counts,
      findings,
      message: `${findings.length} finding(s) — ${describe(counts)}`,
    };
  }

  return {
    status: 'clean',
    pseudoTag: input.pseudoTag,
    counts,
    findings,
    message: `every user-facing string is catalog-sourced or allowlisted — ${describe(counts)}`,
  };
}

/** The reason the self-proof failed, or `undefined` when it held. */
function selfProof(counts: CoverageCounts): string | undefined {
  if (counts.documents === 0) {
    return 'swept 0 documents — an assertion over an empty set passes for free. Build first (`pnpm build`)';
  }
  if (counts.pseudoDocuments === 0) {
    return (
      'the manifest declares a pseudo-locale but the build emitted no pseudo document — ' +
      'every coverage assertion below would pass against a locale that never rendered'
    );
  }
  if (counts.loci === 0) {
    return (
      `${counts.pseudoDocuments} pseudo document(s) yielded 0 covered loci — no text node, ` +
      'no user-facing attribute, no copy-bearing <meta>. There is nothing here to grade, and ' +
      'a page with no strings passes a string sweep for free'
    );
  }
  if (counts.bracketed === 0) {
    return (
      `not one of the ${counts.loci} covered locus(es) on ${counts.pseudoDocuments} pseudo ` +
      'document(s) is bracket-delimited — the pseudo catalog is an English copy, or the page ' +
      'is not built from it. Run `pnpm i18n:pseudo` and rebuild; until then every coverage ' +
      'verdict below is meaningless, because there is no provenance tag to look for'
    );
  }
  return undefined;
}

function describe(counts: CoverageCounts): string {
  return (
    `${counts.loci} covered locus(es) (${counts.lociByKind.text} text, ` +
    `${counts.lociByKind.attribute} attribute, ${counts.lociByKind.title} title, ` +
    `${counts.lociByKind.meta} meta, ${counts.lociByKind['json-ld']} json-ld) across ` +
    `${counts.pseudoDocuments} pseudo document(s) of ${counts.documents} swept; ` +
    `${counts.bracketed} bracketed, ${counts.allowlisted} allowlisted ` +
    `(${counts.allowlistMatched}/${counts.allowlistEntries} entries live, ` +
    `${counts.allowlistInapplicable} inapplicable at ${counts.userFacingLocales} ` +
    `user-facing locale(s)); ` +
    `${counts.metasSeen} <meta content> seen (${counts.metasCopyBearing} copy-bearing, ` +
    `${counts.metasNonCopy} machine)`
  );
}

/** The long form: every finding with its file, element, locus and value. */
export function formatReport(report: StringCoverageReport): string {
  const lines = [report.message];
  for (const finding of report.findings) {
    lines.push(
      `  [${finding.kind}] ${finding.file}`,
      `    ${finding.element} ${finding.attribute}="${finding.value}"`,
      `    ${finding.reason}`,
    );
  }
  // The remedy rides on the FORMATTED report rather than on `report.message`,
  // which callers parse.
  if (report.status !== 'clean') lines.push(`  \u2192 ${COVERAGE_REMEDIES[report.status]}`);
  return lines.join('\n');
}
