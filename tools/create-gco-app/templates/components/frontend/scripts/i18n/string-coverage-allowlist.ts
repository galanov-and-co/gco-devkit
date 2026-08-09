/**
 * The string-coverage sweep's ALLOWLIST — the committed, reviewable exception
 * list (plan step 5.5).
 *
 * ## Why it lives here, as a TypeScript module beside the sweep
 *
 * The precedent copied is `scripts/template-unit-tests.ts`'s
 * `NEEDS_THE_GENERATED_PROJECT`: a reason is REQUIRED by the type, the mechanism
 * that consumes the list and the reasons live in one file, and a stale entry
 * fails rather than rotting. The precedent deliberately NOT copied is
 * `.axe.json`'s `exclude` array — it carries no reason per entry and nothing
 * fails when an exclusion stops matching, which is how an exception list becomes
 * a list of strings somebody silenced.
 *
 * A `.json` file would have cost the type-required `reason` and the docblock you
 * are reading. A CLI flag would have put the exceptions in a workflow file
 * nobody diffs.
 *
 * ## What the mechanism guarantees
 *
 *  - `reason` is **type-required**. There is no entry without one.
 *  - **Wildcards are rejected** at load (`validateAllowlist`), and a malformed
 *    allowlist exits 2 — "cannot answer" — not 1.
 *  - **A dead entry FAILS.** The check runs inside the sweep itself, because the
 *    sweep is already walking every pseudo document and is therefore the only
 *    place with a real denominator: an entry is live when it matched at least
 *    one locus that EXISTS in the built page. Matching an existing locus, rather
 *    than suppressing a finding, is deliberate — otherwise an entry would go
 *    dead the day a project's own name happened to contain no letters, and the
 *    gate would become name-dependent.
 *
 * ## The relationship to `local/no-hardcoded-user-string` (plan step 5.6)
 *
 * **An `eslint-disable`d literal is NOT automatically allowlisted here.** The two
 * exception lists are independent.
 *
 * *The cost, stated rather than argued away:* the same string can be exempted at
 * source and reported here, or exempted here and reported at source, and nothing
 * compares the two lists. They will drift.
 *
 * *The mitigation — and it is a mitigation, not a comparison gate, because it
 * does not compare the lists:*
 *
 *  1. An entry that exists BECAUSE of an `eslint-disable` must CITE that disable
 *     site in its `reason`, so the coupling is visible to a reviewer reading
 *     either end. (No entry below has that shape today, which is the point of 2.)
 *  2. `string-coverage-allowlist.unit.test.ts` asserts the day-zero template
 *     ships **zero** `no-hardcoded-user-string` disables. Both lists therefore
 *     start empty of shared entries and agreeing, and the first divergence is a
 *     deliberate act by a named author rather than an inherited condition.
 *
 * ## Every entry below is one of two strings
 *
 * The project's own NAME and the page DESCRIPTION. Both come from
 * `_index.meta.ts` and `package.json`'s `config.PROJECT_NAME` — page metadata,
 * **not** the catalog (VC #7) — which is why a pseudo page's metadata is
 * byte-identical to the default locale's and nothing about it is padded. The
 * `<h1>` says so in the template's own words: translating a product name is
 * wrong, and a catalog key whose value is identical in every locale is what
 * `portfolio/rules/i18n.md` §3's loanword clause exists to keep out.
 *
 * ## Classes that were designed for and need NO entry — recorded so nobody adds
 * a dead one
 *
 *  - **`Intl`-formatted values, counts and prices.** They leave a letter-free
 *    residue and are covered for free.
 *  - **The hybrid `og:image:alt` / `twitter:image:alt`**, where a catalog string
 *    wraps a non-catalog title: `[main — þŕéṽîéŵ îɱáĝé · · · · ]`. The bracket
 *    run encloses the interpolated name, so the residue is empty and the value
 *    passes for the RIGHT reason — the string IS catalog-sourced.
 *  - **`<meta>` machine values** — `viewport`, `og:url`, `og:locale`,
 *    `twitter:card` and the rest. They are classified `NON_COPY_META` in
 *    `string-coverage.ts` and never become a covered locus at all.
 *  - **`author`**, when `AUTHOR_NAME` is set. It is copy-bearing and will be
 *    reported the day a project sets it — correctly, since the project must then
 *    decide. An entry added now would match nothing and fail the dead-entry check.
 *
 * @see ./string-coverage.ts — the property, the buckets, and the dead-entry check
 */

