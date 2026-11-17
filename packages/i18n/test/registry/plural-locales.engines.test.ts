/**
 * decisions.md PD-140's proof, per browser and per language the browser does not claim for `Intl.PluralRules`: under
 * a Russian, a French and a Japanese browser default locale, the package selects the category Node's ICU, which
 * claims the language, selects for the language itself, for cardinal counts, a count with a fraction digit, ordinal
 * counts and a rendered plural message. The three defaults select 21 as `one`, 0 as `one` and 1 as `other`, where a
 * one/other language selects `other`, `other` and `one`. Setup as `test/registry/registry.engines.test.ts` describes.
 *
 * The committed record says which languages a browser does not claim, and WebKit's record is macOS's (decisions.md
 * PD-70): Playwright's Linux WebKit, which CI runs, claims none of the languages `PLURAL_LOCALES` names. So every one
 * of those is also held to Node's selection in the build at hand, whatever that build claims.
 */
import { build } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { compileSource, compileTranslation } from '../../src/build/compile.js';
import { PLURAL_LOCALES } from '../../src/registry/format.generated.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import type { CompiledCatalog } from '../../src/shared/t.js';
import { PLURAL_EXCEPTIONS } from './plural-exceptions.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINES_DIR = path.join(packageRoot, 'probe-engines', 'node_modules');
const ENGINE_TIMEOUT_MS = 180_000;
const CARDINAL = [0, 1, 2, 5, 21] as const;
const ORDINAL = [1, 2, 3, 4, 11, 21] as const;
const DEFAULTS = ['ru-RU', 'fr-FR', 'ja-JP'] as const;

interface Selected {
  /** Whether the engine claims the language for `Intl.PluralRules` by lookup. */
  claims: boolean;
  cardinal: string[];
  /** 1 with one fraction digit (`1.0`), then 1.5. */
  decimal: string[];
  ordinal: string[];
  /** The plural message rendered for each cardinal count. */
  rendered: string[];
}

/** A message with exactly `categories`, each form naming its category. */
const messageWith = (categories: readonly string[]): string => `{n, plural, ${categories.map((c) => `${c} {${c}}`).join(' ')}}`;

function catalogFor(code: string): CompiledCatalog {
  const source = compileSource({ count: { message: '{n, plural, other {#}}', context: 'a count' } });
  const categories = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
  const { catalog, problems } = compileTranslation({ count: messageWith(categories) }, { locale: code, source });
  expect(problems).toEqual([]);
  return catalog;
}

/** What Node's ICU selects for the language itself: the reference. */
function reference(code: string): Selected {
  const cardinal = new Intl.PluralRules(code);
  return {
    claims: Intl.PluralRules.supportedLocalesOf([code], { localeMatcher: 'lookup' }).length > 0,
    cardinal: CARDINAL.map((n) => cardinal.select(n)),
    decimal: [new Intl.PluralRules(code, { minimumFractionDigits: 1 }).select(1), cardinal.select(1.5)],
    ordinal: ORDINAL.map((n) => new Intl.PluralRules(code, { type: 'ordinal' }).select(n)),
    rendered: CARDINAL.map((n) => cardinal.select(n)),
  };
}

/** The codes of `engine`'s committed probe that it does not claim for plural, of the `plurals: cldr` languages. */
function unclaimed(engine: string): string[] {
  const probe = JSON.parse(readFileSync(path.join(packageRoot, 'registry', 'probe', `${engine}.json`), 'utf8')) as {
    sets: string[];
    claimed: Record<string, boolean[]>;
  };
  const plural = probe.sets.indexOf('plural');
  const pinned = new Set(PLURAL_EXCEPTIONS.filter((e) => e.engine === engine).map((e) => e.code));
  return LANGUAGES.filter((l) => l.plurals === 'cldr' && probe.claimed[l.code]?.[plural] !== true && !pinned.has(l.code)).map((l) => l.code);
}

