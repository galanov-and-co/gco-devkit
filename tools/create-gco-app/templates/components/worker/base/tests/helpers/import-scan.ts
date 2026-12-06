/**
 * The import scan the architectural fitness tests read (`architecture.ts`): every module specifier a source file
 * imports or re-exports, and what each `@/` or `#/` specifier reaches. It reads text, so its own tests run on files
 * they write in memory; `sourceFilesUnder` and `srcAliasImports` read a directory.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

/** A source file under `src/`: its path relative to `src/` (`orders/repository.ts`, `env.ts`) and its text. */
export interface SourceFile {
  readonly path: string;
  readonly content: string;
}

/** A cross-module import entry (for cycle detection and deep-import checks). */
export interface ModuleImportEntry {
  /** The importing file's module, or `''` for a file directly under `src/`. */
  sourceModule: string;
  sourceFile: string;
  targetModule: string;
  isDeepImport: boolean;
}

/** An import through the `@/` alias, by file. */
export interface AliasImportEntry {
  file: string;
  specifier: string;
}

/**
 * Strip single-line (`// ...`) and multi-line (`/* ... *​/`) comments so that import-like text inside comments is
 * not read as an import.
 */
export function stripComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');
}

/**
 * Each statement's module specifier: `import … from '…'` and `export … from '…'` over any number of lines, a
 * side-effect `import '…'`, and their `type` forms.
 */
const STATEMENT =
  /(?:^|[;}\n])\s*(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s*from\s*)?['"]([^'"\n]+)['"]/g;

/** Each `import('…')`: a dynamic import, and an import type (`import('…').Item`, `typeof import('…')`). */
const CALL = /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;

/** Every module specifier `content` imports or re-exports, statements and `import('…')` alike, in order. */
export function importSpecifiers(content: string): string[] {
  const code = stripComments(content);
  return [...code.matchAll(STATEMENT), ...code.matchAll(CALL)]
    .sort((a, b) => a.index - b.index)
    .map((match) => match[1]!);
}

/** `@/orders`, `@/orders/utils`, `#/orders/index.js`, `#/env.js`: the prefix, the first segment and the rest. */
const ALIASED = /^([@#])\/([\w-]+(?:\.[\w.]+)?)(\/.*)?$/;

/** A barrel: the module itself (`@/orders`) or its index (`#/orders/index.js`). */
function isBarrel(rest: string | undefined): boolean {
  return rest === undefined || /^\/index(\.[jt]s)?$/.test(rest);
}

/** The module a file belongs to: its first directory under `src/`, or `''` for a file directly under it. */
export function moduleOf(file: string): string {
  const slash = file.indexOf('/');
  return slash === -1 ? '' : file.slice(0, slash);
}

/**
 * Every import through `@/` or `#/` from one module into a module in `domains`, from any file under `src/`, a file
 * directly under it included. A file directly under `src/` (`#/env.js`) is no module and is not an entry.
 */
export function moduleImports(
  files: readonly SourceFile[],
  domains: ReadonlySet<string>,
): ModuleImportEntry[] {
  return files.flatMap((file) =>
    importSpecifiers(file.content).flatMap((specifier) => {
      const match = ALIASED.exec(specifier);
      if (match === null) return [];
      const [, , targetModule, rest] = match;
      if (!domains.has(targetModule!)) return [];
      return [
        {
          sourceModule: moduleOf(file.path),
          sourceFile: file.path,
          targetModule: targetModule!,
          isDeepImport: !isBarrel(rest),
        },
      ];
    }),
  );
}

/**
 * Every `.ts` file under `dir`, tests and declarations aside, by its path relative to `dir`
 * (`orders/repository.ts`, `env.ts`), and its text.
 */
export function sourceFilesUnder(dir: string): SourceFile[] {
  const paths = (at: string): string[] =>
    readdirSync(at).flatMap((entry) => {
      const full = resolve(at, entry);
      if (statSync(full).isDirectory()) return paths(full);
      const source =
        entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.d.ts');
      return source ? [full.slice(dir.length + 1)] : [];
    });
  return paths(dir).map((path) => ({ path, content: readFileSync(resolve(dir, path), 'utf-8') }));
}

/**
 * Every import through `@/` in any file under `srcDir`, the infrastructure directories (`generated`, `i18n`,
 * `middleware`) included: a host's source never uses it, as each caller compiles that source with its own `@/`.
 */
export function srcAliasImports(srcDir: string): AliasImportEntry[] {
  return aliasImports(sourceFilesUnder(srcDir));
}

/** Every import through `@/`, by file: a host's source never uses it, as a caller compiles that source. */
export function aliasImports(files: readonly SourceFile[]): AliasImportEntry[] {
  return files.flatMap((file) =>
    importSpecifiers(file.content)
      .filter((specifier) => specifier.startsWith('@/'))
      .map((specifier) => ({ file: file.path, specifier })),
  );
}
