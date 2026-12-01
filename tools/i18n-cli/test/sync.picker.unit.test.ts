import { compileSource, compileTranslation, generateTypes, languageNames, writeMatchTable } from '@galanov-and-co/i18n/build';
import type { SourceCatalog } from '@galanov-and-co/i18n/build';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';

import { readLock, writeLock } from '../src/lock/format.js';
import { textHash } from '../src/lock/hash.js';
import { preflight } from '../src/preflight/index.js';
import { readProduct } from '../src/product.js';
import { listFiles, sync } from '../src/sync/index.js';
import { OFFER_KEYS, PICKER_KEYS, namedCatalog, offerFiles, pickerTableModule } from '../src/sync/picker.js';
import { fill } from './fill.js';
import { copyFixture, lines, omitAllBut, omitFrom, read, readJson, runCheck, runPreflight, runSync, translatedFixture, translateWrite, writeJson } from './helpers.js';

type Catalog = Record<string, unknown>;

/** `root`'s English with `keys` added, each a plain message with a context. */
function addKeys(root: string, keys: Readonly<Record<string, string>>): void {
  const en = readJson<Record<string, unknown>>(root, 'i18n/en.json');
  for (const [key, message] of Object.entries(keys)) en[key] = { message, context: 'Added by a test.' };
  writeJson(root, 'i18n/en.json', en);
}

/** The shipped sets the picker fixture's components resolve to, outside production and in it. */
const SHIPPED = ['de', 'en', 'ht', 'en-XA', 'ar-XB'];
const PRODUCTION = ['de', 'en', 'ht'];

describe('picker outputs: the switch', () => {
  it('writes nothing new for a product without the picker keys', () => {
    const root = translatedFixture('web-mobile-worker');
    const files = listFiles(root, '.');
    expect(files.filter((f) => f.endsWith('picker-table.ts') || f.includes('/_i18n/offer/'))).toEqual([]);
    for (const file of files.filter((f) => /(_i18n|catalogs)\/[^/]+\.json$/.test(f))) {
      expect(Object.keys(readJson<Catalog>(root, file)).filter((k) => k.startsWith("language.")), file).toEqual([]);
    }
    for (const file of files.filter((f) => f.endsWith('messages.d.ts'))) expect(read(root, file)).not.toContain("'language.");
  });

  it.each(PICKER_KEYS)('%s alone switches the names on for the website and the mobile app, never the Worker', (key) => {
    const root = copyFixture('web-mobile-worker');
    addKeys(root, { [key]: 'Language' });
    runSync(root);
    for (const dir of ['website/public/_i18n', 'mobile/app/src/utils/i18n/catalogs']) {
      expect(readJson<Catalog>(root, `${dir}/fr.json`)['language.ru'], dir).toBe(languageNames('fr', ['en', 'fr', 'ru', 'en-XA', 'ar-XB']).names['ru']);
    }
    expect(read(root, 'website/src/i18n/messages.d.ts')).toContain("'language.ru'");
    expect(read(root, 'mobile/app/src/utils/i18n/messages.d.ts')).toContain("'language.ru'");
    expect(Object.keys(readJson<Catalog>(root, 'workers/api/public/_i18n/fr.json')).filter((k) => k.startsWith("language."))).toEqual([]);
    expect(read(root, 'workers/api/src/i18n/messages.d.ts')).not.toContain("'language.");
    // The table and the offer files are the website picker's: web.picker.label alone switches them on.
    const web = key === 'web.picker.label';
    expect(listFiles(root, 'website/src/i18n').includes('website/src/i18n/picker-table.ts')).toBe(web);
  });

  it('refuses an English key named language.*, naming it, so a name never overwrites it', () => {
    const root = copyFixture('picker');
    addKeys(root, { 'language.x': 'Mine' });
    expect(lines(runPreflight(root, 'sync'))).toContain(
      "i18n/en.json language.x: is a language.* key, which sync writes with each shipped language's name while the language picker's keys are in English. | rename the key in i18n/en.json.",
    );
  });

  it('takes a language.* key in a product without the picker keys, as before', () => {
    const root = copyFixture('web-only');
    addKeys(root, { 'language.x': 'Mine' });
    expect(runPreflight(root, 'sync')).toEqual([]);
  });
});

