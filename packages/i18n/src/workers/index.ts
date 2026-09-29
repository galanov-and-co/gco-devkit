/**
 * The `./workers` entry point: `catalogFor`, a language's `t` in a Cloudflare
 * Worker, read through the `ASSETS` binding. It imports neither Node nor React.
 */
export { catalogFor } from './catalog-for.js';
export type { AssetsEnv, CatalogForOptions } from './catalog-for.js';
