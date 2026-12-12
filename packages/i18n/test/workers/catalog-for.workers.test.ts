/**
 * `catalogFor` inside workerd, reading through the test Worker's real `ASSETS` binding (@cloudflare/vitest-plugin).
 * Each test counts the reads that reach `ASSETS`: a read is a cache miss.
 */
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CatalogNotFoundError, CatalogTooLargeError, I18nError } from '../../src/shared/errors.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import type { LocaleTag } from '../../src/shared/locale.js';
import { IN_USE_MS, heldCatalogBytes, resetCatalogCache } from '../../src/workers/catalog-for.js';
import type { AssetsEnv, CatalogForOptions } from '../../src/workers/catalog-for.js';
import { catalogFor } from '../../src/workers/index.js';

const FSI = '⁨';
const PDI = '⁩';

let reads: string[] = [];
const counted: AssetsEnv = {
  ASSETS: {
    fetch: (request) => {
      reads.push(new URL(request.url).pathname);
      return env.ASSETS.fetch(request);
    },
  },
};

type Loose = (key: string, params?: object) => string;
const load = async (code: string, options: CatalogForOptions): Promise<Loose> =>
  (await catalogFor(counted, toLocaleTag(code), options)) as unknown as Loose;

/** A served file's size, read straight from `ASSETS` (not counted). */
async function size(code: string): Promise<{ bytes: number; chars: number }> {
  const response = await env.ASSETS.fetch(new Request(`https://assets.local/_i18n/${code}.json`));
  const body = await response.arrayBuffer();
  return { bytes: body.byteLength, chars: new TextDecoder().decode(body).length };
}

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 9, 9));
  resetCatalogCache();
  reads = [];
});
afterEach(() => vi.useRealTimers());