describe('picker outputs: the names', () => {
  it('names every shipped language in each page language, in every built catalog, web and mobile', () => {
    const root = translatedFixture('picker');
    expect(readJson<{ components: Record<string, { shipped: string[] }> }>(root, 'i18n/resolved-sets.json').components['web']!.shipped).toEqual(PRODUCTION);
    for (const dir of ['website/public/_i18n', 'mobile/app/src/utils/i18n/catalogs']) {
      for (const page of SHIPPED) {
        const catalog = readJson<Catalog>(root, `${dir}/${page}.json`);
        const { names, fallback } = languageNames(page, SHIPPED);
        expect(Object.fromEntries(Object.entries(catalog).filter(([k]) => k.startsWith("language.")))).toEqual({
          ...Object.fromEntries(SHIPPED.map((tag) => [`language.${tag}`, names[tag]])),
          'language.fallback': fallback.join(' '),
        });
      }
    }
  });

  it('lists no fallback on a de page, and every language on an ht page, which CLDR does not name in', () => {
    const root = translatedFixture('picker');
    expect(readJson<Catalog>(root, 'website/public/_i18n/de.json')['language.fallback']).toBe('');
    expect(readJson<Catalog>(root, 'website/public/_i18n/ht.json')['language.fallback']).toBe(SHIPPED.join(' '));
    expect(readJson<Catalog>(root, 'website/public/_i18n/de.json')['language.de']).not.toBe(readJson<Catalog>(root, 'website/public/_i18n/ht.json')['language.de']);
  });

  it("keeps every other message of the page's catalog as compiled", () => {
    const en: SourceCatalog = { a: { message: 'A', context: 'x' } };
    const compiled = compileTranslation({ a: 'Ein A' }, { locale: 'de', source: compileSource(en) }).catalog;
    const named = namedCatalog(compiled, 'de', ['en', 'de']);
    expect(named).toEqual({ a: 'Ein A', ...Object.fromEntries(['en', 'de'].map((t) => [`language.${t}`, languageNames('de', ['en', 'de']).names[t]])), 'language.fallback': '' });
    expect(compiled).toEqual({ a: 'Ein A' });
  });

  it("types language.<shipped> and language.fallback: an unknown tag's key does not typecheck", () => {
    const root = translatedFixture('picker');
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-types-'));
    scratch.push(dir);
    for (const component of ['website/src/i18n', 'mobile/app/src/utils/i18n']) {
      writeFileSync(path.join(dir, 'messages.d.ts'), read(root, `${component}/messages.d.ts`));
      writeFileSync(
        path.join(dir, 'use.ts'),
        [
          "import type { MessageKey } from '@galanov-and-co/i18n';",
          ...SHIPPED.map((tag, i) => `export const k${i}: MessageKey = 'language.${tag}';`),
          "export const fallback: MessageKey = 'language.fallback';",
          "export const label: MessageKey = 'web.picker.label';",
          '// @ts-expect-error: fr is not shipped',
          "export const unknown: MessageKey = 'language.fr';",
          '',
        ].join('\n'),
      );
      expect(diagnostics(dir), component).toEqual([]);
    }
    // Control: against the types English alone gives, each shipped name key and language.fallback fail.
    writeFileSync(path.join(dir, 'messages.d.ts'), generateTypes(readJson<SourceCatalog>(root, 'i18n/en.json')));
    expect(diagnostics(dir)).toHaveLength(SHIPPED.length + 1);
  });
});

describe('picker outputs: components on different sets', () => {
  /**
   * narrowed-mobile (website tiers 0–1, mobile tier 0) with the website picker's key, translated. Of tier 1 the website
   * keeps az and hy, the website-only languages: the first call is the file's first sync of a Tier 1 product, and pays
   * the process's cold FormatJS date work (`writeFormatData`) for each language the website ships, 23 here instead of
   * 78 (gco-devkit#1533).
   */
  function narrowed(): string {
    const root = copyFixture('narrowed-mobile');
    omitFrom(root, omitAllBut(1, 'az', 'hy'));
    addKeys(root, { 'web.picker.label': 'Language' });
    runSync(root);
    fill(root);
    runSync(root);
    return root;
  }

  /** `sync --component <names>`, as a component's own dev and build scripts run it. */
  function scopedSync(root: string, names: readonly string[]): readonly string[] {
    const product = readProduct(root);
    const { ready, problems } = preflight(product, 'sync', { components: names });
    if (ready === undefined) throw new Error(JSON.stringify(problems));
    return sync(product, ready, { components: names }).written;
  }

  /**
   * The timeout of the test below, whose `narrowed()` is the file's first sync of a Tier 1 product: it pays the process's
   * cold FormatJS date work, and the scoped tests after it reuse it. On CI it took up to 27.0 s in 244 runs
   * (gco-devkit#1416) and 32.4 s, timed out, on a release PR (gco-devkit#1533), syncing 78 languages; with 23 since
   * gco-devkit#1536 it took 3.9 s. 75 s is over twice the slowest, as in `sync.unit.test.ts`.
   */
  const COLD_SYNC_TIMEOUT_MS = 75_000;

  it("types each component's names over its own set: the app's types do not name a website-only tag", () => {
    const root = narrowed();
    const sets = readJson<{ components: Record<string, { shipped: string[] }> }>(root, 'i18n/resolved-sets.json').components;
    const webOnly = sets['web']!.shipped.filter((tag) => !sets['app']!.shipped.includes(tag));
    expect(webOnly.length).toBeGreaterThan(0);
    expect(read(root, 'website/src/i18n/messages.d.ts')).toContain(`'language.${webOnly[0]}'`);
    expect(read(root, 'mobile/app/src/utils/i18n/messages.d.ts')).not.toContain(`'language.${webOnly[0]}'`);
  }, COLD_SYNC_TIMEOUT_MS);

  it.each([['web'], ['app']])('a sync scoped to %s writes what a whole sync wrote, and check stays clean', (name) => {
    const root = narrowed();
    expect(runCheck(root)).toEqual([]);
    expect(scopedSync(root, [name])).toEqual([]);
    expect(runCheck(root)).toEqual([]);
    expect(runSync(root).written).toEqual([]);
  });
});

