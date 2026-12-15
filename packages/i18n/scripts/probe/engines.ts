/**
 * Running `probeIntl` inside each engine.
 *
 * Playwright and workerd are not dependencies of this package: `probe-engines/`
 * pins them in its own workspace, and its node_modules is passed in by path
 * (README "Re-probing the engines"). Node, the FormatJS realm and the fakes
 * need nothing beyond this package's devDependencies.
 *
 * Ported from the Phase 3 S4 probe (`spike/probe/probe-intl.mjs` at cdb54211).
 */

import type * as Esbuild from 'esbuild';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createContext, runInContext } from 'node:vm';

import type { ProbeInput, RawProbe } from './probe-intl.ts';
import { probeIntl } from './probe-intl.ts';

export interface EngineRun {
  /** The engine build, as the engine reports it. */
  readonly build: string;
  readonly raw: RawProbe;
}

type Inputs = Readonly<Record<string, ProbeInput>>;

/** The source text the harness sends into an engine. */
function probeSource(): string {
  return probeIntl.toString();
}

export function runNode(codes: readonly string[], inputs: Inputs): EngineRun {
  return {
    build: `node ${process.version} (ICU ${process.versions['icu']}, CLDR ${process.versions['cldr']})`,
    raw: probeIntl(codes, inputs),
  };
}

/**
 * The second default locale every engine that can be started under one is probed under (decisions.md PD-141):
 * Arabic as written in Egypt, whose script and digits are not English's, so output borrowed from the default shows.
 * `lcAll` is the `LC_ALL` Node and workerd read at startup, `locale` a browser context's.
 */
export const SECOND_DEFAULT = { lcAll: 'ar_EG.UTF-8', locale: 'ar-EG' } as const;

