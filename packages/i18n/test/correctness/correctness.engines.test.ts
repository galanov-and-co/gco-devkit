/**
 * The correctness suite in Chromium, WebKit and Gecko and in the workerd build the registry's workerd column was probed on (both
 * from `probe-engines/`), and an `alt` and an `aria-label` from `t` read back from the DOM by code points in
 * Chromium, WebKit and Gecko: they keep their isolates, as decisions.md PD-47 keeps them in attributes.
 * Setup as `test/registry/registry.engines.test.ts` describes.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

import { fetchFromWorkerd } from '../../scripts/probe/engines.ts';
import { PROBE_DIR } from '../../scripts/registry-probe.ts';
import { PLURAL_EXCEPTIONS } from '../registry/plural-exceptions.ts';
import { correctnessPlan } from './plan.ts';
import { describeLoaded, describeSkipped, tier1Misses } from './report.ts';
import type { CaseResult, CorrectnessPlan } from './suite.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINES_DIR = path.join(packageRoot, 'probe-engines', 'node_modules');
const WORKERD = path.join(ENGINES_DIR, '.bin', 'workerd');
const ENGINE_TIMEOUT_MS = 180_000;

function requireEngines(): void {
  if (!existsSync(path.join(ENGINES_DIR, 'playwright')) || !existsSync(WORKERD)) {
    throw new Error(`the engines are not installed in ${ENGINES_DIR}: see test/registry/registry.engines.test.ts`);
  }
}

/** `code` bundled from the package's sources into one script for an engine, with no import left. */
async function bundle(contents: string, format: 'esm' | 'iife'): Promise<string> {
  const out = await build({
    stdin: { contents, resolveDir: packageRoot, loader: 'ts' },
    bundle: true,
    format,
    platform: 'neutral',
    write: false,
    logLevel: 'silent',
  });
  return out.outputFiles[0]?.text ?? '';
}

const SUITE = "import { runCorrectness } from './test/correctness/suite.ts';\n";

interface Page {
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
  addScriptTag(options: { content: string }): Promise<unknown>;
}
interface Browser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
  version(): string;
}
type Target = 'chromium' | 'webkit' | 'firefox';