/** Per default locale, the engine's resolved default and what the package selects there for each code. */
async function selectIn(target: 'webkit' | 'firefox', codes: readonly string[]): Promise<Record<string, { default: string; selected: Record<string, Selected> }>> {
  if (!existsSync(path.join(ENGINES_DIR, 'playwright'))) throw new Error(`the engines are not installed in ${ENGINES_DIR}`);
  const catalogs = Object.fromEntries(codes.map((code) => [code, catalogFor(code)]));
  const script = await build({
    stdin: {
      contents: `import { createT, formattersFor, selectPlural, stripIsolates, toLocaleTag } from './src/shared/index.ts';
const catalogs = ${JSON.stringify(catalogs)};
const selected = {};
for (const code of ${JSON.stringify(codes)}) {
  const locale = toLocaleTag(code);
  const t = createT(catalogs[code], { locale, formatters: formattersFor(locale), timeZone: 'UTC' });
  selected[code] = {
    claims: Intl.PluralRules.supportedLocalesOf([code], { localeMatcher: 'lookup' }).length > 0,
    cardinal: ${JSON.stringify(CARDINAL)}.map((n) => selectPlural(n, locale)),
    decimal: [selectPlural(1, locale, { minimumFractionDigits: 1 }), selectPlural(1.5, locale)],
    ordinal: ${JSON.stringify(ORDINAL)}.map((n) => selectPlural(n, locale, { type: 'ordinal' })),
    rendered: ${JSON.stringify(CARDINAL)}.map((n) => { try { return stripIsolates(t('count', { n })); } catch (e) { return 'threw: ' + String(e); } }),
  };
}
globalThis.out = { default: new Intl.PluralRules().resolvedOptions().locale, selected };`,
      resolveDir: packageRoot,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  });
  interface Out { default: string; selected: Record<string, Selected> }
  const playwright = (await import(pathToFileURL(path.join(ENGINES_DIR, 'playwright', 'index.mjs')).href)) as Record<
    string,
    { launch(): Promise<{ newPage(options: { locale: string }): Promise<{ addScriptTag(o: { content: string }): Promise<unknown>; evaluate<R>(fn: () => R): Promise<R> }>; close(): Promise<void> }> }
  >;
  const browser = await playwright[target]!.launch();
  try {
    const out: Record<string, Out> = {};
    for (const locale of DEFAULTS) {
      const page = await browser.newPage({ locale });
      await page.addScriptTag({ content: script.outputFiles[0]?.text ?? '' });
      out[locale] = await page.evaluate(() => (globalThis as unknown as { out: Out }).out);
    }
    return out;
  } finally {
    await browser.close().catch(() => undefined);
  }
}

describe.each([
  ['webkit', 'webkit'],
  ['gecko', 'firefox'],
] as const)('the plural rules of the languages %s does not claim', (engine, target) => {
  const codes = unclaimed(engine);

  it('names a plural locale for each, and Node claims each language', () => {
    expect(codes.length).toBeGreaterThan(0);
    expect(codes.filter((code) => PLURAL_LOCALES[code] === undefined)).toEqual([]);
    expect(codes.filter((code) => !reference(code).claims)).toEqual([]);
  });

  it(
    'selects what Node selects for the language itself, under a Russian, a French and a Japanese default locale',
    async () => {
      const out = await selectIn(target, codes);
      for (const locale of DEFAULTS) {
        const { default: resolved, selected } = out[locale]!;
        // The default the engine would select an unclaimed language with is the one under test.
        expect(resolved.split('-')[0], `${engine} default under ${locale}`).toBe(locale.split('-')[0]);
        expect(selected, `${engine} under ${locale}`).toEqual(Object.fromEntries(codes.map((code) => [code, { ...reference(code), claims: false }])));
      }
      console.info(`${engine}: ${codes.join(' ')} select as in Node under ${DEFAULTS.join(', ')}`);
    },
    ENGINE_TIMEOUT_MS,
  );

  it(
    'selects every language with a plural locale as Node does, whether or not this build claims it',
    async () => {
      const named = Object.keys(PLURAL_LOCALES);
      expect(named.filter((code) => !reference(code).claims)).toEqual([]);
      const out = await selectIn(target, named);
      const selection = (selected: Selected): Omit<Selected, 'claims'> => {
        const copy: Partial<Selected> = { ...selected };
        delete copy.claims;
        return copy as Omit<Selected, 'claims'>;
      };
      for (const locale of DEFAULTS) {
        const { selected } = out[locale]!;
        expect(Object.fromEntries(named.map((code) => [code, selection(selected[code]!)])), `${engine} under ${locale}`).toEqual(
          Object.fromEntries(named.map((code) => [code, selection(reference(code))])),
        );
      }
      const here = out[DEFAULTS[0]]!.selected;
      console.info(`${engine}: this build does not claim ${named.filter((code) => !here[code]!.claims).join(' ') || 'none'} of ${named.join(' ')}`);
    },
    ENGINE_TIMEOUT_MS,
  );
});