/** This Node as a fresh process under `lcAll`: ICU reads the default locale once, at startup. */
export function runNodeUnder(lcAll: string, codes: readonly string[], inputs: Inputs): EngineRun {
  const out = execFileSync(process.execPath, [fileURLToPath(new URL('./node-child.ts', import.meta.url))], {
    env: { ...process.env, LC_ALL: lcAll, LANG: lcAll },
    input: JSON.stringify({ codes, inputs }),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return JSON.parse(out) as EngineRun;
}

/**
 * A fake Intl that claims every language and formats either in English (`english`) or with CLDR root's data
 * (`root`: "2026 M01 15", `+3 d`, `A, B`, `other` only, root collation). The output check must judge neither
 * usable wherever CLDR has the language's own data: the probe's negative control.
 */
export function runFake(kind: 'english' | 'root', codes: readonly string[], inputs: Inputs): EngineRun {
  const claimAll = <T extends object>(F: T): T =>
    Object.assign(F, { supportedLocalesOf: (l: string | string[]) => ([] as string[]).concat(l) });
  let fake: Record<string, unknown>;
  if (kind === 'english') {
    fake = {};
    for (const k of ['PluralRules', 'NumberFormat', 'DateTimeFormat', 'RelativeTimeFormat', 'ListFormat', 'Collator'] as const) {
      const Real = Intl[k] as unknown as new (locale: string, options?: unknown) => unknown;
      fake[k] = claimAll(function (_locale: string, options?: unknown) {
        return new Real('en', options);
      });
    }
  } else {
    fake = {
      PluralRules: claimAll(function () {
        return { select: () => 'other', resolvedOptions: () => ({ pluralCategories: ['other'] }) };
      }),
      NumberFormat: claimAll(function (_l: string, o?: Intl.NumberFormatOptions) {
        return new Intl.NumberFormat('en', o);
      }),
      DateTimeFormat: claimAll(function () {
        return { format: () => '2026 M01 15', resolvedOptions: () => ({ locale: 'und' }) };
      }),
      RelativeTimeFormat: claimAll(function () {
        return { format: (n: number) => `+${n} d` };
      }),
      ListFormat: claimAll(function () {
        return { format: (a: string[]) => a.join(', ') };
      }),
      Collator: claimAll(function () {
        return new Intl.Collator('en');
      }),
    };
  }
  const context = createContext({ Intl: fake, codes, inputs });
  return { build: `fake-${kind} (node ${process.version})`, raw: runInContext(`(${probeSource()})(codes, inputs)`, context) as RawProbe };
}

/** The FormatJS data packages, per set; collation stays native (FormatJS has no Collator). */
const FORMATJS_PACKAGES = [
  'intl-pluralrules',
  'intl-numberformat',
  'intl-datetimeformat',
  'intl-relativetimeformat',
  'intl-listformat',
] as const;

/** Every FormatJS package a runtime is polyfilled with, by its full name. */
const POLYFILLS = ['intl-getcanonicallocales', 'intl-locale', ...FORMATJS_PACKAGES].map((name) => `@formatjs/${name}`);

/** The release of each polyfill installed in `dir`, a node_modules holding @formatjs/*. */
export const formatjsVersions = (dir: string): Record<string, string> =>
  Object.fromEntries(
    POLYFILLS.map((name) => {
      const { version } = JSON.parse(readFileSync(path.join(dir, name, 'package.json'), 'utf8')) as { version: string };
      return [name, version];
    }),
  );

/** The code, then the code with its last subtag removed: the lookup FormatJS's `supportedLocalesOf` does. */
export function truncationChain(code: string): string[] {
  const parts = code.split('-');
  return parts.map((_, i) => parts.slice(0, parts.length - i).join('-'));
}

/**
 * The FormatJS polyfills (forced over a fresh realm's native Intl) with, per code, every locale-data file on
 * its truncation chain and on its CLDR alias target's (`kmr` loads `ku`, decisions.md PD-54): what a runtime
 * loading the language's own data under option B can resolve it to. `dir` is a node_modules holding
 * @formatjs/* and esbuild.
 */
export async function runFormatjs(
  dir: string,
  codes: readonly string[],
  inputs: Inputs,
  aliasOf: (code: string) => string,
): Promise<EngineRun & { readonly files: Record<string, string[]>; readonly loadErrors: Record<string, string> }> {
  const esbuild = (await import(pathToFileURL(path.join(dir, 'esbuild', 'lib', 'main.js')).href)) as typeof Esbuild;
  const entry =
    POLYFILLS.map((name) => `import "${name}/polyfill-force.js";`).join('\n') +
    '\nimport "@formatjs/intl-datetimeformat/add-golden-tz.js";\n';
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: dir, loader: 'js' },
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    write: false,
    minify: true,
    logLevel: 'silent',
    mainFields: ['module', 'main'],
  });
  const polyfill = built.outputFiles[0]?.text ?? '';
  const loaded: string[] = [];
  const files: Record<string, string[]> = {};
  for (const code of codes) {
    const chain = [...new Set([...truncationChain(code), ...truncationChain(aliasOf(code))])];
    files[code] = [];
    for (const pkg of FORMATJS_PACKAGES) {
      for (const tag of chain) {
        const file = path.join(dir, '@formatjs', pkg, 'locale-data', `${tag}.js`);
        if (!existsSync(file)) continue;
        files[code].push(`${pkg}/${tag}`);
        if (!loaded.includes(file)) loaded.push(file);
      }
    }
  }
  const versions = Object.entries(formatjsVersions(dir))
    .map(([name, version]) => `${name.replace('@formatjs/', '')}@${version}`)
    .join(' ');
  const context = createContext({});
  runInContext(polyfill, context);
  // A locale-data file that fails to register is recorded and skipped: its sets then read not usable.
  const loadErrors: Record<string, string> = {};
  for (const file of loaded) {
    try {
      runInContext(readFileSync(file, 'utf8'), context, { filename: file });
    } catch (error) {
      loadErrors[path.relative(path.join(dir, '@formatjs'), file)] = String(error);
    }
  }
  // A polyfill that throws for a language prints "(threw …)" instead, which no CLDR output equals, so the output
  // check judges that set not usable rather than the whole run failing.
  runInContext(THROW_GUARD, context);
  Object.assign(context, { codes, inputs });
  const raw = runInContext(`(${probeSource()})(codes, inputs)`, context) as RawProbe;
  return { build: `formatjs ${versions} in node ${process.version} (collator native)`, raw, files, loadErrors };
}

