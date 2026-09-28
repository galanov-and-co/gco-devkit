/** The generator's reading of `registry/languages.yaml`: every field validated, unknown keys refused. */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { REGISTRY_YAML } from '../../scripts/registry-build.ts';
import { RegistrySourceError, readRegistrySource } from '../../scripts/registry/source.ts';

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

describe('readRegistrySource', () => {
  it('reads the registry: 216 languages, 2 pseudo-locales, 98 excluded, 7 probed engines', () => {
    const source = readRegistrySource(yamlText);
    expect(source.languages).toHaveLength(216);
    expect(source.pseudo.map((p) => p.code)).toEqual(['en-XA', 'ar-XB']);
    expect(source.excluded).toHaveLength(98);
    expect(source.probed).toHaveLength(7);
  });

  it('declares Meitei as mni-Mtei and no bare mni', () => {
    const codes = readRegistrySource(yamlText).languages.map((l) => l.code);
    expect(codes).toContain('mni-Mtei');
    expect(codes).not.toContain('mni');
  });

  it.each([
    ['a misspelt key', edit('    format_locale: id\n', '    formatlocale: id\n'), 'languages.ace: unknown key "formatlocale"'],
    ['a format_locale outside the registry', edit('    format_locale: id\n', '    format_locale: xx\n'), 'languages.ace: format_locale "xx" is not a registry language'],
    ['plurals cldr where CLDR has no plural data', edit('    plurals: other\n    format_locale: id\n    cldr: { plural: false', '    plurals: cldr\n    format_locale: id\n    cldr: { plural: false'), 'cldr.plural is false, so "plurals" must be other'],
    ['a pseudo-locale sourced from a non-language', edit('    source: en\n', '    source: xx\n'), 'pseudo.en-XA: source "xx" is not a registry language'],
    ['an unknown top-level key', `${yamlText}holds: []\n`, 'document: unknown key "holds"'],
  ])('refuses %s', (_label, text, expected) => {
    expect(problems(text).some((problem) => problem.includes(expected))).toBe(true);
  });

  it('refuses an excluded code listed as a language', () => {
    const source = readRegistrySource(yamlText);
    const excluded = source.excluded[0]?.code ?? '';
    const text = edit('  - code: ace\n', `  - code: ${excluded}\n`);
    expect(problems(text)).toContain(`excluded.${excluded}: also listed under languages`);
  });
});
