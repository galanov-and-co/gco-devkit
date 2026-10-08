/**
 * `catalogFor` (design §5.1; decisions.md PD-01, C1): one language's compiled
 * catalog read through `ASSETS`, held in a per-isolate cache bounded by UTF-8
 * bytes, and a new `t` per call.
 *
 * The cache holds parsed catalogs, never a pending read: a promise settled by
 * one request's `ASSETS` I/O and awaited by another made workerd cancel requests
 * as hung (S6, 15 of 5,000). Concurrent misses therefore each read once, and an
 * insert of a file already held replaces it, so its bytes count once.
 *
 * Format data (D13, option B) is pinned: counted from its first read and never evicted, since FormatJS keeps
 * registered data for the isolate's life, so evicting the file would free no heap. So is FormatJS's time-zone data,
 * read once, for the first zone other than UTC or an offset on a date set that formats through FormatJS (PD-88).
 * Every file a call reads is checked against `maxBytes` before any is registered, so a refusal changes nothing.
 *
 * The FormatJS classes that data registers with come from the entry: `./workers` binds them (`format-data-for.ts`),
 * and `./workers/lean` binds none, so a Worker whose languages load no format data bundles no FormatJS.
 */
import { formatDataSets } from '../registry/format-data-sets.js';
import { assertMode, isPseudoLocale } from '../registry/mode.js';
import type { Mode } from '../registry/mode.js';
import { CatalogNotFoundError, CatalogTooLargeError, FormatClassesMissingError, I18nError } from '../shared/errors.js';
import { UTC_ALIAS } from '../shared/format/date.js';
import { formattersFor } from '../shared/formatters.js';
import { TIME_ZONE_DATA_FILE } from '../shared/format-data.js';
import type { FormatData } from '../shared/format-data.js';
import { toLocaleTag } from '../shared/locale.js';
import type { LocaleTag } from '../shared/locale.js';
import { assertNoRootPattern } from '../shared/root-pattern.js';
import { createT } from '../shared/t.js';
import type { CompiledCatalog, T } from '../shared/t.js';

export interface AssetsEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export interface CatalogForOptions {
  /** Required, checked with `assertMode`; under `'production'` a pseudo tag (`en-XA`, `ar-XB`) throws. */
  mode: Mode;
  /**
   * Bound on the UTF-8 bytes this isolate's cache holds: catalogs, and pinned format data. Default 46_137_344 (44 MiB);
   * anything but a positive finite number throws `I18nError`.
   */
  maxBytes?: number;
  timeZone?: string;
}

/**
 * 44 MiB: every catalog of the 216 × 1,000 stress corpus (23,683,389 B), the format data `writeFormatData` writes for
 * workerd over every registry language (113 files, 17,432,225 B) and FormatJS's time-zone data (812,843 B,
 * decisions.md PD-88): 41,928,457 B, with 9% to spare.
 */
export const DEFAULT_MAX_BYTES = 46_137_344;
const ORIGIN = 'https://assets.local';

/** The path `catalogFor` reads `tag`'s format data from. */
export const formatDataPath = (tag: string): string => `/_i18n/intl/${tag}.json`;

/** The path `catalogFor` reads FormatJS's time-zone data from (decisions.md PD-88). */
export const TIME_ZONE_DATA_PATH = `/_i18n/intl/${TIME_ZONE_DATA_FILE}.json`;

/** How an entry registers the format data `catalogFor` reads: with the FormatJS classes its script carries. */
export interface FormatJsBinding {
  /** Registers one parsed format-data file for `tag`. */
  readonly registerFormatData: (tag: string, data: FormatData) => void;
  /** Adds FormatJS's parsed time-zone data to the entry's `DateTimeFormat`. */
  readonly registerTimeZoneData: (data: unknown) => void;
}

export type CatalogFor = (env: AssetsEnv, locale: LocaleTag, options: CatalogForOptions) => Promise<T>;

interface Held {
  readonly catalog: CompiledCatalog;
  readonly bytes: number;
}

/** Catalogs by path, least recently used first. */
const catalogs = new Map<string, Held>();
let catalogBytes = 0;
/** Format-data files held for the isolate's life, by path, with their bytes. */
const pinned = new Map<string, number>();
let pinnedBytes = 0;

/** Empties this isolate's cache. Tests only; no entry exports it. Registered FormatJS data stays, as in an isolate. */
export function resetCatalogCache(): void {
  catalogs.clear();
  catalogBytes = 0;
  pinned.clear();
  pinnedBytes = 0;
}

/** Bytes held now, pinned format data included. Tests only; no entry exports it. */
export const heldCatalogBytes = (): number => catalogBytes + pinnedBytes;

