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
    (replacement as unknown as Record<string, unknown>)['PluralRules'] = Object.assign(function PluralRules() { /* a constructor stub */ }, {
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

  it('requires the plural rules of the locale a language’s numbers and relative times format as', () => {
    // kbd formats both as ru, and its own plurals are only `other`: a loader that registered no ru rules is refused.
    const loaded = (...tags: string[]) => {
      const replacement = intlWithout();
      (replacement as unknown as Record<string, unknown>)['PluralRules'] = Object.assign(function PluralRules() { /* a constructor stub */ }, {
        supportedLocalesOf: (asked: readonly string[]) => asked.filter((tag) => tags.includes(tag)),
      });
      vi.stubGlobal('Intl', replacement);
      return detectIntlCapabilities([toLocaleTag('kbd')]).missingLocaleData.filter((pair) => pair.startsWith('PluralRules:'));
    };

    expect(loaded()).toEqual(['PluralRules:ru']);
    expect(loaded('ru')).toEqual([]);
    expect(() => {
      loaded();
      assertIntlCapabilities([toLocaleTag('kbd')]);
    }).toThrow(/PluralRules:ru/);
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

  /** `Intl` with `api` replaced by a constructor that holds only `knows` locales' data. */
  const holding = (api: string, ...knows: string[]): void => {
    const replacement = intlWithout();
    (replacement as unknown as Record<string, unknown>)[api] = Object.assign(function Stub() { /* a constructor stub */ }, {
      supportedLocalesOf: (locales: readonly string[]) => locales.filter((l) => knows.includes(l)),
    });
    vi.stubGlobal('Intl', replacement);
  };
  const missing = (api: string, tag: string): string[] =>
    detectIntlCapabilities([toLocaleTag(tag)]).missingLocaleData.filter((p) => p.startsWith(`${api}:`));

  // ace formats every set as id (its registry format_locale); ltg every set as lv, since the pinned FormatJS has no
  // ltg data (decision 78). No registry language formats one set as another locale and the rest as itself.
  it.each([
    ['DateTimeFormat', 'lv'],
    ['NumberFormat', 'lv'],
    ['RelativeTimeFormat', 'lv'],
    ['ListFormat', 'lv'],
  ])('checks %s at the locale that formats its set (PD-112)', (api, ltgFormatsAs) => {
    holding(api, 'id');
    expect(missing(api, 'ace')).toEqual([]);
    // Control: ace's own data does not stand in for id's, which it formats with.
    holding(api, 'ace');
    expect(missing(api, 'ace')).toEqual([`${api}:id`]);
    expect(() => {
      assertIntlCapabilities([toLocaleTag('ace')]);
    }).toThrow(`${api}:id`);
    // ltg is checked at lv, not at its own tag.
    holding(api);
    expect(missing(api, 'ltg')).toEqual([`${api}:${ltgFormatsAs}`]);
    holding(api, ltgFormatsAs);
    expect(missing(api, 'ltg')).toEqual([]);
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
