import { describe, expect, it } from 'vitest';

import { localePaths, servedLocale } from './served-locale.ts';
import { SERVED_LOCALES } from './server-t.ts';

describe('the languages a [locale] page is served in', () => {
  it('names a served language and nothing else', () => {
    expect(servedLocale('en')).toBe('en');
    expect(servedLocale('xx')).toBeUndefined();
    expect(servedLocale(undefined)).toBeUndefined();
  });

  it('builds one path per served language', () => {
    expect(localePaths().map(({ params }) => params.locale)).toEqual([...SERVED_LOCALES]);
  });
});
