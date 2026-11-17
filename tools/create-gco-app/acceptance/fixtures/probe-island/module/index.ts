/**
 * The run-tier probe island's module barrel. The website template ships no island, so the website rows whose subject
 * is a `.svelte` island (svelte-check, the island unit test, the `.svelte` lint gates, island page weight) install
 * this module into their mutated copy as `src/modules/counter/`, never into a shared scaffold.
 */
export { default as Counter } from './components/Counter.svelte';
export type { CounterProps } from './types';
