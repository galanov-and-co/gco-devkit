/**
 * `catalogFor` under `maxBytes` registers no FormatJS data when it refuses (the README's "leaves the cache as it
 * was"). Its own file, so its isolate holds no registered data: FormatJS registration outlives `resetCatalogCache`,
 * and `format-data.workers.test.ts` registers every language. Each test refuses a language the other never loads,
 * so neither depends on their order.
 */
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';

import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { CatalogTooLargeError } from '../../src/shared/errors.js';
import { formatJsFor } from '../../src/shared/format-data.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { heldCatalogBytes, resetCatalogCache } from '../../src/workers/catalog-for.js';
import { catalogFor } from '../../src/workers/index.js';
import type { CatalogForOptions } from '../../src/workers/catalog-for.js';

let reads: string[] = [];
const counted = {
  ASSETS: {
    fetch: (request: Request) => {
      reads.push(new URL(request.url).pathname);
      return env.ASSETS.fetch(request);
    },
  },
};
const load = (code: string, options: CatalogForOptions) => catalogFor(counted, toLocaleTag(code), options);
/** The FormatJS class registered for `code`'s date set, or `undefined` while none is. */
const dateClass = (code: string) => formatJsFor('date', resolveFormatLocale(code, 'date'));

/** A served file's bytes, read straight from `ASSETS` (not counted). */
async function bytes(path: string): Promise<number> {
  const response = await env.ASSETS.fetch(new Request(`https://assets.local${path}`));
  expect(response.status, path).toBe(200);
  return (await response.arrayBuffer()).byteLength;
}

beforeEach(() => {
  resetCatalogCache();
  reads = [];
});

describe('pinned format data under maxBytes', () => {
  it('throws CatalogTooLargeError naming a format-data file that does not fit beside the pinned ones, and changes nothing', async () => {
    const [hyData, kmrData] = await Promise.all([bytes('/_i18n/intl/hy.json'), bytes('/_i18n/intl/kmr.json')]);
    expect(dateClass('hy')).toBeUndefined();
    await load('kmr', { mode: 'production' });
    const held = heldCatalogBytes();
    const maxBytes = kmrData + hyData - 1;
    const refused = await load('hy', { mode: 'production', maxBytes }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogTooLargeError);
    expect(refused).toMatchObject({ path: '/_i18n/intl/hy.json', bytes: hyData, pinnedBytes: kmrData, maxBytes });
    expect(heldCatalogBytes()).toBe(held);
    expect(dateClass('hy')).toBeUndefined();
  });

  it('pins nothing for a catalog that does not fit beside its format data: the README’s "leaves the cache as it was"', async () => {
    const [kaCatalog, kaData] = await Promise.all([bytes('/_i18n/ka.json'), bytes('/_i18n/intl/ka.json')]);
    const maxBytes = kaData + kaCatalog - 1;
    expect(dateClass('ka')).toBeUndefined();
    const refused = await load('ka', { mode: 'production', maxBytes }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogTooLargeError);
    expect(refused).toMatchObject({ path: '/_i18n/ka.json', bytes: kaCatalog, pinnedBytes: kaData, maxBytes });
    expect(heldCatalogBytes()).toBe(0);
    // Nothing was pinned or registered: the next read of ka reads its format data again, and registers it.
    expect(dateClass('ka')).toBeUndefined();
    await load('ka', { mode: 'production' });
    expect(reads.filter((path) => path.startsWith('/_i18n/intl/'))).toEqual(['/_i18n/intl/ka.json', '/_i18n/intl/ka.json']);
    expect(heldCatalogBytes()).toBe(kaCatalog + kaData);
    expect(dateClass('ka')).toBeDefined();
  });
});
