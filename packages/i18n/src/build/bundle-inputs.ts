/// <reference types="node" />
/**
 * The bundle-input gate (phase-10-gates.md "Design"): what went into a Worker script, read from the bundler's own
 * record of its inputs, and the script's gzip size.
 *
 * - A Worker component: the esbuild metafile `wrangler deploy --dry-run --metafile=<path>` writes.
 * - Astro's server on Cloudflare: wrangler bundles nothing there (`no_bundle`) and writes no metafile, so the inputs
 *   come from {@link bundleInputsPlugin}, which records the module ids of every chunk the `ssr` environment emits.
 *
 * Refused: any input under the product's `i18n/` (the source catalogs, the lock, the brief), a built catalog (a
 * `_i18n` directory), Astro's content data store, and FormatJS locale data, which a Worker reads through `ASSETS`
 * (D13 option B). The build tools `vite` and `rolldown`, which a server module reaches by importing a build-time helper
 * (`minifySync`) at render time: their native bindings do not load in workerd, so every page that reaches them
 * answers 500. And, by the entry the `src/i18n/catalog.ts` that `gco-i18n sync` wrote into the component names:
 * the FormatJS classes where it names `./workers/lean` (no language the Worker ships loads format data in workerd),
 * and `./workers/lean` itself wherever it does not, a missing or unreadable module included (a language may load
 * format data, which that entry refuses at runtime).
 */
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import { I18nError } from '../shared/errors.js';

export type BundleInputReason =
  | 'product-i18n'
  | 'built-catalog'
  | 'content-data-store'
  | 'formatjs-locale-data'
  | 'formatjs-class'
  | 'lean-entry'
  | 'build-tool';

export interface BundleInputProblem {
  /** The input as the bundler recorded it. */
  readonly input: string;
  readonly reason: BundleInputReason;
}

export const BUNDLE_INPUT_REASONS: Readonly<Record<BundleInputReason, string>> = {
  'product-i18n': "is under the product's i18n/: a Worker reads catalogs through ASSETS, never from its script",
  'built-catalog': 'is a built catalog (_i18n/): a Worker reads it through ASSETS, never from its script',
  'content-data-store': "is Astro's content data store: long-form content ships as assets, never in the script",
  'formatjs-locale-data': 'is FormatJS locale data: a Worker reads it through ASSETS (D13 option B)',
  'formatjs-class':
    'is a FormatJS class, and no language this Worker ships loads format data: import catalogFor from the ' +
    'src/i18n/catalog.ts `gco-i18n sync` writes, never from "@galanov-and-co/i18n/workers"',
  'lean-entry':
    'is the entry without the FormatJS classes, and src/i18n/catalog.ts does not name it here, so a language this ' +
    'Worker ships may load format data, which that entry refuses at runtime: import catalogFor from the ' +
    'src/i18n/catalog.ts `gco-i18n sync` writes, never from "@galanov-and-co/i18n/workers/lean"',
  'build-tool':
    'is a build tool (vite, rolldown): its native binding does not load in workerd, so the page answers 500. Run ' +
    'the helper at build time and import its output, never the tool, from server code',
};

const DATA_STORE = /^astro:data-layer-content(?:$|-chunk:)/;
/** FormatJS's own `locale-data/`, and the files `@galanov-and-co/i18n` carries for languages it dropped (decision 78). */
const FORMATJS_LOCALE_DATA = /\/@formatjs\/[^/]+\/locale-data\/|\/i18n\/vendor\/formatjs-data\//;
/** The format-data modules `gco-i18n sync` writes for a web component's islands (`writeFormatData`). */
const SYNCED_FORMAT_DATA = /\/src\/i18n\/intl\/[^/]+\.js$/;
const VIRTUAL = /^[a-z][\w-]*:(?!\/\/)/i;
/** The build tools' installed packages, by the directory a package manager installs them in. */
const BUILD_TOOL = /\/node_modules\/(?:vite|rolldown|@rolldown\/[^/]+)\//;
/** Where `gco-i18n sync` writes a Worker's and a frontend's `catalogFor`, from the component's directory. */
export const SYNCED_CATALOG_FOR = 'src/i18n/catalog.ts';
/** The entry that module names when no language the component ships loads format data in workerd. */
export const LEAN_WORKERS_ENTRY = '@galanov-and-co/i18n/workers/lean';
/** The entry that module names from the first language that does. */
export const FULL_WORKERS_ENTRY = '@galanov-and-co/i18n/workers';
/** The four classes `./workers` binds (`workers/format-data-for.ts`). */
const FORMATJS_CLASS = /\/@formatjs\/intl-(?:datetimeformat|listformat|numberformat|relativetimeformat)\//;
/** The built file of `./workers/lean`, from this package's directory, and as an installed package holds it. */
const LEAN_ENTRY_FILE = 'dist/workers/lean.js';
const INSTALLED_LEAN_ENTRY = '/@galanov-and-co/i18n/dist/workers/lean.js';
const PACKAGE_NAME = '@galanov-and-co/i18n';

