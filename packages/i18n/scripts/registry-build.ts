/**
 * `pnpm -C packages/i18n registry:build` compiles `registry/languages.yaml` into the modules the runtime
 * imports; `registry:check` fails when a committed module differs from what the source generates.
 *
 *   node scripts/registry-build.ts          write the generated modules
 *   node scripts/registry-build.ts --check  exit 1 naming each stale module
 *
 * Two modules, so the formatters in `.` carry only what format resolution reads:
 * - `src/registry/data.generated.ts` for `./registry`: every language, the pseudo-locales, the excluded codes,
 *   the probed builds, the browser allowlist (decisions.md PD-44), and the alias and likely-subtags tables the
 *   matcher reads, limited to the registry's languages;
 * - `src/registry/format.generated.ts` for `.`: the `format_locale` and missing data sets of each language CLDR
 *   lacks a set for, and the languages whose plural rules are `other` only.
 *
 * The alias and likely-subtags tables come from the `cldr-core` devDependency, pinned to the CLDR the probe
 * judged against (`registry/probe/cldr.json`); a mismatch is refused.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readRegistrySource } from './registry/source.ts';
import type { RegistrySource, SourceLanguage } from './registry/source.ts';
import { BROWSER_ENGINES, CAPABILITY_SETS, DATA_SETS, ENGINES } from '../src/registry/sets.ts';
import type { DataSet } from '../src/registry/sets.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REGISTRY_YAML = path.join(packageRoot, 'registry', 'languages.yaml');
export const DATA_MODULE = path.join(packageRoot, 'src', 'registry', 'data.generated.ts');
export const FORMAT_MODULE = path.join(packageRoot, 'src', 'registry', 'format.generated.ts');
const CLDR_SNAPSHOT = path.join(packageRoot, 'registry', 'probe', 'cldr.json');

/** The two `cldr-core` supplemental tables the matcher reads. */
export interface CldrCore {
  readonly version: string;
  /** `likelySubtags.json`: `zh-TW` → `zh-Hant-TW`. */
  readonly likelySubtags: Readonly<Record<string, string>>;
  /** `aliases.json` languageAlias: `iw` → `he`, `sh` → `sr-Latn`. */
  readonly languageAliases: Readonly<Record<string, string>>;
}

export function readCldrCore(): CldrCore {
  const require = createRequire(import.meta.url);
  const version = (require('cldr-core/package.json') as { version: string }).version;
  const likely = require('cldr-core/supplemental/likelySubtags.json') as {
    supplemental: { likelySubtags: Record<string, string> };
  };
  const aliases = require('cldr-core/supplemental/aliases.json') as {
    supplemental: { metadata: { alias: { languageAlias: Record<string, { _replacement: string }> } } };
  };
  const languageAliases = Object.fromEntries(
    Object.entries(aliases.supplemental.metadata.alias.languageAlias).map(([from, { _replacement }]) => [
      from,
      _replacement.replaceAll('_', '-'),
    ]),
  );
  return { version, likelySubtags: likely.supplemental.likelySubtags, languageAliases };
}

const mask = <K extends string>(sets: readonly K[], flags: Readonly<Record<K, boolean>>): number =>
  sets.reduce((bits, set, i) => (flags[set] ? bits | (1 << i) : bits), 0);

const languageOf = (tag: string): string => tag.split('-')[0] ?? tag;

/**
 * The browser allowlist (decisions.md PD-44): per Tier 0 language, the data sets every browser engine the
 * probe measured printed CLDR's data for. A language or set not listed loads its FormatJS data on the page.
 */
export function browserAllowlist(source: RegistrySource): Record<string, DataSet[]> {
  return Object.fromEntries(
    source.languages
      .filter((language) => language.tier === 0)
      .map((language) => [
        language.code,
        DATA_SETS.filter((set) => BROWSER_ENGINES.every((engine) => language.capabilities[engine][set])),
      ]),
  );
}

/**
 * The alias table the matcher canonicalizes with: CLDR's languageAlias entries that lead to a registry
 * language, minus any whose key is itself a registry language (`kmr` stays `kmr`, not CLDR's `ku`).
 */