interface Bound {
  readonly locale: LocaleTag;
  readonly maxBytes: number;
}

/** Evicts the least recently used catalogs until everything held fits `maxBytes`. */
function evict(maxBytes: number): void {
  for (const [evicted, { bytes }] of catalogs) {
    if (catalogBytes + pinnedBytes <= maxBytes) break;
    catalogs.delete(evicted);
    catalogBytes -= bytes;
  }
}

/** A file read to pin: its path, bytes, and how it registers. */
interface ToPin {
  readonly path: string;
  readonly bytes: number;
  readonly register: () => void;
}

/**
 * Pins `pins` and inserts `catalog`, or throws `CatalogTooLargeError` before registering or evicting anything: the
 * first pin that does not fit beside the pinned files, or the catalog that does not fit beside all of them.
 */
function commit(pins: readonly ToPin[], catalog: { path: string; held: Held } | undefined, { locale, maxBytes }: Bound): void {
  const fresh = pins.filter(({ path }) => !pinned.has(path));
  let willPin = pinnedBytes;
  for (const { path, bytes } of fresh) {
    if (bytes + willPin > maxBytes) throw new CatalogTooLargeError(locale, { path, bytes, pinnedBytes: willPin, maxBytes });
    willPin += bytes;
  }
  if (catalog !== undefined && catalog.held.bytes + willPin > maxBytes) {
    throw new CatalogTooLargeError(locale, { path: catalog.path, bytes: catalog.held.bytes, pinnedBytes: willPin, maxBytes });
  }
  for (const { path, bytes, register } of fresh) {
    register();
    pinned.set(path, bytes);
    pinnedBytes += bytes;
  }
  if (catalog !== undefined) {
    const previous = catalogs.get(catalog.path);
    if (previous !== undefined) {
      catalogs.delete(catalog.path);
      catalogBytes -= previous.bytes;
    }
    catalogs.set(catalog.path, catalog.held);
    catalogBytes += catalog.held.bytes;
  }
  evict(maxBytes);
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

/** A file to pin, read now through `ASSETS`. */
async function readToPin(env: AssetsEnv, path: string, locale: LocaleTag, register: (data: never) => void): Promise<ToPin> {
  const { value, bytes } = await parse<never>(await fetchOk(env, path, locale));
  return { path, bytes, register: () => register(value) };
}

/** Whether formatting in `timeZone` needs FormatJS's time-zone data: any zone but UTC, a name of it and an offset. */
const needsTimeZoneData = (timeZone: string | undefined): boolean =>
  timeZone !== undefined && !UTC_ALIAS.test(timeZone) && !/^[+-]\d{2}(?::?\d{2})?$/.test(timeZone);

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
    const bound = { locale: tag, maxBytes };
    const path = `/_i18n/${tag}.json`;
    let held = catalogs.get(path);
    const reads: Promise<ToPin>[] = [];
    const response = held === undefined ? await fetchOk(env, path, tag) : undefined;
    // Only once the catalog was served: a tag outside the registry is not-served, not an unknown language.
    const sets = formatDataSets(tag, 'workerd');
    // Refused before the catalog's body or any format data is read: without its FormatJS class the language would
    // format as the engine's default.
    if (sets.length > 0 && formatJs === undefined) throw new FormatClassesMissingError(tag, sets);
    const catalogRead = response === undefined ? undefined : parse<CompiledCatalog>(response);
    if (sets.length > 0 && formatJs !== undefined) {
      const dataPath = formatDataPath(tag);
      if (held === undefined && !pinned.has(dataPath)) {
        reads.push(readToPin(env, dataPath, tag, (data: FormatData) => formatJs.registerFormatData(tag, data)));
      }
      // A zone other than UTC, on a date set this language formats through FormatJS (decisions.md PD-88).
      if (sets.includes('date') && needsTimeZoneData(options.timeZone) && !pinned.has(TIME_ZONE_DATA_PATH)) {
        reads.push(readToPin(env, TIME_ZONE_DATA_PATH, tag, formatJs.registerTimeZoneData));
      }
    }
    if (held !== undefined) {
      catalogs.delete(path);
      catalogs.set(path, held);
    }
    const [read, ...pins] = await Promise.all([catalogRead, ...reads]);
    const fresh = read === undefined ? undefined : { path, held: { catalog: read.value, bytes: read.bytes } };
    commit(pins, fresh, bound);
    held ??= fresh?.held as Held;
    assertNoRootPattern(tag);
    return createT(held.catalog, { locale: tag, formatters: formattersFor(tag), timeZone: options.timeZone });
  };
}
