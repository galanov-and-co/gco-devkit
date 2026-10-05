/**
 * decisions.md PD-87's proof, per exception in `plural-exceptions.ts` (PD-139's nine included): the category the engine selects for 0, 1, 2
 * and 3, and a plural message carrying exactly the language's CLDR categories, rendered by `createT` in the engine and
 * compared with the CLDR render in Node. Setup as `test/registry/registry.engines.test.ts` describes.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

import { compileSource, compileTranslation } from '../../src/build/compile.js';
import { formattersFor } from '../../src/shared/formatters.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { createT, stripIsolates } from '../../src/shared/t.js';
import type { CompiledCatalog } from '../../src/shared/t.js';
import { PLURAL_EXCEPTIONS } from './plural-exceptions.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINES_DIR = path.join(packageRoot, 'probe-engines', 'node_modules');
const ENGINE_TIMEOUT_MS = 180_000;
const COUNTS = [0, 1, 2, 3] as const;

/** A message with exactly `categories`, each form naming its category. */
const messageWith = (categories: readonly string[]): string => `{n, plural, ${categories.map((c) => `${c} {${c}:#}`).join(' ')}}`;

function catalogFor(code: string, categories: readonly string[]): CompiledCatalog {
  const source = compileSource({ count: { message: '{n, plural, other {#}}', context: 'a count' } });
  const { catalog, problems } = compileTranslation({ count: messageWith(categories) }, { locale: code, source });
  expect(problems).toEqual([]);
  return catalog;
}

/** The message rendered by `createT` in this process for each count. */
function renderHere(code: string, catalog: CompiledCatalog): string[] {
  const locale = toLocaleTag(code);
  const t = createT(catalog, { locale, formatters: formattersFor(locale), timeZone: 'UTC' }) as unknown as (key: string, params: object) => string;
  return COUNTS.map((n) => t('count', { n }));
}

interface Rendered {
  selects: string[];
  rendered: string[];
}

/** The same, and the package's plural category for each count, in a `target` page whose locale is `pageLocale`. */
async function renderIn(target: 'webkit' | 'firefox', code: string, catalog: CompiledCatalog, pageLocale: string): Promise<Rendered> {
  if (!existsSync(path.join(ENGINES_DIR, 'playwright'))) throw new Error(`the engines are not installed in ${ENGINES_DIR}`);
  const script = await build({
    stdin: {
      contents: `import { createT, formattersFor, selectPlural, toLocaleTag } from './src/shared/index.ts';
const locale = toLocaleTag(${JSON.stringify(code)});
const t = createT(${JSON.stringify(catalog)}, { locale, formatters: formattersFor(locale), timeZone: 'UTC' });
const out = { selects: [], rendered: [] };
for (const n of ${JSON.stringify(COUNTS)}) {
  out.selects.push(selectPlural(n, locale));
  try { out.rendered.push(t('count', { n })); } catch (e) { out.rendered.push('threw: ' + String(e)); }
}
globalThis.out = out;`,
      resolveDir: packageRoot,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  });
  const playwright = (await import(pathToFileURL(path.join(ENGINES_DIR, 'playwright', 'index.mjs')).href)) as Record<
    string,
    { launch(): Promise<{ newPage(options: { locale: string }): Promise<{ addScriptTag(o: { content: string }): Promise<unknown>; evaluate<R>(fn: () => R): Promise<R> }>; close(): Promise<void> }> }
  >;
  const browser = await playwright[target]!.launch();
  try {
    const page = await browser.newPage({ locale: pageLocale });
    await page.addScriptTag({ content: script.outputFiles[0]?.text ?? '' });
    return await page.evaluate(() => (globalThis as unknown as { out: Rendered }).out);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

describe.each(PLURAL_EXCEPTIONS)('$ruling: $code’s plurals in $engine', (exception) => {
  const { code, cldr, engineSelects, differsFromCldrAt, target } = exception;

  it('has CLDR’s categories in Node, the reference render', () => {
    expect(new Intl.PluralRules(code).resolvedOptions().pluralCategories).toEqual(cldr);
  });

  it(
    'selects the pinned categories, and renders every count, differing from CLDR only where pinned',
    async () => {
      const catalog = catalogFor(code, cldr);
      const expected = renderHere(code, catalog);
      const engine = await renderIn(target, code, catalog, 'en-US');
      console.info(`${exception.engine} ${code}: selects ${JSON.stringify(engine.selects)}, renders ${JSON.stringify(engine.rendered)}; CLDR (Node) ${JSON.stringify(expected)}`);
      expect(engine.selects).toEqual(engineSelects);
      // Never a missing string: each count renders the form of the category the engine picked, or `other`.
      expect(engine.rendered.map(stripIsolates)).toEqual(
        COUNTS.map((n, i) => `${cldr.includes(engineSelects[i]!) ? engineSelects[i] : 'other'}:${n}`),
      );
      expect(COUNTS.filter((_, i) => engine.rendered[i] !== expected[i])).toEqual(differsFromCldrAt);
    },
    ENGINE_TIMEOUT_MS,
  );

  it(
    'selects by the page’s locale, not the language: other for every count in a ja-JP page',
    async () => {
      const engine = await renderIn(target, code, catalogFor(code, cldr), 'ja-JP');
      expect(engine.selects).toEqual(COUNTS.map(() => 'other'));
    },
    ENGINE_TIMEOUT_MS,
  );
});
