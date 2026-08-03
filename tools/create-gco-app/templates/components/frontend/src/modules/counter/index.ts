/**
 * REMOVABLE REFERENCE EXAMPLE — the `counter` module. To remove it, delete this whole
 * directory (`src/modules/counter/`) AND its single consumer: the clearly-commented
 * `<Counter>` mount in `src/pages/<defaultLocale>/index.astro` (both its frontmatter
 * import and the mount block). Nothing else depends on it.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ISLAND ROI GATE — read this before adding an island of your own.
 *
 * Islands are the EXCEPTION, not the default. This frontend is static-first: pages
 * render to HTML at build time and ship zero JS. Reach for a Svelte island (or, in
 * the rare ready-made-React case, a React one) ONLY when the interactivity genuinely
 * requires client-side JavaScript that static Astro markup + CSS — or a tiny inline
 * `<script>` — cannot deliver: client-held state that survives and re-renders across
 * user input, live subscriptions, imperative browser APIs, and the like.
 *
 * If plain CSS or static markup already does the job, DO NOT ship an island. A theme
 * switch, for instance, is pure CSS via DaisyUI's `theme-controller`; a disclosure is
 * `<details>`; hover/focus are `:hover`/`:focus`. Hydrating those spends client JS for
 * nothing — the exact opposite of the point.
 *
 * A counter is the smallest widget that actually clears the gate: its state truly
 * lives in the client and re-renders on click. This module exists ONLY to show the
 * mechanics end-to-end — a runes-only Svelte 5 island (`$state`/`$props`, never the
 * legacy `export let` / `$:` idioms), hydration from a page via `client:visible`, the
 * modulith barrel re-export below, and a co-located `@testing-library/svelte` unit
 * test. Copy the shape, then delete this example.
 * ─────────────────────────────────────────────────────────────────────────────
 */
export { default as Counter } from './components/Counter.svelte';
export type { CounterProps } from './types';
