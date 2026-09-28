/** The generator's alias and parent-locale tables, against fixtures CLDR 48 does not contain. */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { REGISTRY_YAML, readCldrCore, registryAliases, registryParentLocales } from '../../scripts/registry-build.ts';
import type { CldrCore } from '../../scripts/registry-build.ts';
import { readRegistrySource } from '../../scripts/registry/source.ts';

const source = readRegistrySource(readFileSync(REGISTRY_YAML, 'utf8'));
const core = readCldrCore();

/** CLDR 48 with its language aliases replaced by `languageAliases`. */
const withAliases = (languageAliases: Record<string, string>): CldrCore => ({ ...core, languageAliases });

describe('registryAliases refuses two entries for one key', () => {
  it('refuses two registry languages whose CLDR aliases reverse into one key', () => {
    // kmr and ckb are both registry languages; CLDR has kmr → ku, and a future CLDR adding ckb → ku would
    // leave ku pointing at two languages.
    expect(() => registryAliases(source, withAliases({ kmr: 'ku', ckb: 'ku' }))).toThrow(/alias ku: kmr and ckb/);
  });

  it('refuses a CLDR alias that disagrees with MACROLANGUAGE_CHOICES', () => {
    expect(() => registryAliases(source, withAliases({ no: 'nn' }))).toThrow(/alias no: nn and nb/);
  });

  it('accepts the same entry twice', () => {
    expect(registryAliases(source, withAliases({ no: 'nb' }))['no']).toBe('nb');
  });
});

describe('registryParentLocales keeps every kind of CLDR parent from a registry language', () => {
  const parents = registryParentLocales(source, core);

  it('keeps parents within the language, into another language, and to the root', () => {
    expect(parents['pt-AO']).toBe('pt-PT');
    expect(parents['zh-Hant-MO']).toBe('zh-Hant-HK');
    expect(parents['hi-Latn']).toBe('en-IN');
    expect(parents['ht']).toBe('fr-HT');
    expect(parents['zh-Hant']).toBe('und');
  });

  it('leaves out a language the registry does not hold', () => {
    // CLDR 48 has blt-Latn → und; blt (Tai Dam) is not a registry language.
    expect(core.parentLocales['blt-Latn']).toBe('und');
    expect(parents['blt-Latn']).toBeUndefined();
  });
});
