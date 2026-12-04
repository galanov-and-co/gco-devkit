import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatList } from '../shared/format/list.js';
import { formatNumber } from '../shared/format/number.js';
import { getPluralRules, selectPlural } from '../shared/format/plural.js';
import { formatRelativeTime } from '../shared/format/relative-time.js';
import { toLocaleTag } from '../shared/locale.js';
import { hasOtherOnlyPlurals, pluralRuleFor, resolveFormatLocale } from './format-locale.js';
import { PLURAL_LOCALES, SCRIPTED_CODES } from './format.generated.js';
import { LANGUAGES } from './languages.js';
import { match } from './match.js';
import { DATA_SETS } from './sets.js';

describe('resolveFormatLocale', () => {
  it.each([
    ['ace', 'number', 'id'],
    ['ace', 'date', 'id'],
    ['ace', 'list', 'id'],
    ['azb', 'relativeTime', 'fa'],
    ['new', 'date', 'ne'],
    ['crh-Latn', 'list', 'tr'],
    ['ny', 'date', 'en'],
    ['ny', 'number', 'en'],
    ['gn', 'number', 'gn'],
    ['ny-MW', 'date', 'en'],
    ['iu', 'date', 'en'],
    ['kaa-Latn', 'date', 'uz'],
    ['kaa-Latn', 'list', 'uz'],
    ['mni-Mtei', 'date', 'en-u-nu-mtei'],
    ['ss', 'date', 'en-ZA'],
    ['kaa', 'date', 'uz'],
    ['kaa-UZ', 'date', 'uz'],
    ['kaa-Cyrl', 'date', 'kaa-Cyrl'],
    ['kaa-Cyrl-UZ', 'date', 'kaa-Cyrl-UZ'],
    ['crh', 'list', 'tr'],
    ['crh-UA', 'list', 'tr'],
    ['mni', 'date', 'en-u-nu-mtei'],
    ['mhr', 'date', 'ru'],
    ['de', 'date', 'de'],
    ['de-CH', 'date', 'de-CH'],
    ['pt-BR', 'number', 'pt-BR'],
    ['ki', 'list', 'ki'],
    ['zgh', 'date', 'zgh'],
  ] as const)('%s formats %s as %s', (tag, set, expected) => {
    expect(resolveFormatLocale(tag, set)).toBe(expected);
  });

  it('reads a tag without a script as the one scripted code the matcher resolves it to', () => {
    expect(Object.keys(SCRIPTED_CODES).length).toBeGreaterThan(0);
    const declared = LANGUAGES.map((l) => l.code);
    for (const [language, code] of Object.entries(SCRIPTED_CODES)) {
      expect(match([language], declared, { mode: 'production' })).toBe(code);
      for (const set of DATA_SETS) {
        const proxy = resolveFormatLocale(code, set);
        expect(resolveFormatLocale(language, set)).toBe(proxy === code ? language : proxy);
      }
    }
  });

  // Which sets the pinned FormatJS lacks is the registry test's to hold (`registry.integration.test.ts`, which reads
  // the install); here a set CLDR has stays on the language unless it is a format set routed to the format_locale.
  it('proxies every set CLDR lacks, and keeps every other on the language or, for a format set, its format_locale', () => {
    for (const language of LANGUAGES) {
      for (const set of DATA_SETS) {
        const allowed = language.cldr[set] ? [language.code, ...(set === 'plural' ? [] : [language.formatLocale])] : [language.formatLocale];
        expect(allowed, `${language.code}.${set}`).toContain(resolveFormatLocale(language.code, set));
      }
    }
  });
});

