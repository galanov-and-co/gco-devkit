/**
 * Public prop contract for the {@link Counter} island.
 *
 * Types only — no runtime code, so this file never enters the istanbul coverage
 * measure (mirroring how `.svelte`/`.astro` are excluded). Part of the removable
 * `counter` reference example; see `./index.ts` for the island ROI gate.
 */
export interface CounterProps {
  /** Text shown before the running count. Defaults to the `home.counterLabel` message. */
  label?: string;
}
