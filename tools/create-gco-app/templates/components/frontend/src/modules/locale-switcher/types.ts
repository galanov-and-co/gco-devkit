import type { LocaleChoice } from '@/i18n/locale-choices.ts';

/**
 * The switcher's prop contract: it has none.
 *
 * Declared rather than left implicit, and that is load-bearing. A Svelte
 * component that never calls `$props()` is typed `Record<string, any>` — the
 * widest type there is — so `LocaleSwitcher.unit.test.ts`'s "takes no props"
 * assertion would compile no matter what was passed and could never fail.
 * Annotating `$props()` with this is what gives that assertion something to
 * bite on.
 *
 * `Record<string, never>` and not `{}` or `Record<never, never>`, both of which
 * REDUCE to the empty object type: TypeScript assigns any object literal to
 * that, so the assertion would still never fail (measured). An index signature
 * whose value type is `never` is what makes `{ locale: 'de' }` a type error —
 * and `@typescript-eslint/no-empty-object-type` reports `{}` besides.
 *
 * Why no props at all: the switcher resolves the active locale itself, from the
 * message runtime, on whichever side is rendering. A prop would carry the
 * SERVER's answer across the hydration boundary, and an island that hydrated
 * under the wrong locale would then have no way to say so — the failure this
 * whole phase exists to make visible.
 */
export type LocaleSwitcherProps = Record<string, never>;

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
