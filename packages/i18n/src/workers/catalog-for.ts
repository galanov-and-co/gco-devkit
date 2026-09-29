/**
 * `catalogFor` (design §5.1; decisions.md PD-01, C1): one language's compiled
 * catalog read through `ASSETS`, held in a per-isolate cache bounded by UTF-8
 * bytes, and a new `t` per call.
 *
 * The cache holds parsed catalogs, never a pending read: a promise settled by
 * one request's `ASSETS` I/O and awaited by another made workerd cancel requests
 * as hung (S6, 15 of 5,000). Concurrent misses therefore each read once, and an
 * insert of a file already held replaces it, so its bytes count once.
 */
import { assertMode, isPseudoLocale } from '../registry/mode.js';
import type { Mode } from '../registry/mode.js';
import { CatalogNotFoundError, CatalogTooLargeError, I18nError } from '../shared/errors.js';
import { formattersFor } from '../shared/formatters.js';
import { toLocaleTag } from '../shared/locale.js';
import type { LocaleTag } from '../shared/locale.js';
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
/** Format data held for the isolate's life (Phase 7); none yet. */
const pinnedBytes = 0;

/** Empties this isolate's cache. Tests only; no entry exports it. */
export function resetCatalogCache(): void {
  catalogs.clear();
  catalogBytes = 0;
}

/** Bytes held now. Tests only; no entry exports it. */
export const heldCatalogBytes = (): number => catalogBytes;

function insert(path: string, held: Held, bound: { readonly locale: LocaleTag; readonly maxBytes: number }): void {
  const { locale, maxBytes } = bound;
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
  for (const [evicted, { bytes }] of catalogs) {
    if (catalogBytes + pinnedBytes <= maxBytes) break;
    catalogs.delete(evicted);
    catalogBytes -= bytes;
  }
}

async function read(env: AssetsEnv, path: string, locale: LocaleTag): Promise<Held> {
  const response = await env.ASSETS.fetch(new Request(`${ORIGIN}${path}`));
  if (!response.ok) throw new CatalogNotFoundError(locale, { reason: 'not-served', path, status: response.status });
  const body = await response.arrayBuffer();
  return { catalog: JSON.parse(new TextDecoder().decode(body)) as CompiledCatalog, bytes: body.byteLength };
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
  const path = `/_i18n/${tag}.json`;
  let held = catalogs.get(path);
  if (held === undefined) {
    held = await read(env, path, tag);
    insert(path, held, { locale: tag, maxBytes });
  } else {
    catalogs.delete(path);
    catalogs.set(path, held);
  }
  return createT(held.catalog, { locale: tag, formatters: formattersFor(tag), timeZone: options.timeZone });
}
