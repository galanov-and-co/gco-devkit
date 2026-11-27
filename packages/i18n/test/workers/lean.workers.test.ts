/**
 * `./workers/lean` inside workerd: `catalogFor` without the FormatJS classes. It serves every language workerd
 * formats from its own `Intl`, as `./workers` does, and refuses one that loads format data, before reading any. Its
 * own file, so its isolate holds no registered data.
 */
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';

import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { CatalogNotFoundError, FormatClassesMissingError } from '../../src/shared/errors.js';
import { formatDate } from '../../src/shared/format/date.js';
import { formatJsFor } from '../../src/shared/format-data.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { heldCatalogBytes, resetCatalogCache } from '../../src/workers/catalog-for.js';
import type { AssetsEnv, CatalogForOptions } from '../../src/workers/catalog-for.js';
import { catalogFor as fullCatalogFor } from '../../src/workers/index.js';
import { catalogFor } from '../../src/workers/lean.js';
import { DATE_OPTIONS, DAY } from '../format-data/cases.ts';

const FSI = '⁨';
const PDI = '⁩';
const TIER_0 = LANGUAGES.filter((language) => language.tier === 0).map((language) => language.code);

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
const load = async (code: string, options: CatalogForOptions, from = catalogFor): Promise<Loose> =>
  (await from(counted, toLocaleTag(code), options)) as unknown as Loose;

beforeEach(() => {
  resetCatalogCache();
  reads = [];
});

describe('the ./workers/lean entry', () => {
  it('serves every Tier 0 language but fa and hi, and both pseudo-locales, reading its catalog alone', async () => {
    expect(TIER_0).toHaveLength(19);
    // fa's date and hi's list format through FormatJS in workerd (decision 83).
    const lean = TIER_0.filter((code) => formatDataSets(code, 'workerd').length === 0);
    expect(TIER_0.filter((code) => !lean.includes(code))).toEqual(['fa', 'hi']);
    for (const code of lean) expect(typeof (await load(code, { mode: 'production' }))('title'), code).toBe('string');
    for (const code of ['en-XA', 'ar-XB']) expect(typeof (await load(code, { mode: 'development' }))('title'), code).toBe('string');
    expect(reads).toEqual([...lean, 'en-XA', 'ar-XB'].map((code) => `/_i18n/${code}.json`));
  });

  it('returns the t ./workers returns for a language that loads no format data', async () => {
    for (const code of ['en', 'fr', 'ru']) {
      const [lean, full] = [await load(code, { mode: 'production' }), await load(code, { mode: 'production' }, fullCatalogFor)];
      expect(lean('greeting', { name: 'Ada' }), code).toBe(full('greeting', { name: 'Ada' }));
      expect(lean('greeting', { name: 'Ada' }), code).toContain(`${FSI}Ada${PDI}`);
    }
    // One cache behind both entries: the second read of each language is a hit.
    expect(reads).toEqual(['/_i18n/en.json', '/_i18n/fr.json', '/_i18n/ru.json']);
  });

  it.each(['ne', 'haw'])('refuses %s, which loads format data, before reading any, and formats nothing with it', async (code) => {
    const sets = formatDataSets(code, 'workerd');
    expect(sets).not.toEqual([]);
    const native = formatDate(DAY, toLocaleTag(code), DATE_OPTIONS);
    const refused = await load(code, { mode: 'production' }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(FormatClassesMissingError);
    expect(refused).toMatchObject({ name: 'FormatClassesMissingError', locale: code, sets });
    expect((refused as Error).message).toContain(`${code} loads FormatJS format data for ${sets.join(', ')} in workerd`);
    expect((refused as Error).message).toContain('@galanov-and-co/i18n/workers/lean');
    expect(reads).toEqual([`/_i18n/${code}.json`]);
    expect(heldCatalogBytes()).toBe(0);
    for (const set of sets) expect(formatJsFor(set, resolveFormatLocale(code, set)), set).toBeUndefined();
    expect(formatDate(DAY, toLocaleTag(code), DATE_OPTIONS)).toBe(native);
  });

  it('refuses the same language on a second call: nothing was cached by the first', async () => {
    for (const attempt of [1, 2]) {
      const refused = await load('ne', { mode: 'production' }).catch((error: unknown) => error);
      expect(refused, String(attempt)).toBeInstanceOf(FormatClassesMissingError);
    }
    expect(reads).toEqual(['/_i18n/ne.json', '/_i18n/ne.json']);
  });

  it('throws not-served for a tag outside the registry, as ./workers does', async () => {
    const refused = await load('xx', { mode: 'production' }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogNotFoundError);
    expect((refused as CatalogNotFoundError).failure).toEqual({ reason: 'not-served', path: '/_i18n/xx.json', status: 404 });
  });
});