const THROW_GUARD = `(function (I) {
  ['PluralRules', 'NumberFormat', 'DateTimeFormat', 'RelativeTimeFormat', 'ListFormat'].forEach(function (name) {
    var Real = I[name];
    function threw(e) { return '(threw ' + (e && e.name) + ': ' + (e && e.message) + ')'; }
    function Guarded(locale, options) {
      var inner, err;
      try { inner = new Real(locale, options); } catch (e) { err = e; }
      this.format = function (a, b) { if (err) return threw(err); try { return inner.format(a, b); } catch (e) { return threw(e); } };
      this.select = function (n) { if (err) return threw(err); try { return inner.select(n); } catch (e) { return threw(e); } };
      this.resolvedOptions = function () { if (err) return { locale: threw(err), pluralCategories: [] }; try { return inner.resolvedOptions(); } catch (e) { return { locale: threw(e), pluralCategories: [] }; } };
    }
    Guarded.supportedLocalesOf = function (l) { return Real.supportedLocalesOf(l); };
    I[name] = Guarded;
  });
})(Intl);`;

/** workerd's `--version` line, e.g. `workerd 2026-09-20`. */
export function workerdVersion(bin: string): string {
  return execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim();
}

/**
 * Serve one ES module in workerd from a binary path, at a compatibility date, and return the body of one
 * GET: the module's default export must answer `fetch`.
 */
