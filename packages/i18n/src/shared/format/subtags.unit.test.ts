import { describe, expect, it } from 'vitest';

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
});
