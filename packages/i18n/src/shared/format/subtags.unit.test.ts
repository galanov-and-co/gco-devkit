import { describe, expect, it } from 'vitest';

import { IntlCapabilityError } from '../errors.js';
import { maximizeLocale } from './subtags.js';

describe('maximizeLocale', () => {
  it("fills a bare language with CLDR's likely script and region", () => {
    expect(maximizeLocale('en')).toEqual({ language: 'en', script: 'Latn', region: 'US' });
    expect(maximizeLocale('ar')).toEqual({ language: 'ar', script: 'Arab', region: 'EG' });
    expect(maximizeLocale('zh-Hant')).toEqual({ language: 'zh', script: 'Hant', region: 'TW' });
  });

  it('keeps what the tag spells', () => {
    expect(maximizeLocale('pt-BR')).toEqual({ language: 'pt', script: 'Latn', region: 'BR' });
    expect(maximizeLocale('en-XA')?.region).toBe('XA');
  });

  it('returns undefined for a tag the runtime cannot parse', () => {
    expect(maximizeLocale('en_US')).toBeUndefined();
    expect(maximizeLocale('')).toBeUndefined();
  });

  it('throws IntlCapabilityError on a runtime with no Intl.Locale, rather than answering undefined', () => {
    const locale = Object.getOwnPropertyDescriptor(Intl, 'Locale');
    Object.defineProperty(Intl, 'Locale', { value: undefined, configurable: true, writable: true });
    try {
      expect(() => maximizeLocale('en')).toThrow(IntlCapabilityError);
      expect(() => maximizeLocale('en')).toThrow(/missing Intl APIs: Intl\.Locale/);
    } finally {
      Object.defineProperty(Intl, 'Locale', locale as PropertyDescriptor);
    }
    expect(maximizeLocale('en')?.region).toBe('US');
  });

  it('answers undefined only for the RangeError of an unparsable tag; any other fault is thrown', () => {
    const locale = Object.getOwnPropertyDescriptor(Intl, 'Locale');
    const broken = function Locale(): never {
      throw new TypeError('Locale.prototype.maximize is not a function');
    };
    Object.defineProperty(Intl, 'Locale', { value: broken, configurable: true, writable: true });
    try {
      expect(() => maximizeLocale('en')).toThrow(TypeError);
    } finally {
      Object.defineProperty(Intl, 'Locale', locale as PropertyDescriptor);
    }
  });
});
