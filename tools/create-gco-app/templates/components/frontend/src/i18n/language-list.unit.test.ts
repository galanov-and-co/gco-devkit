import { describe, expect, it } from 'vitest';

import { languageEntries } from './language-list.ts';
import { USER_FACING_LOCALES } from './locales.ts';

describe('the languages page entries', () => {
  it('names each language in itself, with its own direction', () => {
    expect(languageEntries(['ar', 'ja', 'zh-Hant'])).toEqual([
      { tag: 'ar', name: 'العربية', dir: 'rtl' },
      { tag: 'ja', name: '日本語', dir: 'ltr' },
      { tag: 'zh-Hant', name: '繁體中文', dir: 'ltr' },
    ]);
  });

  it('lists every user-facing language and no pseudo-locale', () => {
    const tags = languageEntries(USER_FACING_LOCALES).map((entry) => entry.tag);
    expect(tags).toEqual([...USER_FACING_LOCALES]);
    expect(tags).not.toContain('en-XA');
  });

  it('refuses a tag the registry does not hold', () => {
    expect(() => languageEntries(['xx'])).toThrow('xx is not a registry language');
  });
});
