/**
 * The switcher's MARKUP and its click behaviour.
 *
 * The arithmetic it presents is tested where it lives, and where it can be
 * given inputs this project never declares: `src/i18n/locale-path.unit.test.ts`
 * for the path-swapping cases, `locale-preference.unit.test.ts` for every
 * cookie attribute, `locale-choices.unit.test.ts` for the pseudo-locale
 * exclusion — which is exercised by seeding tags directly, since
 * `portfolio/rules/i18n.md` §1 permits at most one declared pseudo-locale and permits
 * none, so this component's input covers at most one case and possibly zero.
 * What is left here is what only a rendered component can answer.
 *
 * The choices are the ones the home page passes, `localeChoices(USER_FACING_LOCALES)`
 * (decisions.md PD-99). Every case is driven off `USER_FACING_LOCALES`/`LOCALES`/`DEFAULT_LOCALE`
 * rather than named locales, so the file is truthful in a single-locale project
 * and in a many-locale one without an edit. Which of the two lists a case names
 * is the assertion: the switcher OFFERS the user-facing view and does its path
 * arithmetic over the full declared one.
 */
import { render, screen, fireEvent } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// One group, so no blank line between them: the shared config's `import-x/order`
// puts `parent`, `sibling` and `index` in a single group.
import type { LocaleSwitcherProps } from '../types';
import LocaleSwitcher from './LocaleSwitcher.svelte';

// Every `@/…` import comes LAST, after the block above. `src/paraglide/` is
// generated and gitignored and `@/` is not taught to the shared resolver, so
// `import-x/order` classifies both as unknown, and an unlisted group ranks after
// every listed one. Any other arrangement is an `import-x/order` warning, which
// `lint:code`'s `--max-warnings 0` fails. See
// `../../counter/components/Counter.unit.test.ts` for the full account.
import { localeChoices } from '@/i18n/locale-choices.ts';
import { LOCALE_COOKIE_NAME } from '@/i18n/locale-preference.ts';
import { DEFAULT_LOCALE, LOCALES, USER_FACING_LOCALES } from '@/i18n/locales.ts';
import { m } from '@/paraglide/messages.js';

/** What the home page passes the island. */
const CHOICES = localeChoices(USER_FACING_LOCALES);

/** The switcher as the home page mounts it. */
const mount = () => render(LocaleSwitcher, { props: { choices: CHOICES } });

/** The serving prefix, computed independently of the component. */
const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');

/** Where the stubbed document is, so the swap has a real path to work from. */
const HERE = `${BASE}/${DEFAULT_LOCALE}/guide/`;
const QUERY = '?q=1';
const HASH = '#install';

/**
 * jsdom will not navigate, so the call is what gets watched.
 *
 * `location.assign` itself cannot be spied — jsdom marks it non-writable and
 * non-configurable, and `vi.spyOn` throws `Cannot redefine property: assign`.
 * `window.location` as a WHOLE is configurable (it is an accessor), so the
 * whole object is replaced and put back afterwards.
 */
let assign: ReturnType<typeof vi.fn<(url: string | URL) => void>>;
const realLocation = Object.getOwnPropertyDescriptor(window, 'location')!;

beforeEach(() => {
  assign = vi.fn<(url: string | URL) => void>();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      href: `http://localhost${HERE}${QUERY}${HASH}`,
      pathname: HERE,
      search: QUERY,
      hash: HASH,
      assign,
    },
  });
  // Expire anything a previous case stored: jsdom shares one document.
  document.cookie = `${LOCALE_COOKIE_NAME}=; Path=/; Max-Age=0`;
});

afterEach(() => {
  Object.defineProperty(window, 'location', realLocation);
  vi.restoreAllMocks();
});

