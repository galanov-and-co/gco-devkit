#!/usr/bin/env tsx
/**
 * The build asserts `pnpm build` runs after `astro build`. Astro's own
 * `fallback` is refused earlier, by the `noI18nFallback` integration, and a script with no font stack by
 * `assertFonts` in `astro.config.ts`; this script checks what only the output shows:
 *
 * - every compiled catalog in `public/_i18n/` carries exactly the keys of `i18n/en.json`, plus, where `en.json`
 *   holds the language picker's label, every name `gco-i18n sync` adds (`language.<tag>` for each shipped language
 *   and `language.fallback`), which the header picker reads: a compiler that reports success while producing
 *   nothing, a language whose translation is short, or a catalog without the names, fails here, never on a page;
 * - this Node formats every language natively in each set the registry says Node has: the registry was measured on
 *   one Node build, and `loadFormatData` loads FormatJS data only for the sets it says Node lacks, so a Node whose
 *   ICU lost a language would print another language's dates with no error;
 * - the assets directory the deploy uploads holds fewer than 80,000 files, 80% of the 100,000 a Workers static-assets
 *   upload takes: `dist/` in static mode, the Build Output's `workers/default/assets/` in SSR mode;
 * - every sitemap file there stays under `SITEMAP_FILE_BYTES`;
 * - the `.assetsignore` at the root of that directory holds every pattern of `public/.assetsignore`: anywhere else,
 *   the pseudo-locale pages and catalogs upload. An SSR build's adapter adds its own patterns to the file, and one
 *   outside production leaves out the pseudo-locales' (`src/i18n/pseudo-assets.ts`).
 */
import {
  DATA_SETS,
  getLanguage,
  getPseudoLocale,
  resolveFormatLocale,
} from '@galanov-and-co/i18n/registry';
import type { DataSet } from '@galanov-and-co/i18n/registry';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { buildOutputMode, SSR_ASSETS } from '../../src/config/build-output.ts';
import { SITEMAP_FILE_BYTES } from '../../src/i18n/indexing.ts';
import { LOCALES } from '../../src/i18n/locales.ts';
import { withoutPseudoLines } from '../../src/i18n/pseudo-assets.ts';
import { productRoot } from './product-root.ts';

/** 80% of the 100,000 files a Workers static-assets upload takes. */
export const MAX_OUTPUT_FILES = 80_000;

type FormatSet = Exclude<DataSet, 'plural'>;

const CONSTRUCTORS: Readonly<
  Record<FormatSet, 'NumberFormat' | 'DateTimeFormat' | 'RelativeTimeFormat' | 'ListFormat'>
> = {
  number: 'NumberFormat',
  date: 'DateTimeFormat',
  relativeTime: 'RelativeTimeFormat',
  list: 'ListFormat',
};

const FORMAT_SETS = DATA_SETS.filter((set): set is FormatSet => set !== 'plural');

/** The key whose presence in `en.json` makes sync add the language names: the website picker's label. */
export const PICKER_LABEL = 'web.picker.label';

/**
 * Each catalog whose key set is not `en.json`'s, with the keys it lacks and the keys it has beyond them. Where
 * `en.json` holds the picker's label, a catalog must also hold the names sync adds: `language.<tag>` for each tag
 * of `shipped`, and `language.fallback`. Without it, a catalog may hold them.
 */
export function catalogProblems(
  sourceKeys: readonly string[],
  catalogs: ReadonlyMap<string, readonly string[]>,
  shipped: readonly string[],
): string[] {
  const names = [...shipped.map((tag) => `language.${tag}`), 'language.fallback'];
  const source = new Set([...sourceKeys, ...names]);
  const required = sourceKeys.includes(PICKER_LABEL) ? [...sourceKeys, ...names] : sourceKeys;
  const problems: string[] = [];
  for (const [tag, keys] of catalogs) {
    const own = new Set(keys);
    const missing = required.filter((key) => !own.has(key));
    const extra = keys.filter((key) => !source.has(key));
    if (missing.length > 0 || extra.length > 0) {
      const list = (found: readonly string[]): string =>
        `${found.slice(0, 5).join(', ')}${found.length > 5 ? ', …' : ''}`;
      problems.push(
        `public/_i18n/${tag}.json: ` +
          [
            ...(missing.length > 0
              ? [
                  `lacks ${missing.length} of the ${required.length} keys it must hold: ${list(missing)}`,
                ]
              : []),
            ...(extra.length > 0 ? [`holds ${extra.length} not in en.json: ${list(extra)}`] : []),
          ].join('; '),
      );
    }
  }
  return problems;
}