describe('the plural locale of a language the engine does not claim (decisions.md PD-140)', () => {
  afterEach(() => vi.restoreAllMocks());

  /** The locale `pluralRuleFor` builds `tag`'s rules with. */
  const builtWith = (tag: string): string => {
    let built = '';
    pluralRuleFor(tag, (locale) => {
      built = locale;
      return new Intl.PluralRules(locale);
    });
    return built;
  };
  const claimNothing = () => vi.spyOn(Intl.PluralRules, 'supportedLocalesOf').mockReturnValue([]);

  it('builds the rules with the registry\'s plural locale, for the code, its region and a scriptless tag', () => {
    const asked = claimNothing();
    expect([builtWith('ny'), builtWith('ny-MW'), builtWith('iu'), builtWith('tpi')]).toEqual([
      PLURAL_LOCALES['ny'],
      PLURAL_LOCALES['ny'],
      PLURAL_LOCALES['iu'],
      PLURAL_LOCALES['tpi'],
    ]);
    // The engine is asked with the lookup matcher: best fit may answer through its default locale.
    expect(asked).toHaveBeenCalledWith(['ny-MW'], { localeMatcher: 'lookup' });
    expect(selectPlural(21, toLocaleTag('ny'))).toBe('other');
    expect(selectPlural(2, toLocaleTag('iu'))).toBe('two');
  });

  it('builds them with the language\'s own tag where the engine claims it, as Node does', () => {
    expect(Intl.PluralRules.supportedLocalesOf(['ny'], { localeMatcher: 'lookup' })).toEqual(['ny']);
    expect([builtWith('ny'), builtWith('ny-MW'), builtWith('iu')]).toEqual(['ny', 'ny-MW', 'iu']);
  });

  it('never asks the engine for a language with no plural locale, and never renames a plurals: other language', () => {
    const asked = claimNothing();
    expect(PLURAL_LOCALES['de']).toBeUndefined();
    expect([builtWith('de'), builtWith('de-AT')]).toEqual(['de', 'de-AT']);
    expect(asked).not.toHaveBeenCalled();
    expect(pluralRuleFor('mhr').select(1)).toBe('other');
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('plural rules', () => {
  it('select other for every count where CLDR has no plural rules (plurals: other)', () => {
    for (const code of ['ace', 'ki', 'zgh', 'mni-Mtei', 'mi', 'mhr-RU']) {
      expect(hasOtherOnlyPlurals(code), code).toBe(true);
      for (const n of [0, 1, 2, 5, 21]) expect(selectPlural(n, toLocaleTag(code)), `${code} ${n}`).toBe('other');
    }
  });

  it("never borrow the proxy's rules: mhr formats with ru, whose 1 is `one`, and still takes other", () => {
    expect(resolveFormatLocale('mhr', 'plural')).toBe('ru');
    expect(new Intl.PluralRules('ru').select(1)).toBe('one');
    expect(pluralRuleFor('mhr').select(1)).toBe('other');
  });

  it('select other for a scriptless kaa or crh, as for kaa-Latn and crh-Latn, but not for kaa-Cyrl', () => {
    for (const tag of ['kaa', 'kaa-UZ', 'crh', 'crh-UA']) {
      expect(hasOtherOnlyPlurals(tag)).toBe(true);
      expect(pluralRuleFor(tag).select(1)).toBe('other');
    }
    expect(hasOtherOnlyPlurals('kaa-Cyrl')).toBe(false);
  });

  it("use the language's own CLDR rules otherwise", () => {
    expect(selectPlural(1, toLocaleTag('en'))).toBe('one');
    expect(selectPlural(2, toLocaleTag('ar'))).toBe('two');
    expect(selectPlural(1, toLocaleTag('ja'))).toBe('other');
    expect(getPluralRules(toLocaleTag('ru'))).toBe(getPluralRules(toLocaleTag('ru')));
  });

  it('match the registry: 46 languages take other only', () => {
    const other = LANGUAGES.filter((language) => hasOtherOnlyPlurals(language.code));
    expect(other.map((l) => l.code)).toEqual(LANGUAGES.filter((l) => l.plurals === 'other').map((l) => l.code));
    expect(other).toHaveLength(46);
  });

  // A language whose numbers the pinned FormatJS alone lacks (ny, decision 78) keeps its own CLDR plural rules.
  it('are other only for every language CLDR has no number data for', () => {
    const proxied = LANGUAGES.filter((l) => !l.cldr.number);
    expect(proxied.length).toBeGreaterThan(0);
    expect(proxied.filter((l) => !hasOtherOnlyPlurals(l.code)).map((l) => l.code)).toEqual([]);
  });
});

describe('the formatters', () => {
  it('format a proxied set with the format_locale and an own set with the language', () => {
    expect(formatNumber(1234.5, toLocaleTag('ace'))).toBe(formatNumber(1234.5, toLocaleTag('id')));
    expect(formatList(['a', 'b', 'c'], toLocaleTag('ace'))).toBe(formatList(['a', 'b', 'c'], toLocaleTag('id')));
    expect(formatRelativeTime({ value: 3, unit: 'day' }, toLocaleTag('azb'))).toBe(
      formatRelativeTime({ value: 3, unit: 'day' }, toLocaleTag('fa')),
    );
    expect(formatList(['a', 'b', 'c'], toLocaleTag('de'))).toBe('a, b und c');
  });
});