import type { AllowlistEntry } from './string-coverage.ts';

export const STRING_COVERAGE_ALLOWLIST: readonly AllowlistEntry[] = [
  // ── The project's own name ────────────────────────────────────────────────
  {
    selector: 'h1',
    attribute: '#text',
    reason:
      "the site's own name, read from `pkg.config.PROJECT_NAME` — a proper noun the project " +
      'owner chose and the one visible string on the home page that must NOT go through the ' +
      'catalog (see the comment above `siteName` in `src/pages/<defaultLocale>/index.astro`). ' +
      'The selector is broad on purpose and its breadth is a stated cost: a project that adds ' +
      'its own hardcoded <h1> copy is exempted by it. Narrow it to that page the moment this ' +
      'template grows a second <h1>',
  },
  {
    selector: 'title',
    attribute: '#text',
    reason:
      'the document title, formatted from `_index.meta.ts` page metadata rather than the ' +
      "catalog (VC #7) — which is why a pseudo page's <title> is byte-identical to the " +
      "default locale's and nothing about it is padded",
  },
  {
    selector: 'meta[name="apple-mobile-web-app-title"]',
    attribute: 'content',
    reason: "the iOS home-screen label: the project's own name again, not catalog copy",
  },
  {
    selector: 'meta[property="og:title"]',
    attribute: 'content',
    reason: 'page metadata, not the catalog (VC #7)',
  },
  {
    selector: 'meta[property="og:site_name"]',
    attribute: 'content',
    reason: "the project's own name, from `pkg.config.PROJECT_NAME`",
  },
  {
    selector: 'meta[name="twitter:title"]',
    attribute: 'content',
    reason: 'page metadata, not the catalog (VC #7) — the same string as `og:title`',
  },

  // ── The page description ──────────────────────────────────────────────────
  {
    selector: 'meta[name="description"]',
    attribute: 'content',
    reason:
      'page metadata from `_index.meta.ts`, not the catalog (VC #7). The day-zero value is the ' +
      '`__PLACEHOLDER_SITE_DESCRIPTION__` sentinel the project owner replaces',
  },
  {
    selector: 'meta[property="og:description"]',
    attribute: 'content',
    reason: 'page metadata, not the catalog (VC #7) — the same string as `description`',
  },
  {
    selector: 'meta[name="twitter:description"]',
    attribute: 'content',
    reason: 'page metadata, not the catalog (VC #7) — the same string as `description`',
  },

  // ── Structured data ───────────────────────────────────────────────────────
  //
  // JSON-LD string leaves are addressed by JSON pointer rather than by attribute
  // name. Absolute-URL leaves and `@`-prefixed JSON-LD keywords are never
  // covered loci, so `$.url`, `$.@context` and `$.@type` need no entry.
  {
    selector: 'script[type="application/ld+json"]',
    attribute: '$.name',
    reason: 'the WebPage name — the page title again, page metadata rather than catalog copy',
  },
  {
    selector: 'script[type="application/ld+json"]',
    attribute: '$.description',
    reason: 'the WebPage description — page metadata, not the catalog (VC #7)',
  },
  {
    selector: 'script[type="application/ld+json"]',
    attribute: '$.publisher.name',
    reason: "the publishing organisation's name, from `pkg.config.PROJECT_NAME`",
  },
  {
    selector: 'script[type="application/ld+json"]',
    attribute: '$.inLanguage',
    reason:
      "a BCP 47 locale tag, not copy. Its CORRECTNESS is the leak sweep's " +
      '(`scripts/i18n/leak-sweep.ts` permits a pseudo document to name only itself), so it is ' +
      'exempted here rather than graded twice',
  },

  // ── Locale endonyms ───────────────────────────────────────────────────────
  {
    selector: 'a[hreflang]',
    attribute: '#text',
    // The switcher is mounted only above one user-facing locale, so on a DEFAULT
    // scaffold — one market plus the pseudo-locale — this surface does not exist
    // and the entry is INAPPLICABLE rather than dead. Without this, the sweep
    // reports a dead entry and exits 1 on every new project.
    requires: 'locale-switcher',
    reason:
      'locale endonyms in the switcher — `English`, `Deutsch`. Each is deliberately written in ' +
      'ITS OWN language, so it is the same string in every catalog and belongs in none: ' +
      '`src/i18n/locale-choices.ts` derives them from `Intl.DisplayNames` in the target locale, ' +
      "not from the message catalog. `portfolio/rules/i18n.md` §3's loanword clause is why",
  },
];