function real(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    return file;
  }
}

/** Why `input` may not be in a Worker script, or `undefined` when it may. */
export function classifyBundleInput(input: string, productRoot: string, baseDir: string): BundleInputReason | undefined {
  const id = input.replace(/^\0/, '').replace(/\?.*$/, '');
  if (DATA_STORE.test(id)) return 'content-data-store';
  if (VIRTUAL.test(id) && !path.isAbsolute(id)) return undefined;
  const file = real(path.resolve(baseDir, id)).split(path.sep).join('/');
  const fromRoot = path.posix.relative(real(productRoot).split(path.sep).join('/'), file);
  if (fromRoot === 'i18n' || fromRoot.startsWith('i18n/')) return 'product-i18n';
  if (file.split('/').includes('_i18n')) return 'built-catalog';
  if (FORMATJS_LOCALE_DATA.test(file) || SYNCED_FORMAT_DATA.test(file)) return 'formatjs-locale-data';
  if (BUILD_TOOL.test(file)) return 'build-tool';
  return undefined;
}

/**
 * Which `./workers` entry the module `gco-i18n sync` wrote into this component names; `undefined` where there is no
 * such module, it cannot be read, or it names neither.
 */
export function syncedCatalogForEntry(baseDir: string): 'lean' | 'full' | undefined {
  let text: string;
  try {
    text = readFileSync(path.join(baseDir, SYNCED_CATALOG_FOR), 'utf8');
  } catch {
    return undefined;
  }
  const named = /from\s*(['"])([^'"]+)\1/.exec(text)?.[2];
  return named === LEAN_WORKERS_ENTRY ? 'lean' : named === FULL_WORKERS_ENTRY ? 'full' : undefined;
}

/**
 * Whether `input` is the built `./workers/lean`. By its installed path, which needs no file: a gate run away from the
 * install (another directory, another job) reads an input that resolves to nothing under `baseDir`. Or by the name
 * in the `package.json` it sits under: a linked package (a `link:` dependency, a workspace), whose real path the
 * bundler records outside `node_modules`.
 */
function isLeanEntry(input: string, baseDir: string): boolean {
  const id = input.replace(/^\0/, '').replace(/\?.*$/, '');
  if (VIRTUAL.test(id) && !path.isAbsolute(id)) return false;
  const file = real(path.resolve(baseDir, id)).split(path.sep).join('/');
  if (file.endsWith(INSTALLED_LEAN_ENTRY)) return true;
  if (!file.endsWith(`/${LEAN_ENTRY_FILE}`)) return false;
  try {
    const manifest = JSON.parse(readFileSync(`${file.slice(0, -LEAN_ENTRY_FILE.length)}package.json`, 'utf8')) as { name?: unknown };
    return manifest.name === PACKAGE_NAME;
  } catch {
    return false;
  }
}

export interface BundleInputsOptions {
  /** The product root (where `.gco.spec.json` is). */
  readonly productRoot: string;
  /** What relative inputs are relative to: the directory the bundler ran in. */
  readonly baseDir: string;
}

/** Every refused input, in the order the bundler recorded them. */
export function bundleInputProblems(inputs: readonly string[], options: BundleInputsOptions): BundleInputProblem[] {
  const problems: BundleInputProblem[] = [];
  const lean = syncedCatalogForEntry(options.baseDir) === 'lean';
  /** The one rule of the entry the module names, both ways: the classes where it is the lean one, the lean one elsewhere. */
  const byEntry = (input: string): BundleInputReason | undefined => {
    if (lean) return FORMATJS_CLASS.test(input.split(path.sep).join('/')) ? 'formatjs-class' : undefined;
    return isLeanEntry(input, options.baseDir) ? 'lean-entry' : undefined;
  };
  for (const input of inputs) {
    const reason = classifyBundleInput(input, options.productRoot, options.baseDir) ?? byEntry(input);
    if (reason !== undefined) problems.push({ input, reason });
  }
  return problems;
}

/** Throws, naming every refused input; returns the number of inputs read. */
export function assertBundleInputs(inputs: readonly string[], options: BundleInputsOptions): number {
  if (inputs.length === 0) throw new I18nError('bundle inputs: the record lists no input, so nothing was checked.');
  const problems = bundleInputProblems(inputs, options);
  if (problems.length > 0) {
    throw new I18nError(
      `bundle inputs: ${problems.length} refused:\n${problems.map((p) => `  ${p.input} ${BUNDLE_INPUT_REASONS[p.reason]}`).join('\n')}`,
    );
  }
  return inputs.length;
}

function readJson(file: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new I18nError(`bundle inputs: cannot read the ${what} ${file}: ${(error as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new I18nError(`bundle inputs: the ${what} ${file} is not JSON: ${(error as Error).message}`);
  }
}

function nonEmpty(inputs: unknown, file: string, what: string): string[] {
  if (!Array.isArray(inputs) || inputs.length === 0 || !inputs.every((i) => typeof i === 'string')) {
    throw new I18nError(`bundle inputs: the ${what} ${file} lists no inputs, so nothing can be checked.`);
  }
  return inputs;
}

/** The inputs of an esbuild metafile (`wrangler deploy --dry-run --metafile=<path>`), as esbuild recorded them. */
export function inputsFromMetafile(file: string): string[] {
  const meta = readJson(file, 'metafile') as { inputs?: unknown };
  const inputs = meta !== null && typeof meta === 'object' && meta.inputs !== null && typeof meta.inputs === 'object' ? Object.keys(meta.inputs) : [];
  return nonEmpty(inputs, file, 'metafile');
}

/** The record {@link bundleInputsPlugin} writes. */
export interface BundleInputsRecord {
  readonly environment: string;
  readonly inputs: readonly string[];
}

/** The inputs {@link bundleInputsPlugin} recorded. */
export function inputsFromRecord(file: string): string[] {
  const record = readJson(file, 'bundle-inputs record') as Partial<BundleInputsRecord> | null;
  return nonEmpty(record?.inputs, file, 'bundle-inputs record');
}

export interface BundleInputsPluginOptions {
  /** Where to write the record. Removed when the environment's build starts, so a failed build leaves none. */
  readonly outFile: string;
  /** The Vite environment whose output is the Worker script; Astro's server build is `ssr`. */
  readonly environment?: string;
}

interface PluginContext {
  readonly environment?: { readonly name: string };
}
type OutputBundle = Readonly<Record<string, { readonly type: string; readonly modules?: Readonly<Record<string, unknown>> }>>;

/**
 * A Vite plugin recording every module id in the chunks one environment emits: the server-input source for Astro on
 * Cloudflare, measured in phase 10 step 1 (a superset of the server sourcemaps' sources, without emitting maps).
 */
export function bundleInputsPlugin(options: BundleInputsPluginOptions): {
  name: string;
  buildStart(this: PluginContext): void;
  generateBundle(this: PluginContext, outputOptions: unknown, bundle: OutputBundle): void;
} {
  const environment = options.environment ?? 'ssr';
  return {
    name: 'gco-i18n-bundle-inputs',
    buildStart() {
      if (this.environment?.name === environment) rmSync(options.outFile, { force: true });
    },
    generateBundle(_outputOptions, bundle) {
      if (this.environment?.name !== environment) return;
      const inputs = new Set<string>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === 'chunk') for (const id of Object.keys(chunk.modules ?? {})) inputs.add(id);
      }
      const record: BundleInputsRecord = { environment, inputs: [...inputs].sort() };
      mkdirSync(path.dirname(options.outFile), { recursive: true });
      writeFileSync(options.outFile, `${JSON.stringify(record, null, 2)}\n`);
    },
  };
}

/**
 * The default gzip budgets of a Worker script, by how its inputs were recorded: the E2E scaffold's figure plus 20%
 * (phase 10, results.md). `worker` is a bundled Worker (esbuild metafile: 142,724 bytes measured); `astro` is an
 * Astro server build (bundleInputsPlugin record: 1,029,139 bytes measured).
 */
export const SCRIPT_GZIP_BUDGETS: Readonly<{ worker: number; astro: number }> = Object.freeze({
  worker: 171_269,
  astro: 1_234_967,
});

export interface ScriptSize {
  readonly files: number;
  readonly bytes: number;
  /** The sum of each file's gzip size, as wrangler's "Total Upload … gzip" adds them. */
  readonly gzipBytes: number;
}

/**
 * The size of a Worker script in a `wrangler deploy --dry-run --outdir <dir>` output: every file but source maps and
 * the `README.md` wrangler writes at the top.
 */
export function scriptSize(outDir: string): ScriptSize {
  let files = 0;
  let bytes = 0;
  let gzipBytes = 0;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (!entry.name.endsWith('.map') && !(dir === outDir && entry.name === 'README.md')) {
        const content = readFileSync(file);
        files += 1;
        bytes += content.length;
        gzipBytes += gzipSync(content).length;
      }
    }
  };
  try {
    walk(outDir);
  } catch (error) {
    throw new I18nError(`bundle size: cannot read ${outDir}: ${(error as Error).message}`);
  }
  if (files === 0) throw new I18nError(`bundle size: ${outDir} holds no script file, so nothing was measured.`);
  return { files, bytes, gzipBytes };
}
