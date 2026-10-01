import type { LocaleChoice } from '@/i18n/locale-choices.ts';

/**
 * The switcher's prop contract: the choices it offers, and nothing else.
 *
 * The page resolves them at build, `localeChoices(USER_FACING_LOCALES)`, and
 * passes them in (decisions.md PD-99). Each label is the language's ENDONYM from
 * the language registry, and resolving it in the island would bundle the
 * registry into it: measured, a two-locale page's JavaScript went from 22.3 KB
 * to 30.6 KB gzip, over its 25 KB budget. So the island imports neither the
 * registry nor `Intl.DisplayNames`; `src/scaffold/frontend-locale.test.ts` holds
 * it to that.
 *
 * A choice is safe to carry across the hydration boundary because it does not
 * depend on the active locale: an endonym is the same on every page. The active
 * locale itself is still NOT a prop. The switcher reads it from the message
 * runtime on whichever side is rendering, since a prop would carry the SERVER's
 * answer, and an island that hydrated under the wrong locale would have no way
 * to say so.
 */
export interface LocaleSwitcherProps {
  /** The user-facing locales, in declaration order, each named in itself. */
  readonly choices: readonly LocaleChoice[];
}

/**
 * One rendered entry of the switcher: a locale, named in itself, plus the
 * address it is offered at.
 *
 * Types only — no runtime code, so this file never enters the istanbul coverage
 * measure (mirroring how `.svelte`/`.astro` are excluded). See `./index.ts` for
 * the island ROI gate.
 */
export interface LocaleLink extends LocaleChoice {
  /**
   * The `href` the anchor carries — the locale's ROOT under the serving base,
   * never the current page's address.
   *
   * That is deliberate and it is the fallback half of the control. The anchor
   * is rendered identically on the server and on the client, so hydration
   * cannot mismatch it, and it navigates correctly with no JavaScript at all.
   * Carrying the reader's exact path, query and fragment is the enhancement the
   * click handler adds on top, out of values that only exist at click time.
   */
  readonly href: string;
}