describe('LocaleSwitcher', () => {
  it('is a navigation landmark named from the catalog', () => {
    // The name is READ from the message the component reads, never written out
    // — `portfolio/rules/i18n.md` §9 forbids asserting on user-facing copy, and the
    // subject here is that the label goes through the runtime at all.
    mount();

    expect(screen.getByRole('navigation', { name: m['localeSwitcher.label']() })).toBeVisible();
  });

  it('offers exactly the user-facing declared locales, and never the pseudo-locale', () => {
    // `USER_FACING_LOCALES`, not `LOCALES`, and the difference is the whole
    // assertion on a project that declares a pseudo-locale: §3 bars one from a
    // switcher outright. On a project that declares none the two lists are
    // equal and this reads exactly as it did before.
    mount();

    expect(screen.getAllByRole('link').map((link) => link.getAttribute('hreflang'))).toEqual([
      ...USER_FACING_LOCALES,
    ]);
  });

  it('offers no locale the declaration does not carry', () => {
    // The complement of the case above, and it is not redundant with it: that
    // one would still pass if BOTH lists were wrong in the same direction —
    // it compares the rendering against one of the two constants the rendering
    // is built from. This compares against the OTHER one, so a
    // `USER_FACING_LOCALES` that had silently grown a tag `LOCALES` never
    // declared fails here.
    mount();

    const offered = screen.getAllByRole('link').map((link) => link.getAttribute('hreflang'));
    for (const tag of offered) {
      expect(LOCALES as readonly (string | null)[]).toContain(tag);
    }
    expect(offered.length).toBeLessThanOrEqual(LOCALES.length);
  });

  it('points every link at that locale root, not at the current page', () => {
    // The href is the fallback that works with no JavaScript, and it is
    // rendered identically on both sides of hydration. Carrying the reader's
    // exact path is the click handler's job, out of values that exist only
    // then.
    mount();

    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('href')).toBe(`${BASE}/${link.getAttribute('hreflang')}/`);
    }
  });

  it('marks the active locale, and only it', () => {
    mount();

    const current = screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') !== null);

    expect(current).toHaveLength(1);
    expect(current[0]?.getAttribute('hreflang')).toBe(DEFAULT_LOCALE);
  });

  it('declares each link own language so its name is announced in it', () => {
    mount();

    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('lang')).toBe(link.getAttribute('hreflang'));
    }
  });

  it('stores the choice when a locale is picked', async () => {
    mount();
    const link = screen.getAllByRole('link')[0]!;
    const chosen = link.getAttribute('hreflang');

    await fireEvent.click(link);

    expect(document.cookie).toContain(`${LOCALE_COOKIE_NAME}=${chosen}`);
  });

  it('navigates to the reader current page in the chosen locale, not to its root', async () => {
    // The href says `/<locale>/`; this says the click goes somewhere else — the
    // page the reader was actually on, with the query and fragment they had.
    // That difference IS the enhancement the island exists for.
    mount();
    const link = screen.getAllByRole('link')[0]!;
    const chosen = link.getAttribute('hreflang');

    await fireEvent.click(link);

    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(`${BASE}/${chosen}/guide/${QUERY}${HASH}`);
    expect(assign.mock.calls[0]?.[0]).not.toBe(link.getAttribute('href'));
  });

  it('leaves a modified click to the browser', async () => {
    // A command-click opens a new tab. Preventing it, or recording a
    // preference from it, would both be wrong: the current page did not change.
    mount();
    // The whole point is that the anchor's default action survives, so jsdom
    // reaches it and logs `Not implemented: navigation`. Cancelled in the
    // BUBBLE phase, after the component's own handler has already run and
    // decided, purely to keep that noise out of the run.
    document.addEventListener('click', (event) => event.preventDefault(), { once: true });

    await fireEvent.click(screen.getAllByRole('link')[0]!, { metaKey: true });

    expect(assign).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(`${LOCALE_COOKIE_NAME}=`);
  });

  it('names each locale with the label it is given', () => {
    // The endonyms arrive as a prop; the island resolves none itself (PD-99).
    mount();

    expect(screen.getAllByRole('link').map((link) => link.textContent?.trim())).toEqual(
      CHOICES.map((choice) => choice.label),
    );
  });

  it('takes its choices as a prop, and nothing else', () => {
    // Asserted against the prop TYPE the component annotates `$props()` with,
    // not against a `render(LocaleSwitcher, { locale: 'de' })` call — measured,
    // that call compiles even with an empty prop type, because
    // `@testing-library/svelte` widens the props parameter and the excess
    // property check never runs.
    //
    // This form inverts. The moment `LocaleSwitcherProps` gains a `locale`,
    // the literal becomes assignable, the directive goes unused, and
    // `reportUnusedDisableDirectives` (flat-config default `warn`) fails
    // `lint:code` — with `lint:tsc` and `lint:svelte` reporting it too.
    //
    // @ts-expect-error -- the switcher resolves the active locale itself; a
    // prop would carry the server's answer across the hydration boundary.
    const rejected: LocaleSwitcherProps = { choices: CHOICES, locale: 'de' };

    expect(rejected).toBeDefined();
  });
});
