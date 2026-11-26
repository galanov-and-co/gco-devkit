/** The generator's reading of `registry/languages.yaml`: every field validated, unknown keys refused. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { formatLocaleRefusals } from '../../scripts/registry/format-resolve.ts';
import { RegistrySourceError, readRegistrySource } from '../../scripts/registry/source.ts';
import { REGISTRY_YAML } from '../../scripts/registry-build.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';

const yamlText = readFileSync(REGISTRY_YAML, 'utf8');

/** The problems `text` is refused with. */
function problems(text: string): readonly string[] {
  try {
    readRegistrySource(text);
  } catch (error) {
    expect(error).toBeInstanceOf(RegistrySourceError);
    return (error as RegistrySourceError).problems;
  }
  throw new Error('the source was accepted; expected a refusal');
}

/** The source with the first occurrence of `from` replaced. */
const edit = (from: string, to: string): string => {
  expect(yamlText.includes(from), from).toBe(true);
  return yamlText.replace(from, to);
};

/** The source with no accepted labels, and `ace`'s set to `value`. */
const bare = yamlText.replace(/    glotlid_accepted: .*\n/g, '');
const aceAccepted = (value: string): string => bare.replace('    glotlid: ace_Latn\n', `    glotlid: ace_Latn\n    glotlid_accepted: ${value}\n`);

describe('readRegistrySource', () => {
  it('reads the registry: 191 languages, 2 pseudo-locales, 123 excluded, 7 probed engines', () => {
    const source = readRegistrySource(yamlText);
    expect(source.languages).toHaveLength(191);
    expect(source.pseudo.map((p) => p.code)).toEqual(['en-XA', 'ar-XB']);
    expect(source.excluded).toHaveLength(123);
    expect(source.probed).toHaveLength(7);
  }, WALK_TIMEOUT_MS);

  it('declares Meitei as mni-Mtei and no bare mni', () => {
    const codes = readRegistrySource(yamlText).languages.map((l) => l.code);
    expect(codes).toContain('mni-Mtei');
    expect(codes).not.toContain('mni');
  }, WALK_TIMEOUT_MS);

  it.each([
    ['a misspelt key', edit('    format_locale: id\n', '    formatlocale: id\n'), 'languages.ace: unknown key "formatlocale"'],
    ['a format_locale outside the registry', edit('    format_locale: id\n', '    format_locale: xx\n'), 'languages.ace: format_locale "xx" is not a registry language'],
    ['a format_locale FormatJS resolves to another region', edit('    format_locale: en-ZA\n', '    format_locale: en-XZ\n'), 'format_locale "en-XZ" is not a registry language, and the pinned FormatJS does not resolve it exactly'],
    ['a format_locale with a numbering system FormatJS does not have', edit('    format_locale: en-u-nu-mtei\n', '    format_locale: en-u-nu-zzzz\n'), 'format_locale "en-u-nu-zzzz" is not a registry language, and the pinned FormatJS does not resolve it exactly'],
    ['a format_locale with a Unicode extension key other than nu', edit('    format_locale: en-u-nu-mtei\n', '    format_locale: en-u-ca-buddhist\n'), 'languages.mni-Mtei: "format_locale" may carry no -u- key but nu'],
    ['a format_locale that is not a BCP 47 tag', edit('    format_locale: en-ZA\n', '    format_locale: en_ZA!\n'), 'languages.ss: "format_locale" must be a BCP 47 tag'],
    ['plurals cldr where CLDR has no plural data', edit('    plurals: other\n    format_locale: id\n    cldr: { plural: false', '    plurals: cldr\n    format_locale: id\n    cldr: { plural: false'), 'cldr.plural is false, so "plurals" must be other'],
    ['a pseudo-locale sourced from a non-language', edit('    source: en\n', '    source: xx\n'), 'pseudo.en-XA: source "xx" is not a registry language'],
    ['an unknown top-level key', `${yamlText}holds: []\n`, 'document: unknown key "holds"'],
    ['accepted labels not shaped like a label', aceAccepted('[ace]'), 'languages.ace: "glotlid_accepted" must be a non-empty list of labels like xxx_Scrp'],
    ['an empty accepted-label list', aceAccepted('[]'), 'languages.ace: "glotlid_accepted" must be a non-empty list'],
    ['an accepted label listed twice', aceAccepted('[ace_Latn, ace_Latn]'), 'languages.ace: "glotlid_accepted" lists a label twice'],
    ['accepted labels on a lid: off language', bare.replace('    glotlid: bod_Tibt\n', '    glotlid: bod_Tibt\n    glotlid_accepted: [bod_Tibt, dzo_Tibt]\n'), 'languages.bo: "glotlid_accepted" is written only where "lid" is on'],
  ])('refuses %s', (_label, text, expected) => {
    expect(problems(text).some((problem) => problem.includes(expected))).toBe(true);
  }, WALK_TIMEOUT_MS);

  it('accepts a format_locale the pinned FormatJS resolves exactly in every format class: en-ZA, en-u-nu-mtei', () => {
    const byCode = new Map(readRegistrySource(yamlText).languages.map((l) => [l.code, l.formatLocale]));
    expect(['ss', 've', 'nr', 'mni-Mtei'].map((c) => byCode.get(c))).toEqual(['en-ZA', 'en-ZA', 'en-ZA', 'en-u-nu-mtei']);
    expect(formatLocaleRefusals('en-ZA')).toEqual([]);
    expect(formatLocaleRefusals('en-u-nu-mtei')).toEqual([]);
  }, WALK_TIMEOUT_MS);

  it('says per format class why a tag does not resolve exactly; ListFormat takes no -u- key', () => {
    expect(formatLocaleRefusals('en-u-nu-zzzz')).toEqual([
      'NumberFormat resolves en, not en-u-nu-zzzz',
      'DateTimeFormat resolves en, not en-u-nu-zzzz',
      'RelativeTimeFormat resolves en, not en-u-nu-zzzz',
    ]);
    expect(formatLocaleRefusals('en-XZ')).toEqual(['NumberFormat', 'DateTimeFormat', 'RelativeTimeFormat', 'ListFormat'].map((c) => `${c} resolves en, not en-XZ`));
    expect(formatLocaleRefusals('xx')).toEqual(['NumberFormat', 'DateTimeFormat', 'RelativeTimeFormat', 'ListFormat'].map((c) => `${c}: no locale-data file on xx's chain`));
  }, WALK_TIMEOUT_MS);

  it('reads accepted labels where the drill set them, and none where it did not', () => {
    const ace = readRegistrySource(aceAccepted('[ace_Latn, min_Latn]')).languages.find((l) => l.code === 'ace');
    expect(ace?.glotlidAccepted).toEqual(['ace_Latn', 'min_Latn']);
    expect(readRegistrySource(bare).languages.every((l) => l.glotlidAccepted === undefined)).toBe(true);
  }, WALK_TIMEOUT_MS);

  it('refuses an excluded code listed as a language', () => {
    const source = readRegistrySource(yamlText);
    const excluded = source.excluded[0]?.code ?? '';
    const text = edit('  - code: ace\n', `  - code: ${excluded}\n`);
    expect(problems(text)).toContain(`excluded.${excluded}: also listed under languages`);
  }, WALK_TIMEOUT_MS);
});
