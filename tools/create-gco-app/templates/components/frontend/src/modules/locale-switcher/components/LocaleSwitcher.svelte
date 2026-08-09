<!--
  The language switcher (part of `src/modules/locale-switcher/`).

  Runes only (Svelte 5 `$state`/`$derived`/`$props`); never legacy `export let`
  / `$:`. The island ROI gate — why this is an island at all, and what it would
  cost as an inline `<script>` — is in `../index.ts`.

  Takes NO props, on purpose. Everything it needs it resolves itself: the
  declared locales from the scaffolder-rendered module, and the ACTIVE locale
  from the message runtime, on whichever side is rendering. A prop would carry
  the server's answer across the hydration boundary, and an island that hydrated
  under the wrong locale would have no way to say so — the same reason
  `../../counter/components/Counter.svelte` resolves its own label.
-->
<script lang="ts">
  import { localeChoices } from '@/i18n/locale-choices.ts';
  import { basePrefixFromBaseUrl, swapLocaleInPath } from '@/i18n/locale-path.ts';
  import { localeCookie } from '@/i18n/locale-preference.ts';
  import { LOCALES, USER_FACING_LOCALES } from '@/i18n/locales.ts';

  import type { LocaleLink, LocaleSwitcherProps } from '../types';

  // Last, and it stays last: `src/paraglide/` is generated and gitignored, so
  // `import/order` cannot resolve it, ranks it below the relative import, and
  // eslint-plugin-import's fixer THROWS on ESLint 10 rather than reporting —
  // `eslint .` aborts at exit 2 with a TypeError and no report for any file.
  // See `../../counter/components/Counter.unit.test.ts` for the full account.
  import { m } from '@/paraglide/messages.js';
  import { getLocale } from '@/paraglide/runtime.js';

  // Declaring the (empty) prop contract is the point: without a TYPED
  // `$props()` Svelte widens this component's props to `Record<string, any>`,
  // and the "takes no props" assertion in the unit test can never fail. See
  // `../types.ts`.
  const {}: LocaleSwitcherProps = $props();

  const basePrefix = basePrefixFromBaseUrl(import.meta.env.BASE_URL);

  // Static for the life of the page: the declared locales cannot change, and
  // the href is each locale's root rather than the current address (see
  // `LocaleLink.href`). Nothing here reads the active locale — that is asked
  // per render, in the markup below.
  //
  // `USER_FACING_LOCALES` — the offered set, and `portfolio/rules/i18n.md` §3 bars a
  // pseudo-locale from a switcher outright. **This changes NO behaviour today**:
  // `localeChoices` already filters pseudo-locales itself, and deliberately
  // keeps doing so, because it also guards a pseudo-locale arriving through some
  // OTHER list. What this buys is one classification home — the narrowed view is
  // named at the argument rather than performed out of sight. A reviewer must
  // not read it as a live fix.
  const links: LocaleLink[] = localeChoices(USER_FACING_LOCALES).map((choice) => ({
    ...choice,
    href: `/${basePrefix}${choice.tag}/`,
  }));

  /**
   * Upgrade the anchor's navigation: remember the choice, and keep the reader
   * where they were.
   *
   * The target is computed BEFORE `preventDefault()`. `swapLocaleInPath` throws
   * rather than emitting a URL that 404s, and letting that throw fall through
   * to the anchor's own `href` degrades to the locale's home page instead of to
   * a dead click.
   *
   * Modified clicks are left entirely alone — a ⌘-click opens the other locale
   * in a new tab, which is the browser's job, and recording a preference from a
   * gesture that did not change the current page would be a lie.
   */
  function choose(event: MouseEvent, locale: string): void {
    if (event.defaultPrevented) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    let target: string;
    try {
      // `LOCALES`, the FULL declared list, and it must stay that way. This
      // argument is not the offered set — that is `USER_FACING_LOCALES` above.
      // It is the list the CURRENT path's prefix is recognised from, and
      // `swapLocaleInPath`'s guard validates only the TARGET locale. Narrow it
      // and a reader standing on `/en-XA/about/` gets `/de/en-XA/about/`: the
      // old prefix was not recognised, so it was not replaced. The `catch`
      // below cannot save that — nothing throws; a wrong URL is returned and
      // navigated to.
      target = swapLocaleInPath({
        path: window.location.pathname + window.location.search + window.location.hash,
        locale,
        locales: LOCALES,
        basePrefix,
      });
    } catch {
      return;
    }

    event.preventDefault();
    document.cookie = localeCookie(locale);
    window.location.assign(target);
  }
</script>

<!--
  A rail of language names, not a dropdown. Every option is visible at once,
  which is the whole content of the control, and the names are ENDONYMS — the
  reader looking for another language is by definition the one who cannot read
  the current one.

  Set at the end of the content column rather than floated in a viewport
  corner: it is utility chrome, so it sits off the hero's axis, but it belongs
  to the page's measure rather than to the window. `justify-end` is
  flow-relative, so it follows `dir` into a right-to-left layout.

  Read as an INDEX, not as tabs: nothing here selects a panel, so there is no
  tab bar and no underline rule. The current language is carried by the accent
  colour and by a 300-against-700 weight jump — two signals, so the meaning
  does not rest on colour alone — and everything else stays quiet. The accent
  is a few glyphs, far under the ~5% of viewport the craft floor allows it.
  Opacity is the one animated property; the hover underline is an affordance
  at rest, not motion, and reflows nothing.
-->
<nav aria-label={m['localeSwitcher.label']()} class="mb-16 flex flex-wrap justify-end gap-x-5">
  {#each links as link (link.tag)}
    {@const current = link.tag === getLocale()}
    <a
      href={link.href}
      hreflang={link.tag}
      lang={link.tag}
      aria-current={current ? 'true' : undefined}
      onclick={(event) => choose(event, link.tag)}
      class="inline-flex min-h-11 items-center text-sm underline-offset-4 transition-opacity duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary motion-reduce:transition-none {current
        ? 'font-bold text-primary'
        : 'font-light text-base-content opacity-80 hover:underline hover:opacity-100'}"
    >
      {link.label}
    </a>
  {/each}
</nav>
