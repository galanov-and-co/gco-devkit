/**
 * The private-use-region predicate, and the bounds `portfolio/rules/i18n.md` §1 puts
 * on a declared pseudo-locale.
 *
 * `parity/pseudo-locale.unit.test.ts` holds its predicate to the frontend
 * template's `isPseudoLocale` by value and counts the implementations under
 * `tools/`; `gco-doctor` keeps its own.
 */

/**
 * Region subtags ISO 3166-1 reserves for private use, which is where every
 * pseudo-locale lives: `AA`, `QM`–`QZ`, `XA`–`XZ`, `ZZ`.
 *
 * Matching the RANGE rather than the two tags CLDR happens to ship (`en-XA`
 * accented, `ar-XB` bidi) is the difference between a rule and a denylist. A
 * project that generates its own `de-XA` gets the same treatment without an
 * edit here, and no real market can ever fall into it — the range exists
 * precisely because ISO will never assign from it.
 */
const PRIVATE_USE_REGION = /^(?:AA|Q[M-Z]|X[A-Z]|ZZ)$/;

/**
 * The one region subtag `portfolio/rules/i18n.md` §1 sanctions for a DECLARED
 * pseudo-locale. `PRIVATE_USE_REGION` is wider on purpose — it is what
 * RECOGNIZES a pseudo-locale wherever one turns up — while a declaration is
 * held to the single generated one, so `ar-XB`, `fr-QM`, `pt-AA` and `es-ZZ`
 * are recognized and then rejected rather than silently declared.
 */
const SANCTIONED_PSEUDO_REGION = 'XA';

/**
 * The default locale a declared pseudo-locale requires. Fixed, and not a
 * derivation: `Intl.getCanonicalLocales('pt-BR-XA')` throws, `isPseudoLocale`
 * catches the throw and answers `false`, and every filter downstream would then
 * fail OPEN on such a project.
 */
const PSEUDO_LOCALE_DEFAULT = 'en';

/**
 * The one pseudo-locale tag a scaffolded project declares.
 *
 * COMPOSED from the two bounds above rather than written out, so a declaration
 * built with it satisfies §1's region bound and its default-locale bound by
 * construction — the alternative is a third literal that can drift from either.
 *
 * Both packages read it, which is why it lives in the byte-duplicated file
 * rather than in one of them: `create-gco-app` appends it to the declaration a
 * scaffold emits, and `gco-doctor` recognizes the resulting declaration as the
 * one a fresh scaffold produces.
 */
export const PSEUDO_LOCALE_TAG = `${PSEUDO_LOCALE_DEFAULT}-${SANCTIONED_PSEUDO_REGION}`;

/**
 * True for a pseudo-locale — a mechanically generated catalog used to find
 * untranslated strings and clipped layouts, never a language anyone reads.
 *
 * A tag that does not parse is not a pseudo-locale: it is a malformed tag, and
 * `locale-tag.ts` is what rejects those.
 */
export function isPseudoLocale(tag: string): boolean {
  let region: string | undefined;
  try {
    region = new Intl.Locale(tag).region;
  } catch {
    return false;
  }
  return region !== undefined && PRIVATE_USE_REGION.test(region);
}

/**
 * The declared locales, minus any pseudo-locale — the USER-FACING view
 * `portfolio/rules/i18n.md` §1 makes every reader-, crawler- and OS-visible surface
 * derive from.
 *
 * Both packages call it: the scaffolder narrows its render-time locale lists
 * with it, and `gco-doctor` resolves the mobile surfaces' expected list from it.
 * It is covered by the parity gates' verdict table, so the narrowing and the
 * predicate cannot disagree.
 */
export function userFacingLocales(locales: readonly string[]): string[] {
  return locales.filter((tag) => !isPseudoLocale(tag));
}

/** One violated bound, keyed so a caller can assert on the bound rather than on prose. */
export interface PseudoLocaleViolation {
  readonly code:
    | 'multiple-pseudo-locales'
    | 'unsanctioned-pseudo-region'
    | 'pseudo-default-locale'
    | 'non-en-default-with-pseudo-locale'
    | 'pseudo-locale-before-default';
  readonly message: string;
  readonly action: string;
}