describe('catalogFor', () => {
  it('runs in workerd', () => {
    expect(navigator.userAgent).toBe('Cloudflare-Workers');
  });

  it('reads /_i18n/<locale>.json through ASSETS and returns a t with the language’s formatters', async () => {
    const t = await load('fr', { mode: 'production' });
    expect(t('greeting', { name: 'Ada' })).toBe(`Bonjour, ${FSI}Ada${PDI} !`);
    expect(reads).toEqual(['/_i18n/fr.json']);
  });

  it('returns a new t per call and reads a held catalog once', async () => {
    const first = await load('en', { mode: 'production' });
    const second = await load('en', { mode: 'production' });
    expect(second).not.toBe(first);
    expect(second('title')).toBe('Welcome to the library');
    expect(reads).toEqual(['/_i18n/en.json']);
  });

  it('refuses a pseudo tag in production before any read, and reads it in staging (control)', async () => {
    const refused = await load('en-XA', { mode: 'production' }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogNotFoundError);
    expect((refused as CatalogNotFoundError).failure).toEqual({ reason: 'pseudo-in-production' });
    expect((refused as CatalogNotFoundError).locale).toBe('en-XA');
    expect(reads).toEqual([]);
    const t = await load('en-XA', { mode: 'staging' });
    expect(t('greeting', { name: 'Ada' })).toBe(`[Ĥéļļö, ${FSI}Ada${PDI}!~~~]`);
    expect(reads).toEqual(['/_i18n/en-XA.json']);
  });

  it('refuses a pseudo tag spelt with a script in production as a pseudo-locale, before any read', async () => {
    // portfolio/rules/i18n.md §1: the region subtag tells a pseudo-locale, not string equality with `ar-XB`.
    const refused = await load('ar-Arab-XB', { mode: 'production' }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogNotFoundError);
    expect((refused as CatalogNotFoundError).failure).toEqual({ reason: 'pseudo-in-production' });
    expect(reads).toEqual([]);
  });

  it('refuses a mode outside production, staging and development before any read', async () => {
    const refused = await load('en', { mode: 'prod' as CatalogForOptions['mode'] }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(I18nError);
    expect((refused as Error).message).toBe('Unknown mode "prod"; expected one of production, staging, development');
    expect(reads).toEqual([]);
  });

  it('throws CatalogNotFoundError with the path and status when ASSETS does not serve the file', async () => {
    const refused = await load('de-AT', { mode: 'production' }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogNotFoundError);
    expect((refused as CatalogNotFoundError).failure).toEqual({ reason: 'not-served', path: '/_i18n/de-AT.json', status: 404 });
    expect((refused as Error).message).toContain('No catalog for de-AT: ASSETS answered 404 for /_i18n/de-AT.json');
  });

  it('refuses a locale that is not a canonical tag before any read, whatever the caller’s type says', async () => {
    const refused = catalogFor(counted, '../secret' as LocaleTag, { mode: 'production' });
    await expect(refused).rejects.toThrow(I18nError);
    await expect(refused).rejects.toThrow('is not a canonically-spelled BCP 47');
    expect(reads).toEqual([]);
  });

  it('refuses a maxBytes that is not a positive finite number before any read, naming the option', async () => {
    const cases: [unknown, string][] = [
      [0, 'number 0'],
      [-1, 'number -1'],
      [Number.NaN, 'number NaN'],
      [Number.POSITIVE_INFINITY, 'number Infinity'],
      ['1000', 'string 1000'],
    ];
    for (const [maxBytes, got] of cases) {
      const refused = await load('en', { mode: 'production', maxBytes: maxBytes as number }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(I18nError);
      expect((refused as Error).message).toBe(
        `catalogFor: options.maxBytes must be a positive finite number of bytes, got ${got}`,
      );
    }
    expect(reads).toEqual([]);
    expect(heldCatalogBytes()).toBe(0);
  });
});

describe('the cache, bounded by UTF-8 bytes (the buckets: cache-buckets.workers.test.ts)', () => {
  it('holds a catalog at its byte length', async () => {
    const { bytes } = await size('ru');
    await load('ru', { mode: 'production' });
    expect(heldCatalogBytes()).toBe(bytes);
  });

  it('throws CatalogTooLargeError after the read for a file over maxBytes, leaving the cache unchanged', async () => {
    const en = await size('en');
    const fr = await size('fr');
    await load('en', { mode: 'production', maxBytes: en.bytes + fr.bytes });
    const refused = await load('fr', { mode: 'production', maxBytes: fr.bytes - 1 }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogTooLargeError);
    expect({ ...(refused as CatalogTooLargeError) }).toMatchObject({
      locale: 'fr',
      path: '/_i18n/fr.json',
      bytes: fr.bytes,
      // en is Tier 0: the cache cannot drop it to make room.
      pinnedBytes: en.bytes,
      maxBytes: fr.bytes - 1,
    });
    expect(heldCatalogBytes()).toBe(en.bytes);
    await load('en', { mode: 'production' });
    expect(reads).toEqual(['/_i18n/en.json', '/_i18n/fr.json']);
  });

  it('weighs a Cyrillic catalog in bytes: under maxBytes in UTF-16 characters, over it in bytes, it throws', async () => {
    const ru = await size('ru');
    expect(ru.chars).toBeLessThan(ru.bytes);
    const maxBytes = ru.chars + Math.floor((ru.bytes - ru.chars) / 2);
    await expect(load('ru', { mode: 'production', maxBytes })).rejects.toBeInstanceOf(CatalogTooLargeError);
    expect(heldCatalogBytes()).toBe(0);
  });

  it('drops the least recently used second-bucket catalog not in use: first, second, first reads three times under a bound below both', async () => {
    const nl = await size('nl');
    const sv = await size('sv');
    const bound = { mode: 'production', maxBytes: nl.bytes + sv.bytes - 1 } as const;
    await load('nl', bound);
    later(IN_USE_MS);
    await load('sv', bound);
    later(IN_USE_MS);
    await load('nl', bound);
    expect(reads).toEqual(['/_i18n/nl.json', '/_i18n/sv.json', '/_i18n/nl.json']);
  });

  it('refreshes recency on a hit: the catalog read longest ago goes first', async () => {
    const [nl, sv, uk] = await Promise.all([size('nl'), size('sv'), size('uk')]);
    const bound = { mode: 'production', maxBytes: Math.max(nl.bytes + uk.bytes, sv.bytes + uk.bytes) } as const;
    expect(bound.maxBytes).toBeLessThan(nl.bytes + sv.bytes + uk.bytes);
    for (const code of ['nl', 'sv', 'nl', 'uk', 'nl']) {
      await load(code, bound);
      later(IN_USE_MS);
    }
    expect(reads).toEqual(['/_i18n/nl.json', '/_i18n/sv.json', '/_i18n/uk.json']);
  });

  it('reads once per concurrent miss and counts the language’s bytes once', async () => {
    const en = await size('en');
    const fr = await size('fr');
    const bound = { mode: 'production', maxBytes: en.bytes + fr.bytes } as const;
    await Promise.all([load('en', bound), load('en', bound)]);
    expect(reads).toEqual(['/_i18n/en.json', '/_i18n/en.json']);
    expect(heldCatalogBytes()).toBe(en.bytes);
    // With en counted once, en and fr fit together, so en is still held after fr is read.
    await load('fr', bound);
    await load('en', bound);
    expect(reads).toEqual(['/_i18n/en.json', '/_i18n/en.json', '/_i18n/fr.json']);
  });

  it('keeps a concurrently missed second-bucket language beside another that fits with it once, past IN_USE_MS: no third read', async () => {
    // Tier 0 is never dropped, so only a language outside it shows a double count in the reads: counted twice, nl no
    // longer fits beside sv, and once IN_USE_MS has passed nothing keeps it, so it is dropped and read again.
    const nl = await size('nl');
    const sv = await size('sv');
    const bound = { mode: 'production', maxBytes: nl.bytes + sv.bytes } as const;
    await Promise.all([load('nl', bound), load('nl', bound)]);
    expect(reads).toEqual(['/_i18n/nl.json', '/_i18n/nl.json']);
    later(IN_USE_MS);
    await load('sv', bound);
    later(IN_USE_MS);
    await load('nl', bound);
    expect(reads).toEqual(['/_i18n/nl.json', '/_i18n/nl.json', '/_i18n/sv.json']);
  });
});
