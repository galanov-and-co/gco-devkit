/**
 * `catalogFor` (design §5.1; decisions.md PD-01, C1): one language's compiled catalog and format data read through
 * `ASSETS`, held in a per-isolate cache of two buckets, and a new `t` per call.
 *
 * - A Tier 0 language (registry `tier: 0`) stays once loaded.
 * - Every other language is in the second bucket, least recently used first. A call that finds it over
 *   {@link SECOND_BUCKET_LANGUAGES} drops the least recently used, except a language `catalogFor` returned in the last
 *   {@link IN_USE_MS}: the bucket may exceed its size while those are in use, and the next call after, a hit or a
 *   load, brings it back down.
 * - Dropping a language frees its catalog, its cached formatters and its FormatJS data together, inline: no product
 *   code calls anything. A `t` is valid while its language is held: once a language with FormatJS data is dropped,
 *   the formatters of every `t` returned for it throw `I18nError` naming it, rather than print the engine's fallback.
 *
 * The cache holds parsed catalogs, never a pending read: a promise settled by one request's `ASSETS` I/O and awaited
 * by another made workerd cancel requests as hung (S6, 15 of 5,000). Concurrent misses therefore each read once, and
 * the first to finish is held. Every language held counts its files' UTF-8 bytes against `maxBytes`; the second
 * bucket drops more while the cache is over it.
 *
 * Module-level state holds public language data only, never anything from a request: this module's two buckets
 * (catalogs and their sizes, by language) and the bytes they hold; `shared/format-data.ts`'s registered FormatJS
 * sets; `shared/format/cache.ts`'s formatters, keyed by language and options; `shared/root-pattern.ts`'s languages
 * checked.
 *
 * The FormatJS classes that data registers with come from the entry: `./workers` binds them (`format-data-for.ts`),
 * and `./workers/lean` binds none, so a Worker whose languages load no format data bundles no FormatJS.
 */
import { formatDataLanguage, formatDataSets } from '../registry/format-data-sets.js';
import { getLanguage } from '../registry/languages.js';
import { assertMode, isPseudoLocale } from '../registry/mode.js';
import type { Mode } from '../registry/mode.js';
import { CatalogNotFoundError, CatalogTooLargeError, FormatClassesMissingError, I18nError } from '../shared/errors.js';
import { clearFormatterCaches } from '../shared/format/cache.js';
import { formattersFor } from '../shared/formatters.js';
import type { Formatters } from '../shared/formatters.js';
import { refuseUnkeptDates } from '../shared/format-data.js';
import type { FormatData, RegisterFormatDataOptions } from '../shared/format-data.js';
import { toLocaleTag } from '../shared/locale.js';
import type { LocaleTag } from '../shared/locale.js';
import { assertNoRootPattern } from '../shared/root-pattern.js';
import { createT } from '../shared/t.js';
import type { CompiledCatalog, T } from '../shared/t.js';

export interface AssetsEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export interface CatalogForOptions {
  /** Required, checked with `assertMode`. Under `'production'` a pseudo tag (`en-XA`, `ar-XB`) throws. */
  mode: Mode;
  /**
   * Whether date options outside `KEPT_DATE_OPTIONS` throw `I18nError` for this language, whichever engine formats
   * its dates: a language that formats them through FormatJS prints `keptFallback`'s kept set in their place when it
   * does not refuse, and the engine's own formats them. Default: outside `'production'`. Each call sets it for its
   * language, a hit as well as a load, so a test run in `'production'` mode can still refuse.
   */
  refuseUnkeptDates?: boolean;
  /**
   * Bound on the UTF-8 bytes this isolate's cache holds: catalogs and format data. Default 46_137_344 (44 MiB);
   * anything but a positive finite number throws `I18nError`.
   */
  maxBytes?: number;
  timeZone?: string;
}

/**
 * 44 MiB, as in 3.1.0, where it held every catalog of the 216 × 1,000 stress corpus (23,683,389 B) with all format
 * data. The buckets bound the languages held; this bounds their bytes.
 */
