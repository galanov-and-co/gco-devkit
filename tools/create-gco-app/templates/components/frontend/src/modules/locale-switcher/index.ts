/**
 * The `locale-switcher` module — the control a reader changes language with.
 *
 * NOT a removable reference example, unlike `../counter/`. It is the only thing
 * in the project that writes the stored locale preference
 * (`@/i18n/locale-preference.ts`), which `portfolio/rules/i18n.md` §8 requires to
 * outrank `Accept-Language` permanently. Delete it and the preference is never
 * recorded, silently — every visit re-negotiates from the browser's header.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ISLAND ROI GATE — why this one is an island, measured against `../counter/`.
 *
 * Islands are the exception. `portfolio/rules/frontend/tech-stack.md` §2 admits one
 * only when static Astro markup plus CSS — or a tiny inline `<script>` — cannot
 * deliver the interactivity. Two of the three things this control does are on
 * the far side of that line, and one is not; all three are stated so the trade
 * can be checked rather than taken on trust.
 *
 *  1. NOT on the far side — the navigation itself. A build-time `<a href>` to
 *     `/<base>/<locale>/` needs no JavaScript whatsoever, and that is exactly
 *     what this component renders. With JS unavailable the control still works:
 *     it lands you on the chosen locale's home page.
 *
 *  2. Writing the cookie. Static markup and CSS cannot write a cookie at all,
 *     under any arrangement — there is no declarative form of it. Without it,
 *     `portfolio/rules/i18n.md` §8's stored preference does not exist.
 *
 *  3. Preserving the reader's PLACE. The query string and the fragment are
 *     runtime facts: a link baked at build time cannot carry `?q=…#section`
 *     across, because neither existed when the page was built. Only code
 *     running at click time can read them — which is also why the enhancement
 *     is the difference between "switch language" and "switch language and
 *     start over from the home page".
 *
 * Why not the inline `<script>` the rule offers before an island: it would have
 * to restate the declared locale list and the switcher's own accessible name as
 * literals inside the page, and a user-facing literal in a page is precisely
 * what `portfolio/rules/i18n.md` §2 forbids and what the message runtime exists to
 * remove. It would also sit outside the modulith, outside `svelte-check`, and
 * outside any unit test. The interactivity is small; the correctness surface —
 * six path-swapping cases, a cookie contract another component reads, and a
 * pseudo-locale exclusion — is not, and it is all in `@/i18n/`, tested there,
 * with this component holding only the markup that presents it.
 *
 * The page mounts this island only when the project declares MORE THAN ONE
 * USER-FACING locale, and that decision is the SCAFFOLDER's — `index.astro.eta`
 * emits the import and the mount, or neither. USER-FACING, not declared: a
 * pseudo-locale is never offered in a switcher (`portfolio/rules/i18n.md` §3), so it
 * must not be counted towards mounting one either — counting the raw declared
 * list would mount a control with exactly one option on a project whose only
 * other locale is a pseudo-locale. A runtime `{LOCALES.length > 1 && …}` guard
 * was measured and rejected: it renders nothing, but importing the module still
 * pulls its code into the chunk the Counter island loads, costing **2.2 kB
 * gzip** on a single-locale page for a control that is never shown. A control
 * with one option is not a control, and paying for one is exactly what the gate
 * above forbids.
 *
 * So on a single-market project this module ships, tested, and is imported by
 * nothing. Declaring a second market locale is `portfolio/how-to/add-a-locale.md`,
 * and mounting it is one line in the page.
 * ─────────────────────────────────────────────────────────────────────────────
 */
export { default as LocaleSwitcher } from './components/LocaleSwitcher.svelte';
export type { LocaleLink } from './types';