export function registryAliases(source: RegistrySource, core: CldrCore): Record<string, string> {
  const languages = new Set(source.languages.map((l) => languageOf(l.code)));
  return Object.fromEntries(
    Object.entries(core.languageAliases)
      .filter(([from, to]) => /^[a-z]{2,3}$/.test(from) && !languages.has(from) && languages.has(languageOf(to)))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/** CLDR's likely subtags whose language is a registry language's, keyed and valued as BCP 47 tags. */
export function registryLikelySubtags(source: RegistrySource, core: CldrCore): Record<string, string> {
  const languages = new Set(source.languages.map((l) => languageOf(l.code)));
  for (const pseudo of source.pseudo) languages.add(languageOf(pseudo.code));
  return Object.fromEntries(
    Object.entries(core.likelySubtags)
      .filter(([from]) => languages.has(languageOf(from)))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

const HEADER = (what: string): string =>
  `// GENERATED by scripts/registry-build.ts from registry/languages.yaml${what}. Do not edit:\n` +
  '// change the source and run `pnpm -C packages/i18n registry:build`; `registry:check` fails on drift.\n' +
  '// Derived from Unicode CLDR data (cldr-core), under the Unicode License v3: see LICENSE-UNICODE.\n' +
  '/* eslint-disable */\n';

const json = (value: unknown): string => JSON.stringify(value);

function languageRow(l: SourceLanguage): string {
  return json([
    l.code,
    l.name,
    l.nativeName,
    l.tier,
    l.script,
    l.direction,
    l.plurals,
    l.formatLocale ?? null,
    mask(DATA_SETS, l.cldr),
    ENGINES.map((engine) => mask(CAPABILITY_SETS, l.capabilities[engine])),
    l.glotlid,
    l.lid,
  ]);
}

export function generateDataModule(source: RegistrySource, core: CldrCore): string {
  const record = (value: Record<string, unknown>): string =>
    `{\n${Object.entries(value)
      .map(([key, v]) => `  ${json(key)}: ${json(v)},`)
      .join('\n')}\n}`;
  const list = (rows: readonly string[]): string => `[\n${rows.map((row) => `  ${row},`).join('\n')}\n]`;
  return [
    HEADER(' and cldr-core'),
    "import type { DataSet } from './sets.js';",
    "import type { ExcludedRow, LanguageRow, ProbedRow, PseudoRow } from './types.js';",
    '',
    `/** The cldr-core version the alias and likely-subtags tables were read from. */`,
    `export const CLDR_CORE_VERSION = ${json(core.version)};`,
    '',
    `export const LANGUAGE_ROWS: readonly LanguageRow[] = ${list(source.languages.map(languageRow))};`,
    '',
    `export const PSEUDO_ROWS: readonly PseudoRow[] = ${list(
      source.pseudo.map((p) => json([p.code, p.source, p.script, p.direction])),
    )};`,
    '',
    `export const EXCLUDED_ROWS: readonly ExcludedRow[] = ${list(
      source.excluded.map((e) => json([e.code, e.name, e.ruled])),
    )};`,
    '',
    `export const PROBED_ROWS: readonly ProbedRow[] = ${list(
      source.probed.map((p) => json([p.engine, p.build, p.measured])),
    )};`,
    '',
    `export const BROWSER_ALLOWLIST: Readonly<Record<string, readonly DataSet[]>> = ${record(browserAllowlist(source))};`,
    '',
    `export const LANGUAGE_ALIASES: Readonly<Record<string, string>> = ${record(registryAliases(source, core))};`,
    '',
    `export const LIKELY_SUBTAGS: Readonly<Record<string, string>> = ${record(registryLikelySubtags(source, core))};`,
    '',
  ].join('\n');
}

export function generateFormatModule(source: RegistrySource): string {
  const proxies = source.languages
    .map((l) => [l.code, l.formatLocale ?? null, mask(DATA_SETS, l.cldr) ^ ((1 << DATA_SETS.length) - 1)] as const)
    .filter(([, , missing]) => missing !== 0);
  return [
    HEADER(''),
    "import type { FormatProxyRow } from './types.js';",
    '',
    '/** Per language CLDR lacks a data set for: its `format_locale`, and the mask of the sets it lacks. */',
    `export const FORMAT_PROXIES: Readonly<Record<string, FormatProxyRow>> = {\n${proxies
      .map(([code, locale, missing]) => `  ${json(code)}: ${json([locale, missing])},`)
      .join('\n')}\n};`,
    '',
    '/** The languages whose plural rules are `other` only (`plurals: other`). */',
    `export const PLURALS_OTHER: readonly string[] = ${json(
      source.languages.filter((l) => l.plurals === 'other').map((l) => l.code),
    )};`,
    '',
  ].join('\n');
}

/** The generated modules, by path, for this source. */
export function generate(yamlText: string, core: CldrCore): Map<string, string> {
  const source = readRegistrySource(yamlText);
  return new Map([
    [DATA_MODULE, generateDataModule(source, core)],
    [FORMAT_MODULE, generateFormatModule(source)],
  ]);
}

function main(): void {
  const check = process.argv.includes('--check');
  const core = readCldrCore();
  const snapshotVersion = (JSON.parse(readFileSync(CLDR_SNAPSHOT, 'utf8')) as { version: string }).version;
  if (snapshotVersion !== core.version) {
    throw new Error(`cldr-core is ${core.version}, the probe judged against CLDR ${snapshotVersion}; pin them together`);
  }
  const modules = generate(readFileSync(REGISTRY_YAML, 'utf8'), core);
  const stale: string[] = [];
  for (const [file, content] of modules) {
    if (check) {
      let committed: string | undefined;
      try {
        committed = readFileSync(file, 'utf8');
      } catch {
        committed = undefined;
      }
      if (committed !== content) stale.push(path.relative(packageRoot, file));
    } else {
      writeFileSync(file, content);
      process.stdout.write(`wrote ${path.relative(packageRoot, file)} (${Buffer.byteLength(content)} bytes)\n`);
    }
  }
  if (stale.length > 0) {
    process.stderr.write(
      `${stale.join(', ')} ${stale.length === 1 ? 'is' : 'are'} stale against registry/languages.yaml; ` +
        'run `pnpm -C packages/i18n registry:build` and commit the result\n',
    );
    process.exitCode = 1;
  }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