async function withPage<R>(target: Target, run: (page: Page, version: string) => Promise<R>): Promise<R> {
  requireEngines();
  const playwright = (await import(pathToFileURL(path.join(ENGINES_DIR, 'playwright', 'index.mjs')).href)) as Record<
    Target,
    { launch(): Promise<Browser> }
  >;
  const browser = await playwright[target].launch();
  try {
    return await run(await browser.newPage(), browser.version());
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/**
 * Plural sets nothing resolves: the pinned plural exceptions (`plural-exceptions.ts`; decisions.md PD-140), which
 * the registry test refuses too.
 */
const unresolvedPlurals = (engine: 'chromium' | 'webkit' | 'gecko'): string[] =>
  PLURAL_EXCEPTIONS.filter((exception) => exception.engine === engine).map((exception) => `${exception.code}.plural`);

/**
 * The languages a build of `engine` does not claim for `Intl.PluralRules` though its committed record does and the
 * registry names no plural locale for them: each fails its `plural claim` case. WebKit's record is macOS's
 * (decisions.md PD-70), and Playwright's Linux WebKit 26.6, which CI runs, does not claim these three: it selects
 * their plurals with its default locale, and no check here says what it prints for them. Held both ways, so a port
 * that claims one of them, or stops claiming another language, fails. None on macOS, and none for an engine whose
 * record `registry.engines.test.ts` re-probes on the build at hand.
 */
const portUnclaimed = (engine: 'chromium' | 'webkit' | 'gecko'): readonly string[] =>
  engine === 'webkit' && process.platform !== 'darwin' ? ['nso', 'st', 'tn'] : [];

describe.each([
  ['chromium', 'chromium'],
  ['webkit', 'webkit'],
  ['gecko', 'firefox'],
] as const)('the correctness suite in %s', (engine, target) => {
  it(
    'formats every case as the registry resolves it, loading the page’s allowlist misses through FormatJS',
    async () => {
      const { plan, skipped } = correctnessPlan(engine);
      const script = await bundle(`${SUITE}globalThis.runCorrectness = runCorrectness;\n`, 'iife');
      const results = await withPage(target, async (page) => {
        await page.addScriptTag({ content: script });
        // The plan carries each loaded language's data (23 MB for Gecko): as a script it reaches Gecko in about a
        // second, where Playwright's argument serialisation took minutes.
        await page.addScriptTag({ content: `globalThis.correctnessPlan = ${JSON.stringify(plan)};` });
        type Realm = { correctnessPlan: CorrectnessPlan; runCorrectness(p: CorrectnessPlan): CaseResult[] };
        return page.evaluate(() => (globalThis as unknown as Realm).runCorrectness((globalThis as unknown as Realm).correctnessPlan), undefined);
      });
      console.info(`${engine}: ${results.length} cases over ${plan.languages.length} languages; skipped:\n${describeSkipped(skipped)}\n${describeLoaded(plan)}`);
      expect(results.filter((r) => r.actual !== r.expected).sort((a, b) => a.name.localeCompare(b.name))).toEqual(
        portUnclaimed(engine).map((code) => ({ name: `${code} plural claim (${code})`, actual: 'not claimed', expected: 'claimed' })),
      );
      expect(plan.languages.filter((l) => l.number !== undefined).length).toBeGreaterThan(100);
      expect(tier1Misses(results)).toEqual([]);
      expect(skipped.map((s) => `${s.code}.${s.set}`).sort()).toEqual(unresolvedPlurals(engine).sort());
      // (iii): an off-allowlist he page lists on the FormatJS path, with its raw pattern.
      expect(results.find((r) => r.name.startsWith('he list'))).toEqual({ name: 'he list (he, FormatJS)', actual: 'A וB', expected: 'A וB' });
    },
    ENGINE_TIMEOUT_MS,
  );
});

describe('the correctness suite in workerd, on the probed build', () => {
  it(
    'formats every case as the registry resolves it',
    async () => {
      requireEngines();
      const probed = JSON.parse(readFileSync(path.join(PROBE_DIR, 'workerd.json'), 'utf8')) as { build: string };
      const date = /\(compatibility date (\d{4}-\d{2}-\d{2})\)$/.exec(probed.build)?.[1];
      if (date === undefined) throw new Error(`registry/probe/workerd.json names no compatibility date: ${probed.build}`);
      const { plan } = correctnessPlan('workerd');
      const worker = await bundle(
        `${SUITE}const plan = ${JSON.stringify(plan)};\n` +
          'export default { async fetch() { return new Response(JSON.stringify(runCorrectness(plan))); } };\n',
        'esm',
      );
      const results = JSON.parse(await fetchFromWorkerd(WORKERD, date, worker)) as CaseResult[];
      expect(results.filter((r) => r.actual !== r.expected)).toEqual([]);
      expect(results.length).toBeGreaterThan(1000);
      expect(tier1Misses(results)).toEqual([]);
    },
    ENGINE_TIMEOUT_MS,
  );
});

/** The page script: `t` output put in an `alt` and an `aria-label`, by markup and by `setAttribute`, read back. */
const ATTRIBUTES = `
import { compileSource } from './src/build/compile.ts';
import { createT } from './src/shared/t.ts';
import { formattersFor } from './src/shared/formatters.ts';
import { toLocaleTag } from './src/shared/locale.ts';
import { escapeHtml } from './src/shared/markup.ts';
const { catalog } = compileSource({ alt: { message: 'Cover of {title}', context: '' }, label: { message: 'Open {title}', context: '' } });
const locale = toLocaleTag('ar');
const t = createT(catalog, { locale, formatters: formattersFor(locale) });
const title = 'Moon (2nd ed.)';
const cps = (s) => [...(s ?? '')].map((c) => c.codePointAt(0).toString(16));
const host = document.createElement('div');
host.innerHTML = '<img alt="' + escapeHtml(t('alt', { title })) + '"><button aria-label="' + escapeHtml(t('label', { title })) + '"></button>';
const img = document.createElement('img');
img.setAttribute('alt', t('alt', { title }));
const button = document.createElement('button');
button.setAttribute('aria-label', t('label', { title }));
document.body.append(host, img, button);
globalThis.readBack = {
  markupAlt: cps(host.querySelector('img').getAttribute('alt')),
  markupLabel: cps(host.querySelector('button').getAttribute('aria-label')),
  setAlt: cps(img.getAttribute('alt')),
  setLabel: cps(button.getAttribute('aria-label')),
  expectedAlt: cps('Cover of \\u2068' + title + '\\u2069'),
  expectedLabel: cps('Open \\u2068' + title + '\\u2069'),
};
`;

describe.each(['chromium', 'webkit', 'firefox'] as const)('an alt and an aria-label from t in %s', (target) => {
  it(
    'keep their isolates, read back from the DOM by code points',
    async () => {
      const script = await bundle(ATTRIBUTES, 'iife');
      type ReadBack = Record<'markupAlt' | 'markupLabel' | 'setAlt' | 'setLabel' | 'expectedAlt' | 'expectedLabel', string[]>;
      const read = await withPage(target, async (page) => {
        await page.addScriptTag({ content: script });
        return page.evaluate(() => (globalThis as unknown as { readBack: ReadBack }).readBack, undefined);
      });
      expect(read.expectedAlt).toContain('2068');
      expect(read.expectedAlt).toContain('2069');
      expect([read.markupAlt, read.setAlt]).toEqual([read.expectedAlt, read.expectedAlt]);
      expect([read.markupLabel, read.setLabel]).toEqual([read.expectedLabel, read.expectedLabel]);
    },
    ENGINE_TIMEOUT_MS,
  );
});
