/**
 * The switch to static mode refuses a website whose own code imports what only SSR mode provides: a workerd built-in
 * (`cloudflare:workers` and the other `cloudflare:` modules) or the Cloudflare adapter, which the switch uninstalls.
 * Without the check the switch completes every step and the next `astro build` fails, unable to resolve the import.
 * `--retarget-workers` covers Worker names only and does not bypass it.
 *
 * The scan reads every source file under `src/` except tests and the SSR variants the switch itself steps around:
 * `src/config/modes/ssr-workers.ts` and `src/i18n/server-t/ssr-workers.ts`, which only the re-exports step 3 rewrites
 * reach. Type-only imports are left alone, as the build erases them.
 *
 * Node only, so the template's own unit tests can run it against a website directory of their own.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { SwitchRefusedError } from './worker-names.ts';

/** One import of an SSR-only module, by the file that holds it (relative to the website root, `/`-separated). */
export interface AdapterImport {
  readonly file: string;
  readonly specifier: string;
}

/** The SSR variants the switch steps around: step 3 points the re-exports away from them. */
export const SWITCH_OWNED_SSR_FILES: readonly string[] = [
  'src/config/modes/ssr-workers.ts',
  'src/i18n/server-t/ssr-workers.ts',
];

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.js',
  '.jsx',
  '.mjs',
  '.astro',
  '.svelte',
]);
const TEST_FILE = /\.test\.[^.]+$/;
const DECLARATION_FILE = /\.d\.[mc]?ts$/;

/**
 * Static imports and re-exports, type-only ones flagged by the `type` group, and dynamic imports. The clause between
 * the keyword and `from` may span lines, as a multi-line named import does.
 */
const IMPORT_RE =
  /\b(?:import|export)\s+(type\s+)?(?:[^'";]*?\s*from\s*)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

/** True for a module only SSR mode provides. */
export function isSsrOnlySpecifier(specifier: string): boolean {
  return (
    specifier.startsWith('cloudflare:') ||
    specifier === '@astrojs/cloudflare' ||
    specifier.startsWith('@astrojs/cloudflare/')
  );
}

/** The SSR-only modules a source text imports at runtime, in order; comments are ignored. */
export function ssrOnlyImports(source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n');
  const found: string[] = [];
  for (const match of code.matchAll(IMPORT_RE)) {
    if (match[1] !== undefined) continue;
    const specifier = match[2] ?? match[3];
    if (specifier !== undefined && isSsrOnlySpecifier(specifier)) found.push(specifier);
  }
  return found;
}

async function sourceFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(full)));
    else if (
      entry.isFile() &&
      SOURCE_EXTENSIONS.has(path.extname(entry.name)) &&
      !TEST_FILE.test(entry.name) &&
      !DECLARATION_FILE.test(entry.name)
    )
      files.push(full);
  }
  return files;
}

/** Every runtime import of an SSR-only module under the website's `src/`, sorted by file. */
export async function findAdapterImports(websiteRoot: string): Promise<AdapterImport[]> {
  const found: AdapterImport[] = [];
  for (const full of await sourceFiles(path.join(websiteRoot, 'src'))) {
    const file = path.relative(websiteRoot, full).split(path.sep).join('/');
    if (SWITCH_OWNED_SSR_FILES.includes(file)) continue;
    for (const specifier of ssrOnlyImports(await fs.readFile(full, 'utf8')))
      found.push({ file, specifier });
  }
  // Paths are code-unit compared: the order must not depend on the runtime locale.
  return found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** The refusal message for the imports found. */
export function formatAdapterImportsRefusal(found: readonly AdapterImport[]): string {
  return [
    'Refusing to switch to static mode: these files import what only SSR mode provides, and the static build could',
    'not resolve it:',
    ...found.map(({ file, specifier }) => `  ${file}: ${specifier}`),
    'Remove the imports, or keep the website in SSR mode. --retarget-workers does not bypass this check.',
    'Nothing was changed.',
  ].join('\n');
}

/** Preflight of a switch to static: refuses, with nothing written, when `src/` imports an SSR-only module. */
export async function preflightAdapterImports(websiteRoot: string): Promise<void> {
  const found = await findAdapterImports(websiteRoot);
  if (found.length > 0) throw new SwitchRefusedError(formatAdapterImportsRefusal(found));
}
