/** The catalog read: the generated `loadCatalog`, the 10 MB bound, a missing catalog. */
import { CatalogNotFoundError, CatalogTooLargeError } from '@galanov-and-co/i18n';

import { MAX_CATALOG_BYTES, catalogOf, utf8Bytes } from '@/utils/i18n/catalog';
import { loadCatalog } from '@/utils/i18n/catalogs';
import { LOCALES } from '@/utils/i18n/locales';

describe('catalogOf', () => {
  it('bounds a catalog at 10 MB (10 MiB) of UTF-8', () => {
    expect(MAX_CATALOG_BYTES).toBe(10 * 1024 * 1024);
  });

  it('reads every shipped language through the generated loadCatalog, each within the bound', () => {
    for (const locale of LOCALES) {
      expect(() => catalogOf(locale)).not.toThrow();
    }
    expect(catalogOf('en')['app.home.title']).toBe(loadCatalog('en')?.['app.home.title']);
  });

  it('refuses a catalog over the bound, naming its size', () => {
    const load = () => ({ 'app.home.title': 'é'.repeat(6) });
    expect(() => catalogOf('fr', { load, maxBytes: 30 })).toThrow(CatalogTooLargeError);
    expect(() => catalogOf('fr', { load, maxBytes: 30 })).toThrow(/is 33 bytes/);
    expect(() => catalogOf('fr', { load, maxBytes: 33 })).not.toThrow();
  });

  it('throws CatalogNotFoundError when the build has no catalog for the language', () => {
    expect(() => catalogOf('en-XA', { load: () => undefined })).toThrow(CatalogNotFoundError);
  });
});

describe('utf8Bytes', () => {
  it('counts one to four bytes per code point', () => {
    expect(utf8Bytes('a')).toBe(1);
    expect(utf8Bytes('é')).toBe(2);
    expect(utf8Bytes('€')).toBe(3);
    expect(utf8Bytes('😀')).toBe(4);
    expect(utf8Bytes('aé€😀')).toBe(10);
  });
});