/**
 * The `<locale> <set>` pairs the registry says Node formats natively that this runtime has no data for. `supports`
 * answers whether the runtime has data for a locale in a set; the default asks `Intl`'s `supportedLocalesOf` with
 * the `lookup` matcher, so a language does not pass through a parent it does not have.
 */
export function engineProblems(
  locales: readonly string[],
  supports: (set: FormatSet, locale: string) => boolean = intlSupports,
): string[] {
  const problems: string[] = [];
  for (const locale of locales) {
    const code = getPseudoLocale(locale)?.source ?? locale;
    for (const set of FORMAT_SETS) {
      const resolved = resolveFormatLocale(code, set);
      const language = getLanguage(resolved);
      if (!language?.capabilities.node[set]) continue;
      if (!supports(set, resolved)) problems.push(`${locale} ${set} (as ${resolved})`);
    }
  }
  return problems;
}

function intlSupports(set: FormatSet, locale: string): boolean {
  const constructor = Intl[CONSTRUCTORS[set]] as
    { supportedLocalesOf(l: string[], o: object): string[] } | undefined;
  return (constructor?.supportedLocalesOf([locale], { localeMatcher: 'lookup' }).length ?? 0) > 0;
}

/** Every file under `dir`, as paths relative to it. */
export function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)));
}

/** The sitemap files of `files` (relative to `dir`) over `limit` bytes. */
export function sitemapProblems(
  dir: string,
  files: readonly string[],
  limit = SITEMAP_FILE_BYTES,
): string[] {
  return files
    .filter((file) => /^sitemap.*\.xml$/.test(path.basename(file)))
    .map((file) => ({ file, bytes: statSync(path.join(dir, file)).size }))
    .filter(({ bytes }) => bytes > limit)
    .map(({ file, bytes }) => `${file} is ${bytes} bytes, over ${limit}`);
}

/**
 * The assets directory the deploy uploads, component-relative: the Build Output's when the build wrote one (SSR mode;
 * a mode switch removes it), else `dist`, which `wrangler.static.template.toml` names for a static build.
 */
export function assetsRoot(root: string): string {
  return existsSync(path.join(root, SSR_ASSETS)) ? SSR_ASSETS : 'dist';
}

/**
 * A problem when the `.assetsignore` at the root of `dir`, the assets directory (`label` names it), is missing or
 * lacks a pattern of `expected`.
 */
export function assetsIgnoreProblems(
  dir: string,
  label: string,
  files: readonly string[],
  expected: string,
): string[] {
  const file = `${label}/.assetsignore`;
  if (!files.includes('.assetsignore')) {
    return [`${file} is missing, so the pseudo-locale pages and catalogs upload`];
  }
  const patterns = (text: string) =>
    text.split('\n').filter((line) => line.trim() !== '' && !line.startsWith('#'));
  const actual = new Set(patterns(readFileSync(path.join(dir, '.assetsignore'), 'utf8')));
  const missing = patterns(expected).filter((pattern) => !actual.has(pattern));
  return missing.length === 0
    ? []
    : [`${file} lacks ${missing.join(', ')}, which public/.assetsignore ignores`];
}

export function assertBuild(root: string): void {
  const source = JSON.parse(
    readFileSync(path.join(productRoot(root), 'i18n/en.json'), 'utf8'),
  ) as Record<string, unknown>;
  const catalogs = new Map(
    LOCALES.map((tag) => {
      const file = path.join(root, 'public/_i18n', `${tag}.json`);
      return [
        tag,
        Object.keys(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>),
      ] as const;
    }),
  );
  const label = assetsRoot(root).split(path.sep).join('/');
  const assets = path.join(root, label);
  const files = listFiles(assets);
  const synced = readFileSync(path.join(root, 'public/.assetsignore'), 'utf8');
  const shipsPseudo =
    existsSync(path.join(root, SSR_ASSETS)) && buildOutputMode(root) !== 'production';

  const problems = [
    ...catalogProblems(Object.keys(source), catalogs, LOCALES),
    ...engineProblems(LOCALES).map(
      (pair) =>
        `Node ${process.version} has no data for ${pair}, which the registry says Node formats natively: build on the Node the registry was measured on`,
    ),
    ...(files.length >= MAX_OUTPUT_FILES
      ? [`${label}/ holds ${files.length} files, ${MAX_OUTPUT_FILES} or more`]
      : []),
    ...sitemapProblems(assets, files),
    ...assetsIgnoreProblems(
      assets,
      label,
      files,
      shipsPseudo ? withoutPseudoLines(synced) : synced,
    ),
  ];
  if (problems.length > 0) {
    throw new Error(`Build assert failed:\n- ${problems.join('\n- ')}`);
  }
  console.log(
    `Build asserts passed: ${catalogs.size} catalogs of ${Object.keys(source).length} messages, ${files.length} output files.`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  assertBuild(process.cwd());
}