export const DEFAULT_MAX_BYTES = 46_137_344;
/** How many languages the second bucket holds before a call drops one. */
export const SECOND_BUCKET_LANGUAGES = 16;
/** How long after `catalogFor` returned a language it is in use, and never dropped. */
export const IN_USE_MS = 30_000;
const ORIGIN = 'https://assets.local';

/** The path `catalogFor` reads `tag`'s format data from. */
export const formatDataPath = (tag: string): string => `/_i18n/intl/${tag}.json`;

/** How an entry registers the format data `catalogFor` reads: with the FormatJS classes its script carries. */
export interface FormatJsBinding {
  /** Registers one parsed format-data file for `tag`. */
  readonly registerFormatData: (tag: string, data: FormatData, options: RegisterFormatDataOptions) => void;
  /** Frees what `registerFormatData` registered for `tag`. */
  readonly dropFormatData: (tag: string) => void;
}

export type CatalogFor = (env: AssetsEnv, locale: LocaleTag, options: CatalogForOptions) => Promise<T>;

interface Held {
  readonly catalog: CompiledCatalog;
  /** The catalog's bytes and its format data's. */
  readonly bytes: number;
  /** Frees its FormatJS data, when it registered some. */
  readonly dropFormatData: (() => void) | undefined;
  /** When `catalogFor` last returned it, by `Date.now()`. */
  usedAt: number;
}

/** Tier 0 languages, never dropped. */
const tier0 = new Map<LocaleTag, Held>();
/** Every other language, least recently used first. */
const second = new Map<LocaleTag, Held>();
let heldBytes = 0;

function drop(tag: LocaleTag, held: Held): void {
  tier0.delete(tag);
  second.delete(tag);
  heldBytes -= held.bytes;
  clearFormatterCaches((cached) => cached === tag);
  held.dropFormatData?.();
  refuseUnkeptDates(tag, false);
}

/**
 * `tag`'s formatters for a `t`. Where its FormatJS data can be dropped they throw once `tag` is no longer held: the
 * engine would print another language's conventions. A language without format data formats on the engine alone.
 */
function heldFormatters(tag: LocaleTag, held: Held): Formatters {
  const formatters = formattersFor(tag);
  if (held.dropFormatData === undefined) return formatters;
  const check = (): void => {
    if (tier0.has(tag) || second.has(tag)) return;
    throw new I18nError(
      `${tag}: this t's language is no longer held, so its format data is gone; a t formats only within IN_USE_MS ` +
        `(${String(IN_USE_MS)} ms) of its language's last catalogFor call: call catalogFor again`,
    );
  };
  return {
    getPluralRules: (locale, options) => {
      check();
      return formatters.getPluralRules(locale, options);
    },
    getNumberFormat: (locale, options) => {
      check();
      return formatters.getNumberFormat(locale, options);
    },
    getDateTimeFormat: (locale, options) => {
      check();
      return formatters.getDateTimeFormat(locale, options);
    },
  };
}

/** Drops the second bucket's least recently used languages not in use until it fits its size and `maxBytes`. */
function shrink(maxBytes: number, now: number): void {
  for (const [tag, held] of second) {
    if (second.size <= SECOND_BUCKET_LANGUAGES && heldBytes <= maxBytes) return;
    // Every later language was used more recently.
    if (now - held.usedAt < IN_USE_MS) return;
    drop(tag, held);
  }
}

/** Drops every language held, Tier 0 too. Tests only; no entry exports it. */
export function resetCatalogCache(): void {
  for (const bucket of [tier0, second]) for (const [tag, held] of bucket) drop(tag, held);
}

/** Bytes held now, format data included. Tests only; no entry exports it. */
export const heldCatalogBytes = (): number => heldBytes;

/** The languages held, per bucket, least recently used first. Tests only; no entry exports it. */
export const heldLanguages = (): { tier0: LocaleTag[]; second: LocaleTag[] } => ({ tier0: [...tier0.keys()], second: [...second.keys()] });

/** Marks `held` used now: the second bucket's most recently used. */
function use(tag: LocaleTag, held: Held): Held {
  held.usedAt = Date.now();
  if (second.delete(tag)) second.set(tag, held);
  return held;
}