/**
 * Check a declaration against §1's bounds on a pseudo-locale. Returns every
 * bound it violates; an empty array is a conforming declaration.
 *
 * Each bound exists for a measured reason, not for tidiness:
 *
 *  - **At most one.** Two pseudo-locales mean two catalogs to keep generated and
 *    two routes to keep out of every user-facing surface, for one defect class.
 *  - **Region `XA`.** The generator produces exactly one transform. `ar-XB` is
 *    the bidi pseudo-locale and nothing generates it here.
 *  - **The default is `en`, and is never itself a pseudo-locale.** A pseudo
 *    default routes every unnegotiated request at mangled copy; a non-`en`
 *    default makes the fixed `en-XA` tag a locale of a language the project does
 *    not ship.
 *  - **Listed after the default.** Negotiation falls back to the FIRST
 *    language-subtag match in declaration order, so `en` preceding `en-XA` is
 *    what stops every `en-*` header resolving to the pseudo-locale. This bound —
 *    not the one above it — is what makes the common case safe.
 */
export function checkPseudoLocaleBounds(declared: {
  readonly defaultLocale: string;
  readonly locales: readonly string[];
}): PseudoLocaleViolation[] {
  const violations: PseudoLocaleViolation[] = [];
  const pseudo = declared.locales.filter((tag) => isPseudoLocale(tag));

  if (declared.locales.some((tag) => isPseudoLocale(tag) && tag === declared.defaultLocale)) {
    violations.push({
      code: 'pseudo-default-locale',
      message: `i18n.defaultLocale "${declared.defaultLocale}" is a pseudo-locale`,
      action: `Point i18n.defaultLocale at a market locale — a pseudo-locale is generated copy, not a language`,
    });
  }

  if (pseudo.length === 0) return violations;

  if (pseudo.length > 1) {
    violations.push({
      code: 'multiple-pseudo-locales',
      message: `i18n.locales declares ${pseudo.length} pseudo-locales (${pseudo.join(', ')}); at most one is allowed`,
      action: `Keep one pseudo-locale in i18n.locales and remove ${pseudo.slice(1).join(', ')}`,
    });
  }

  for (const tag of pseudo) {
    let region: string | undefined;
    try {
      region = new Intl.Locale(tag).region;
    } catch {
      region = undefined;
    }
    if (region !== SANCTIONED_PSEUDO_REGION) {
      violations.push({
        code: 'unsanctioned-pseudo-region',
        message: `i18n.locales declares the pseudo-locale "${tag}", whose region subtag is not "${SANCTIONED_PSEUDO_REGION}"`,
        action: `Remove "${tag}" from i18n.locales — the only declarable pseudo-locale has region "${SANCTIONED_PSEUDO_REGION}"`,
      });
    }
  }

  if (declared.defaultLocale !== PSEUDO_LOCALE_DEFAULT) {
    violations.push({
      code: 'non-en-default-with-pseudo-locale',
      message: `i18n.locales declares a pseudo-locale (${pseudo.join(', ')}) while i18n.defaultLocale is "${declared.defaultLocale}", not "${PSEUDO_LOCALE_DEFAULT}"`,
      action: `Remove the pseudo-locale from i18n.locales, or set i18n.defaultLocale to "${PSEUDO_LOCALE_DEFAULT}"`,
    });
  }

  const defaultIndex = declared.locales.indexOf(declared.defaultLocale);
  for (const tag of pseudo) {
    if (defaultIndex !== -1 && declared.locales.indexOf(tag) < defaultIndex) {
      violations.push({
        code: 'pseudo-locale-before-default',
        message: `i18n.locales lists the pseudo-locale "${tag}" before the default locale "${declared.defaultLocale}"`,
        action: `Move "${tag}" after "${declared.defaultLocale}" in i18n.locales — negotiation takes the first language-subtag match in declaration order`,
      });
    }
  }

  return violations;
}