export async function fetchFromWorkerd(bin: string, compatibilityDate: string, moduleSource: string, lcAll?: string): Promise<string> {
  const dir = mkdtempSync(path.join(tmpdir(), 'i18n-probe-workerd-'));
  try {
    writeFileSync(path.join(dir, 'worker.js'), moduleSource);
    const port = 20000 + Math.floor(Math.random() * 20000);
    writeFileSync(
      path.join(dir, 'config.capnp'),
      `using Workerd = import "/workerd/workerd.capnp";\nconst config :Workerd.Config = (\n  services = [ (name = "main", worker = .w) ],\n` +
        `  sockets = [ ( name = "http", address = "127.0.0.1:${port}", http = (), service = "main" ) ]\n);\n` +
        `const w :Workerd.Worker = (\n  modules = [ (name = "worker", esModule = embed "worker.js") ],\n  compatibilityDate = "${compatibilityDate}",\n);\n`,
    );
    const env = lcAll === undefined ? process.env : { ...process.env, LC_ALL: lcAll, LANG: lcAll };
    const child = spawn(bin, ['serve', path.join(dir, 'config.capnp')], { stdio: 'ignore', env });
    try {
      for (let i = 0; i < 300; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        try {
          return await (await fetch(`http://127.0.0.1:${port}/`)).text();
        } catch {
          // not listening yet
        }
      }
      throw new Error('workerd did not answer within 30 s');
    } finally {
      child.kill();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/**
 * workerd from a binary path, serving one module that runs the probe, at a compatibility date. `lcAll` sets the
 * `LC_ALL` workerd starts under, which is where its default locale comes from.
 */
export async function runWorkerd(
  bin: string,
  compatibilityDate: string,
  codes: readonly string[],
  inputs: Inputs,
  lcAll?: string,
): Promise<EngineRun> {
  const version = workerdVersion(bin);
  const data = JSON.stringify(inputs).replace(/</g, '\\u003c');
  const body = await fetchFromWorkerd(
    bin,
    compatibilityDate,
    `const probeIntl = ${probeSource()};\nconst codes = ${JSON.stringify(codes)};\nconst inputs = ${data};\n` +
      'export default { async fetch() { return new Response(JSON.stringify(probeIntl(codes, inputs))); } };\n',
    lcAll,
  );
  return { build: `${version} (compatibility date ${compatibilityDate})`, raw: JSON.parse(body) as RawProbe };
}

interface PlaywrightBrowser {
  version(): string;
  newContext(options?: { locale: string }): Promise<{ newPage(): Promise<PlaywrightPage> }>;
  contexts(): { newPage(): Promise<PlaywrightPage> }[];
  close(): Promise<void>;
}
interface PlaywrightPage {
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
  close(): Promise<void>;
}
interface PlaywrightType {
  launch(): Promise<PlaywrightBrowser>;
  connectOverCDP?(endpoint: string): Promise<PlaywrightBrowser>;
  executablePath(): string;
}

/**
 * The build string a Playwright browser is recorded under. WebKit's names Playwright's browser revision too
 * (`webkit 26.6 (playwright webkit v2359)`): Playwright ships new WebKit builds under one version string
 * (1.63.0's v2359 and 1.64.0-alpha's v2367 both report 26.6), and CI holds WebKit to its build alone
 * (decisions.md PD-70), so the version string cannot identify it. The revision is read from the path of the
 * executable Playwright launches (`…/webkit-2359/…`), which is the build that runs, platform overrides included.
 * Chromium and Firefox are re-probed in CI, so a moved build that prints differently fails on its verdicts.
 */
function playwrightBuildOf(target: 'chromium' | 'webkit' | 'firefox', type: PlaywrightType, browser: PlaywrightBrowser): string {
  const version = `${target} ${browser.version()}`;
  if (target !== 'webkit') return version;
  const revision = /[\\/]webkit-(\d+)[\\/]/.exec(type.executablePath())?.[1];
  if (revision === undefined) throw new Error(`no webkit-<revision> directory in ${type.executablePath()}`);
  return `${version} (playwright webkit v${revision})`;
}

/**
 * The build a Playwright browser reports, in the form `runPlaywright` records it (`webkit 26.6 (playwright
 * webkit v2359)`), without probing it. `dir` is a node_modules holding `playwright`.
 */
export async function playwrightBuild(dir: string, target: 'chromium' | 'webkit' | 'firefox'): Promise<string> {
  const playwright = (await import(pathToFileURL(path.join(dir, 'playwright', 'index.mjs')).href)) as Record<string, PlaywrightType>;
  const type = playwright[target];
  if (type === undefined) throw new Error(`playwright has no ${target}`);
  const browser = await type.launch();
  try {
    return playwrightBuildOf(target, type, browser);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/**
 * A Playwright browser (`chromium`, `webkit`, `firefox`: Playwright's newest build of each), or with `cdp` a
 * Chromium reached over the DevTools protocol (Chrome on the Android emulator, through `adb forward`).
 * `dir` is a node_modules holding `playwright`. `locale` is the context's locale, a launched browser's default
 * locale; without it the browser takes the host's.
 */
export async function runPlaywright(
  dir: string,
  target: 'chromium' | 'webkit' | 'firefox' | { cdp: string },
  codes: readonly string[],
  inputs: Inputs,
  locale?: string,
): Promise<EngineRun & { readonly userAgent: string }> {
  const playwright = (await import(pathToFileURL(path.join(dir, 'playwright', 'index.mjs')).href)) as Record<string, PlaywrightType>;
  const cdp = typeof target === 'object';
  const type = playwright[cdp ? 'chromium' : target];
  if (type === undefined) throw new Error(`playwright has no ${cdp ? 'chromium' : target}`);
  const browser = cdp ? await type.connectOverCDP!(target.cdp) : await type.launch();
  try {
    const context = cdp ? browser.contexts()[0] : await browser.newContext(locale === undefined ? undefined : { locale });
    if (context === undefined) throw new Error('the CDP browser has no context');
    const page = await context.newPage();
    const raw = await page.evaluate(
      // eslint-disable-next-line @typescript-eslint/no-implied-eval -- probeIntl reaches the page as source text
      ([src, c, i]) => ((new Function(`return (${src})`) as () => typeof probeIntl)())(c, i),
      [probeSource(), codes, inputs] as const,
    );
    const userAgent = await page.evaluate(() => navigator.userAgent, undefined);
    await page.close();
    const build = cdp ? `chrome (cdp) ${browser.version()}` : playwrightBuildOf(target, type, browser);
    return { build, userAgent, raw };
  } finally {
    await browser.close().catch(() => undefined);
  }
}