async function fetchOk(env: AssetsEnv, path: string, locale: LocaleTag): Promise<Response> {
  const response = await env.ASSETS.fetch(new Request(`${ORIGIN}${path}`));
  if (!response.ok) throw new CatalogNotFoundError(locale, { reason: 'not-served', path, status: response.status });
  return response;
}

async function parse<V>(response: Response): Promise<{ value: V; bytes: number }> {
  const body = await response.arrayBuffer();
  return { value: JSON.parse(new TextDecoder().decode(body)) as V, bytes: body.byteLength };
}

const sum = (bucket: Map<LocaleTag, Held>): number => [...bucket.values()].reduce((total, { bytes }) => total + bytes, 0);

/**
 * An entry's `catalogFor`, registering format data through `formatJs`. Without one (`./workers/lean`) a language that
 * loads format data throws `FormatClassesMissingError`. Every entry shares this module's cache.
 */
export function catalogForWith(formatJs: FormatJsBinding | undefined): CatalogFor {
  return async (env, locale, options) => {
    assertMode(options.mode);
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
      throw new I18nError(`catalogFor: options.maxBytes must be a positive finite number of bytes, got ${typeof maxBytes} ${String(maxBytes)}`);
    }
    const tag = toLocaleTag(locale);
    if (options.mode === 'production' && isPseudoLocale(tag)) {
      throw new CatalogNotFoundError(tag, { reason: 'pseudo-in-production' });
    }
    let held = tier0.get(tag) ?? second.get(tag);
    if (held !== undefined) {
      use(tag, held);
    } else {
      const path = `/_i18n/${tag}.json`;
      const response = await fetchOk(env, path, tag);
      // Only once the catalog was served: a tag outside the registry is not-served, not an unknown language.
      const sets = formatDataSets(tag, 'workerd');
      // Refused before the catalog's body or any format data is read: without its FormatJS class the language would
      // format as the engine's default.
      if (sets.length > 0 && formatJs === undefined) throw new FormatClassesMissingError(tag, sets);
      const dataPath = formatDataPath(tag);
      const [catalog, data] = await Promise.all([
        parse<CompiledCatalog>(response),
        formatJs === undefined || sets.length === 0 ? undefined : fetchOk(env, dataPath, tag).then((r) => parse<FormatData>(r)),
      ]);
      // A concurrent load of the same language finished first: it is held, and this read is not.
      held = tier0.get(tag) ?? second.get(tag);
      if (held !== undefined) {
        use(tag, held);
      } else {
        const bucket = getLanguage(formatDataLanguage(tag))?.tier === 0 ? tier0 : second;
        const kept = sum(tier0);
        const dataBytes = data?.bytes ?? 0;
        if (data !== undefined && dataBytes + kept > maxBytes) {
          throw new CatalogTooLargeError(tag, { path: dataPath, bytes: dataBytes, pinnedBytes: kept, maxBytes });
        }
        if (catalog.bytes + dataBytes + kept > maxBytes) {
          throw new CatalogTooLargeError(tag, { path, bytes: catalog.bytes, pinnedBytes: kept + dataBytes, maxBytes });
        }
        if (data !== undefined && formatJs !== undefined) {
          try {
            formatJs.registerFormatData(tag, data.value, { keptDates: true });
          } catch (error) {
            formatJs.dropFormatData(tag);
            throw error;
          }
        }
        const dropFormatData = data === undefined ? undefined : () => formatJs?.dropFormatData(tag);
        held = { catalog: catalog.value, bytes: catalog.bytes + dataBytes, dropFormatData, usedAt: Date.now() };
        bucket.set(tag, held);
        heldBytes += held.bytes;
      }
    }
    shrink(maxBytes, held.usedAt);
    refuseUnkeptDates(tag, options.refuseUnkeptDates ?? options.mode !== 'production');
    assertNoRootPattern(tag);
    return createT(held.catalog, { locale: tag, formatters: heldFormatters(tag, held), timeZone: options.timeZone });
  };
}