describe('picker outputs: the match table', () => {
  it("writes the website's table module from its production set, committed", () => {
    const root = translatedFixture('picker');
    expect(read(root, 'website/src/i18n/picker-table.ts')).toBe(pickerTableModule(PRODUCTION));
    expect(pickerTableModule(PRODUCTION)).toBe(
      `// Generated by gco-i18n sync from .gco.spec.json and i18n/en.json. Do not edit.\nexport const MATCH_TABLE = '${writeMatchTable(PRODUCTION)}';\n`,
    );
    expect(Object.keys(readLock(path.join(root, 'i18n/translate.lock')).files)).toContain('website/src/i18n/picker-table.ts');
    expect(listFiles(root, 'mobile/app').filter((f) => f.includes('picker-table'))).toEqual([]);
  });

  it('check fails on a stale table, as a sync before the set changed wrote it', () => {
    const root = translatedFixture('picker');
    expect(runCheck(root)).toEqual([]);
    const file = 'website/src/i18n/picker-table.ts';
    const older = pickerTableModule(['en', 'de']);
    writeFileSync(path.join(root, file), older);
    const lock = readLock(path.join(root, 'i18n/translate.lock'));
    lock.files[file] = textHash(older);
    writeLock(path.join(root, 'i18n/translate.lock'), lock);
    expect(lines(runCheck(root))).toEqual([`${file}: out of date: sync would write it differently. | run gco-i18n sync.`]);
  });
});

describe('picker outputs: the offer files', () => {
  it('writes one per translated, non-pseudo shipped language, the three messages as plain text', () => {
    const root = translatedFixture('picker');
    const offers = listFiles(root, 'website/public/_i18n/offer');
    expect(offers).toEqual(PRODUCTION.map((tag) => `website/public/_i18n/offer/${tag}.json`).sort());
    for (const tag of PRODUCTION) {
      const catalog = readJson<Catalog>(root, `website/public/_i18n/${tag}.json`);
      expect(readJson(root, `website/public/_i18n/offer/${tag}.json`)).toEqual({
        line: catalog['web.offer.line'],
        link: catalog['web.offer.link'],
        close: catalog['web.offer.close'],
      });
      for (const key of OFFER_KEYS) expect(typeof catalog[key]).toBe('string');
    }
    expect(listFiles(root, 'mobile/app').filter((f) => f.includes('offer'))).toEqual([]);
  });

  it('gives a language missing one of the three no file', () => {
    const root = translatedFixture('picker');
    translateWrite(root, 'de', 'web.offer.close', undefined);
    runSync(root);
    expect(listFiles(root, 'website/public/_i18n/offer')).toEqual(['website/public/_i18n/offer/en.json', 'website/public/_i18n/offer/ht.json']);
  });

  it.each([
    ['an argument', 'Also in {name}.'],
    ['a tag', 'Also in <b>English</b>.'],
  ])('refuses an English offer message with %s, naming the key', (_, message) => {
    const root = copyFixture('picker');
    addKeys(root, { 'web.offer.line': message });
    expect(lines(runPreflight(root, 'sync'))).toContain(
      "i18n/en.json web.offer.line: has an argument or a tag; the language offer's strings are plain text, which the picker sets and never formats. | write it as plain text in i18n/en.json.",
    );
  });

  it('builds the files from the compiled catalogs alone', () => {
    const compiled = (tag: string): Record<string, unknown> =>
      tag === 'fr' ? { 'web.offer.line': 'L', 'web.offer.link': 'K' } : { 'web.offer.line': 'L', 'web.offer.link': 'K', 'web.offer.close': 'C' };
    expect(offerFiles('w/public/_i18n/offer', ['en', 'fr', 'en-XA'], compiled as never)).toEqual([
      { file: 'w/public/_i18n/offer/en.json', content: JSON.stringify({ line: 'L', link: 'K', close: 'C' }), kind: 'built' },
    ]);
  });
});

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const require = createRequire(import.meta.url);

/** Type errors of `dir`'s `messages.d.ts` and `use.ts`, with `@galanov-and-co/i18n` resolved to the tool's install. */
function diagnostics(dir: string): string[] {
  const types = require.resolve('@galanov-and-co/i18n').replace(/\.js$/, '.d.ts');
  const program = ts.createProgram([path.join(dir, 'messages.d.ts'), path.join(dir, 'use.ts')], {
    strict: true,
    noEmit: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true,
    paths: { '@galanov-and-co/i18n': [types] },
  });
  return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}
