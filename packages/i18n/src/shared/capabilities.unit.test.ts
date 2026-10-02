import { afterEach, describe, expect, it, vi } from 'vitest';

import { assertIntlCapabilities, detectIntlCapabilities, REQUIRED_INTL_APIS } from './capabilities.js';
import { IntlCapabilityError } from './errors.js';
import { toLocaleTag } from './locale.js';

/**
 * A stand-in `Intl` with `omitted` constructors removed — the Hermes shape,
 * reproduced rather than read out of the Hermes docs. `Intl`'s own properties
 * are non-enumerable, so they are copied by name, not by spread.
 */
function intlWithout(...omitted: readonly string[]): typeof Intl {
  const replacement: Record<string, unknown> = {};
  for (const name of Object.getOwnPropertyNames(Intl)) {
    if (!omitted.includes(name)) {
      replacement[name] = (Intl as unknown as Record<string, unknown>)[name];
    }
  }
  return replacement as unknown as typeof Intl;
}

const EN = toLocaleTag('en');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('detectIntlCapabilities', () => {
  it('reports nothing missing on a runtime with full Intl', () => {
    expect(detectIntlCapabilities([EN])).toEqual({ missingApis: [], missingLocaleData: [] });
  });

  it('names exactly the constructors Hermes lacks', () => {
    vi.stubGlobal('Intl', intlWithout('PluralRules', 'RelativeTimeFormat', 'ListFormat'));

    expect(detectIntlCapabilities().missingApis).toEqual([
      'ListFormat',
      'PluralRules',
      'RelativeTimeFormat',
    ]);
  });

  it('reports a constructor that exists but carries no data for the locale', () => {
    // `zz` is well-formed and has no ICU data anywhere: the polyfill-installed-
    // but-locale-data-forgotten shape, which a constructor check alone misses.
    const report = detectIntlCapabilities([toLocaleTag('zz')]);

    expect(report.missingApis).toEqual([]);
    expect(report.missingLocaleData).toEqual(
      REQUIRED_INTL_APIS.filter((api) => api !== 'Collator').map((api) => `${api}:zz`),
    );
  });

  it('skips PluralRules data for a plurals: other language only (PD-107)', () => {
    // A polyfilled PluralRules with no locale data at all: the React Native shape for ba, which FormatJS ships none for.
    const replacement = intlWithout();
    (replacement as unknown as Record<string, unknown>)['PluralRules'] = Object.assign(function PluralRules() {}, {
      supportedLocalesOf: () => [],
    });
    vi.stubGlobal('Intl', replacement);
    const plurals = (tag: string) =>
      detectIntlCapabilities([toLocaleTag(tag)]).missingLocaleData.filter((pair) => pair.startsWith('PluralRules:'));

    expect(plurals('ba')).toEqual([]);
    expect(plurals('mi')).toEqual([]);
    // Control: hy has plural categories, so its missing data is still reported.
    expect(plurals('hy')).toEqual(['PluralRules:hy']);
    expect(() => {
      assertIntlCapabilities([toLocaleTag('hy')]);
    }).toThrow(/PluralRules:hy/);
  });

  it('requires Intl.Collator but not collation data for the locale (PD-112)', () => {
    // ba has no collation of its own: Collator reports no data for it, and root order is correct.
    expect(Intl.Collator.supportedLocalesOf(['ba'], { localeMatcher: 'lookup' })).toEqual([]);
    expect(detectIntlCapabilities([toLocaleTag('ba')]).missingLocaleData).toEqual([]);
    // Control: an engine without Intl.Collator still fails.
    vi.stubGlobal('Intl', intlWithout('Collator'));
    expect(() => {
      assertIntlCapabilities([toLocaleTag('ba')]);
    }).toThrow(IntlCapabilityError);
    expect(detectIntlCapabilities([toLocaleTag('ba')]).missingApis).toEqual(['Collator']);
  });

  it('checks a data-bearing constructor at the locale that formats the set (PD-112)', () => {
    // ace's dates format as id's (its registry format_locale): a DateTimeFormat holding only `knows` locales' data.
    const withDates = (...knows: string[]) => {
      const replacement = intlWithout();
      (replacement as unknown as Record<string, unknown>)['DateTimeFormat'] = Object.assign(function DateTimeFormat() {}, {
        supportedLocalesOf: (locales: readonly string[]) => locales.filter((l) => knows.includes(l)),
      });
      vi.stubGlobal('Intl', replacement);
      return detectIntlCapabilities([toLocaleTag('ace')]).missingLocaleData.filter((p) => p.startsWith('DateTimeFormat:'));
    };

    expect(withDates('id')).toEqual([]);
    // Control: ace's own data does not stand in for id's, which it formats with.
    expect(withDates('ace')).toEqual(['DateTimeFormat:id']);
    expect(() => {
      assertIntlCapabilities([toLocaleTag('ace')]);
    }).toThrow(/DateTimeFormat:id/);
  });

  it('accepts a region tag served by its language data', () => {
    expect(detectIntlCapabilities([toLocaleTag('de-CH')]).missingLocaleData).toEqual([]);
  });
});

describe('assertIntlCapabilities', () => {
  it('returns silently on a runtime with full Intl', () => {
    expect(() => {
      assertIntlCapabilities([EN]);
    }).not.toThrow();
  });

  it('throws IntlCapabilityError when PluralRules, RelativeTimeFormat and ListFormat are absent', () => {
    vi.stubGlobal('Intl', intlWithout('PluralRules', 'RelativeTimeFormat', 'ListFormat'));

    expect(() => {
      assertIntlCapabilities([EN]);
    }).toThrow(IntlCapabilityError);
  });

  it('names every absent API on the thrown error', () => {
    vi.stubGlobal('Intl', intlWithout('PluralRules', 'RelativeTimeFormat', 'ListFormat'));

    try {
      assertIntlCapabilities([EN]);
      expect.unreachable('assertIntlCapabilities returned on a runtime missing three Intl APIs');
    } catch (error) {
      expect(error).toBeInstanceOf(IntlCapabilityError);
      const capabilityError = error as IntlCapabilityError;
      expect(capabilityError.name).toBe('IntlCapabilityError');
      expect(capabilityError.missingApis).toEqual([
        'Intl.ListFormat',
        'Intl.PluralRules',
        'Intl.RelativeTimeFormat',
      ]);
      expect(capabilityError.message).toContain('@galanov-and-co/i18n/polyfill/react-native');
    }
  });

  it('throws when a constructor is present but its locale data is not', () => {
    expect(() => {
      assertIntlCapabilities([toLocaleTag('zz')]);
    }).toThrow(IntlCapabilityError);
  });
});
