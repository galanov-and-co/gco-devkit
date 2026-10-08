/**
 * The `./workers` entry point: `catalogFor`, a language's `t` in a Cloudflare
 * Worker, read through the `ASSETS` binding. It imports neither Node nor React.
 *
 * It carries the four FormatJS formatter classes, which the format data of a language workerd lacks registers with.
 * A Worker none of whose languages loads format data imports `./workers/lean`; `gco-i18n sync` writes the choice.
 */
import { catalogForWith } from './catalog-for.js';
import { FORMAT_JS } from './format-data-for.js';

/** A new `t` for `locale`, its catalog read through `ASSETS` at `/_i18n/<locale>.json` or held from an earlier read. */
export const catalogFor = catalogForWith(FORMAT_JS);
export type { AssetsEnv, CatalogForOptions } from './catalog-for.js';
