/**
 * The switch to static mode refuses a website whose own code imports what only SSR mode provides: a workerd built-in
 * (`cloudflare:workers` and the other `cloudflare:` modules), the Cloudflare adapter, which the switch uninstalls, or
 * one of the SSR variants below directly. Without the check the switch completes every step and the next
 * `astro build` fails, unable to resolve the import. `--retarget-workers` covers Worker names only and does not
 * bypass it.
 *
 * The scan parses every source file under `src/` except tests and declarations with TypeScript's parser: the whole of
 * a script file, the frontmatter and `<script>` blocks of an `.astro` file, the `<script>` blocks of a `.svelte` file
 * and the ESM blocks of an `.mdx` file. It reads static imports, re-exports and dynamic imports, and leaves type-only
 * ones alone, as the build erases them. The SSR variants the switch steps around,
 * `src/config/modes/ssr-workers.ts` and `src/i18n/server-t/ssr-workers.ts`, are skipped: only the re-exports step 3
 * rewrites may reach them, and any other file that imports one is refused.
 *
 * Node and `typescript` only, so the template's own unit tests can run it against a website directory of their own.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';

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

/** The two files step 3 rewrites, the only ones that may import an SSR variant. */
const MODE_REEXPORT_FILES: readonly string[] = [
  'src/config/frontend-mode.ts',
  'src/i18n/server-t.ts',
];

/** A module path without its script extension, to compare `./x`, `./x.ts` and `./x.js` as one. */
const withoutScriptExtension = (modulePath: string): string =>
  modulePath.replace(/\.[cm]?[jt]sx?$/, '');

const SSR_VARIANT_MODULES = new Set(SWITCH_OWNED_SSR_FILES.map(withoutScriptExtension));

/**
 * The website-relative module a specifier names, for the `@/` alias (`src/`) and relative specifiers; `undefined` for
 * a package or built-in.
 */
export function resolveLocalSpecifier(file: string, specifier: string): string | undefined {
  if (specifier.startsWith('@/')) return path.posix.normalize(`src/${specifier.slice(2)}`);
  if (specifier.startsWith('./') || specifier.startsWith('../'))
    return path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
  return undefined;
}

/** True when `specifier`, imported by `file`, names one of the SSR variants the switch steps around. */
function namesSsrVariant(file: string, specifier: string): boolean {
  const resolved = resolveLocalSpecifier(file, specifier);
  return resolved !== undefined && SSR_VARIANT_MODULES.has(withoutScriptExtension(resolved));
}

const SCRIPT_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const SOURCE_EXTENSIONS = new Set([...SCRIPT_EXTENSIONS, '.astro', '.svelte', '.mdx']);
const TEST_FILE = /\.test\.[^.]+$/;
const DECLARATION_FILE = /\.d\.[mc]?ts$/;
const SCRIPT_BLOCK = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;
/** A fenced code block of Markdown, by backticks or tildes: a code sample, not an import. */
const MDX_FENCE = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm;
/** An MDX ESM block: lines from one starting with `import` or `export` up to the next blank line. */
const MDX_ESM_BLOCK = /^(?:import|export)\b[\s\S]*?(?=\r?\n\s*\r?\n|$(?![\s\S]))/gm;

/** True for a module only SSR mode provides. */
export function isSsrOnlySpecifier(specifier: string): boolean {
  return (
    specifier.startsWith('cloudflare:') ||
    specifier === '@astrojs/cloudflare' ||
    specifier.startsWith('@astrojs/cloudflare/')
  );
}

/** The script parts of a source file: the whole file, or the blocks of it that hold imports. */
export function scriptParts(file: string, source: string): string[] {
  const extension = path.extname(file);
  if (SCRIPT_EXTENSIONS.has(extension)) return [source];
  const blocks = [...source.matchAll(SCRIPT_BLOCK)].map((match) => match[1] ?? '');
  if (extension === '.astro') return [FRONTMATTER.exec(source)?.[1] ?? '', ...blocks];
  if (extension === '.svelte') return blocks;
  return [...source.replace(MDX_FENCE, '').matchAll(MDX_ESM_BLOCK)].map((match) => match[0]);
}

/** Every module specifier one script imports at runtime, in source order. */
export function runtimeSpecifiers(code: string): string[] {
  const source = ts.createSourceFile(
    'part.ts',
    code,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX,
  );
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (!node.importClause?.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier))
        found.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
        found.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The SSR-only modules one source file imports at runtime, in order. `file` is relative to the website root. */
export function ssrOnlyImports(file: string, source: string): string[] {
  const mayImportVariant = MODE_REEXPORT_FILES.includes(file);
  return scriptParts(file, source)
    .flatMap(runtimeSpecifiers)
    .filter(
      (specifier) =>
        isSsrOnlySpecifier(specifier) || (!mayImportVariant && namesSsrVariant(file, specifier)),
    );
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
    for (const specifier of ssrOnlyImports(file, await fs.readFile(full, 'utf8')))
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
