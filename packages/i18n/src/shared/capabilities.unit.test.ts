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
      REQUIRED_INTL_APIS.map((api) => `${api}:zz`),
    );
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
