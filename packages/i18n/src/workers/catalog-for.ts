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
 * registered data for the isolate's life, so evicting the file would free no heap.
 */
import { formatDataSets } from '../registry/format-data-sets.js';
import { assertMode, isPseudoLocale } from '../registry/mode.js';
import type { Mode } from '../registry/mode.js';
import { CatalogNotFoundError, CatalogTooLargeError, I18nError } from '../shared/errors.js';
import { formattersFor } from '../shared/formatters.js';
import type { FormatData } from '../shared/format-data.js';
import { toLocaleTag } from '../shared/locale.js';
import type { LocaleTag } from '../shared/locale.js';
import { assertNoRootPattern } from '../shared/root-pattern.js';
import { createT } from '../shared/t.js';
import type { CompiledCatalog, T } from '../shared/t.js';
import { formatDataPath, registerWorkerFormatData } from './format-data-for.js';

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

/** 44 MiB: every catalog and all format data of the 216 × 1,000 stress corpus, with about 12% to spare. */
export const DEFAULT_MAX_BYTES = 46_137_344;
const ORIGIN = 'https://assets.local';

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

function insert(path: string, held: Held, { locale, maxBytes }: Bound): void {
  if (held.bytes + pinnedBytes > maxBytes) {
    throw new CatalogTooLargeError(locale, { path, bytes: held.bytes, pinnedBytes, maxBytes });
  }
  const previous = catalogs.get(path);
  if (previous !== undefined) {
    catalogs.delete(path);
    catalogBytes -= previous.bytes;
  }
  catalogs.set(path, held);
  catalogBytes += held.bytes;
  evict(maxBytes);
}

/** Registers and pins one format-data file; it may not fit even with every catalog evicted. */
function pin(path: string, { data, bytes }: { data: FormatData; bytes: number }, { locale, maxBytes }: Bound): void {
  const held = pinnedBytes - (pinned.get(path) ?? 0);
  if (bytes + held > maxBytes) throw new CatalogTooLargeError(locale, { path, bytes, pinnedBytes: held, maxBytes });
  registerWorkerFormatData(locale, data);
  pinned.set(path, bytes);
  pinnedBytes = held + bytes;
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

/** The format-data read `locale` still needs, started now, or `undefined`; only after its catalog was served. */
function startFormatDataRead(env: AssetsEnv, locale: LocaleTag) {
  const path = formatDataPath(locale);
  if (pinned.has(path) || formatDataSets(locale, 'workerd').length === 0) return undefined;
  return {
    path,
    read: fetchOk(env, path, locale).then(async (response) => {
      const { value, bytes } = await parse<FormatData>(response);
      return { data: value, bytes };
    }),
  };
}

/** A new `t` for `locale`, its catalog read through `ASSETS` at `/_i18n/<locale>.json` or held from an earlier read. */
export async function catalogFor(env: AssetsEnv, locale: LocaleTag, options: CatalogForOptions): Promise<T> {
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
  if (held === undefined) {
    const response = await fetchOk(env, path, tag);
    const formatData = startFormatDataRead(env, tag);
    const [{ value, bytes }, read] = await Promise.all([parse<CompiledCatalog>(response), formatData?.read]);
    if (formatData !== undefined && read !== undefined) pin(formatData.path, read, bound);
    held = { catalog: value, bytes };
    insert(path, held, bound);
  } else {
    catalogs.delete(path);
    catalogs.set(path, held);
  }
  assertNoRootPattern(tag);
  return createT(held.catalog, { locale: tag, formatters: formattersFor(tag), timeZone: options.timeZone });
}
