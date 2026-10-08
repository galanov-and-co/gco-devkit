/**
 * The `./workers/lean` entry point: `./workers`' `catalogFor` without the FormatJS formatter classes, for a Worker
 * whose every shipped language has an empty `formatDataSets(tag, 'workerd')`. `gco-i18n sync` picks the entry from
 * the shipped languages and re-exports its `catalogFor` from the generated `src/i18n/catalog.ts` of a Worker and of
 * a frontend, whose server in SSR mode is a Worker script.
 *
 * A language that loads format data throws `FormatClassesMissingError` here: it is never formatted without it.
 */
import { catalogForWith } from './catalog-for.js';

/** A new `t` for `locale`, its catalog read through `ASSETS` at `/_i18n/<locale>.json` or held from an earlier read. */
export const catalogFor = catalogForWith(undefined);
export type { AssetsEnv, CatalogForOptions } from './catalog-for.js';
