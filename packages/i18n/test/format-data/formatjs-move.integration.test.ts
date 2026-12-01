/**
 * The FormatJS majors move (decision 78), per language, on Node's production path (`loadFormatData`) and in a web
 * realm (the browser module, as a page registers its data): the 12 format every set as their `format_locale`, ss, ve
 * and nr print South African numbers, mni-Mtei prints Meetei Mayek digits and never Bengali script, gn, pap, ts and
 * tpi print what they printed on the held majors, and each keeps its own plural rules.
 */
import { createRequire } from 'node:module';
import { Script } from 'node:vm';
import type { Context } from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

import { browserFormatDataSets, loadFormatData } from '../../src/build/format-data.js';
import { mobileLocaleData } from '../../src/build/mobile-data.js';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { FORMAT_PROXIES, PLURAL_LOCALES } from '../../src/registry/format.generated.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { FORMAT_DATA_SETS } from '../../src/registry/sets.js';
import * as shared from '../../src/shared/index.js';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { BENGALI_SCRIPT, CARRIED, HELD, MASKED, MEETEI, SOUTH_AFRICAN, samples } from './formatjs-move-cases.ts';
import type { Formatters } from './formatjs-move-cases.ts';
import { bundleWeb, webRealm } from './option-sweep.ts';

const require = createRequire(import.meta.url);
const node = shared as unknown as Formatters;
const COUNTS = [0, 1, 2, 3, 5, 11, 21, 100, 1.5];
const subset = (printed: Record<string, string>, expected: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.keys(expected).map((key) => [key, printed[key] ?? '(none)']));

describe('the 12 the registry formats as their format_locale', () => {
  it('format every set as it, the mask naming all four sets', () => {
    for (const [code, target] of Object.entries(MASKED)) {
      expect(FORMAT_PROXIES[code]?.[0], code).toBe(target);
      for (const set of FORMAT_DATA_SETS) expect(resolveFormatLocale(code, set), `${code} ${set}`).toBe(target);
    }
  });

  it('print on Node exactly what their format_locale prints', async () => {
    for (const [code, target] of Object.entries(MASKED)) {
      await loadFormatData(code);
      expect(samples(node, code), code).toEqual(samples(node, target));
    }
  }, WALK_TIMEOUT_MS);

  it('keep their own plural rules, or other, never the format_locale’s', () => {
    for (const code of [...Object.keys(MASKED), ...CARRIED]) {
      const language = LANGUAGES.find((l) => l.code === code);
      const selected = COUNTS.map((n) => shared.selectPlural(n, shared.toLocaleTag(code)));
      if (language?.plurals === 'other') {
        expect(selected, code).toEqual(COUNTS.map(() => 'other'));
      } else {
        const own = new Intl.PluralRules(PLURAL_LOCALES[code] ?? code);
        expect(selected, code).toEqual(COUNTS.map((n) => own.select(n)));
      }
    }
    // Not vacuous: ht formats as fr, whose 1 is `one`; ht's plurals are `other` only.
    expect(new Intl.PluralRules('fr').select(1)).toBe('one');
    expect(shared.selectPlural(1, shared.toLocaleTag('ht'))).toBe('other');
  });

  it('print South African numbers for ss, ve and nr, and Meetei Mayek digits, never Bengali script, for mni-Mtei, on Node', async () => {
    for (const code of ['ss', 've', 'nr']) {
      await loadFormatData(code);
      expect(subset(samples(node, code), SOUTH_AFRICAN), code).toEqual(SOUTH_AFRICAN);
    }
    await loadFormatData('mni-Mtei');
    const meetei = samples(node, 'mni-Mtei');
    expect(subset(meetei, MEETEI)).toEqual(MEETEI);
    expect(Object.values(meetei).filter((printed) => BENGALI_SCRIPT.test(printed))).toEqual([]);
  });

  it('give a React Native app the format_locale’s files: en-ZA’s for ss, ve and nr', () => {
    for (const [code, target] of Object.entries(MASKED)) {
      const dataLocale = target.replace(/-u(?:-[0-9a-z]{2,8})+$/u, '');
      expect(mobileLocaleData(code, require.resolve).slice(-4), code).toEqual(
        ['numberformat', 'datetimeformat', 'relativetimeformat', 'listformat'].map((pkg) => `@formatjs/intl-${pkg}/locale-data/${dataLocale}.js`),
      );
    }
  });
});

describe('gn, pap, ts and tpi, formatted from their carried files', () => {
  it('resolve every set to themselves', () => {
    for (const code of CARRIED) {
      expect(FORMAT_PROXIES[code], code).toBeUndefined();
      for (const set of FORMAT_DATA_SETS) expect(resolveFormatLocale(code, set), `${code} ${set}`).toBe(code);
    }
  });

  it('print on Node what they printed on the held majors', async () => {
    for (const code of CARRIED) {
      await loadFormatData(code);
      expect(subset(samples(node, code), HELD[code]), code).toEqual(HELD[code]);
    }
  }, WALK_TIMEOUT_MS);

  it('give a React Native app the carried ids, each resolving through the package’s own name to its vendor/ copy', () => {
    for (const code of CARRIED) {
      const files = mobileLocaleData(code, require.resolve).slice(-4);
      expect(files, code).toEqual(
        ['numberformat', 'datetimeformat', 'relativetimeformat', 'listformat'].map((pkg) => `@galanov-and-co/i18n/formatjs-data/intl-${pkg}/${code}.js`),
      );
      for (const id of files) expect(require.resolve(id), id).toMatch(new RegExp(`/vendor/formatjs-data/intl-[a-z]+/${code}\\.js$`, 'u'));
    }
  });
});

describe('in a web realm, each page registering its language’s browser data', () => {
  let web: Script;
  const inRealm = (realm: Context, tag: string): Record<string, string> =>
    JSON.parse(new Script(`JSON.stringify((${samples.toString()})(i18n, ${JSON.stringify(tag)}))`).runInContext(realm) as string) as Record<string, string>;
  const realmFor = (code: string): Context => webRealm(web, code, browserFormatDataSets(code));

  beforeAll(async () => {
    web = await bundleWeb();
  });

  it('the 12 print what their format_locale prints, South African numbers for ss, ve and nr, Meetei Mayek for mni-Mtei', () => {
    for (const [code, target] of Object.entries(MASKED)) {
      const realm = realmFor(code);
      const printed = inRealm(realm, code);
      expect(printed, code).toEqual(inRealm(realm, target));
      if (target === 'en-ZA') expect(subset(printed, SOUTH_AFRICAN), code).toEqual(SOUTH_AFRICAN);
      if (code === 'mni-Mtei') {
        expect(subset(printed, MEETEI)).toEqual(MEETEI);
        expect(Object.values(printed).filter((p) => BENGALI_SCRIPT.test(p))).toEqual([]);
      }
    }
  }, WALK_TIMEOUT_MS);

  it('gn, pap, ts and tpi print what they printed on the held majors', () => {
    for (const code of CARRIED) expect(subset(inRealm(realmFor(code), code), HELD[code]), code).toEqual(HELD[code]);
  }, WALK_TIMEOUT_MS);
});
