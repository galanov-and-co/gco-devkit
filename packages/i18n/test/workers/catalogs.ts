/**
 * The catalogs `catalogFor`'s tests serve through a real `ASSETS` binding, as `sync` would write them: compiled
 * by `./build` from these sources. `test/workers/assets/_i18n/` holds the compiled files;
 * `catalogs.integration.test.ts` fails when they drift from what the compiler writes now.
 */
import { compileSource, compileTranslation } from '../../src/build/index.js';
import type { SourceCatalog, TranslationCatalog } from '../../src/build/index.js';

const EN: SourceCatalog = {
  greeting: { message: 'Hello, {name}!', context: 'Greets the signed-in user' },
  title: { message: 'Welcome to the library', context: 'Home page heading' },
};

const TRANSLATIONS: Readonly<Record<string, TranslationCatalog>> = {
  fr: { greeting: 'Bonjour, {name} !', title: 'Bienvenue à la bibliothèque' },
  // Cyrillic: two UTF-8 bytes per letter, so the file weighs far more in bytes than in UTF-16 characters.
  ru: {
    greeting: 'Здравствуйте, {name}!',
    title: 'Добро пожаловать в библиотеку, где сказки читают перед сном каждый вечер',
  },
  'en-XA': { greeting: '[Ĥéļļö, {name}!~~~]', title: '[Ŵéļçöɱé ţö ţĥé ļîƀŕåŕý~~~~~~]' },
};

/** Each served file's name and its JSON text, English first. */
export function compiledCatalogs(): Record<string, string> {
  const source = compileSource(EN);
  const files: Record<string, string> = { 'en.json': `${JSON.stringify(source.catalog)}\n` };
  for (const [locale, catalog] of Object.entries(TRANSLATIONS)) {
    const { catalog: compiled, problems } = compileTranslation(catalog, { locale, source });
    if (problems.length > 0) throw new Error(`${locale} does not compile: ${JSON.stringify(problems)}`);
    files[`${locale}.json`] = `${JSON.stringify(compiled)}\n`;
  }
  return files;
}
