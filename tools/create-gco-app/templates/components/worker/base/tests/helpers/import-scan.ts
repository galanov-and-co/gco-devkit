/**
 * The import scan the architectural fitness tests read (`architecture.ts`): every module specifier a source file
 * imports or re-exports, and what each `@/` or `#/` specifier reaches. It reads text alone, so its own tests run
 * on files they write in memory.
 */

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
 * side-effect `import '…'`, and their `type` forms. A dynamic `import('…')` is not a statement and is not read.
 */
const STATEMENT =
  /(?:^|[;}\n])\s*(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s*from\s*)?['"]([^'"\n]+)['"]/g;

/** Every module specifier `content` imports or re-exports, in order. */
export function importSpecifiers(content: string): string[] {
  const code = stripComments(content);
  return [...code.matchAll(STATEMENT)].map((match) => match[1]!);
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

/** Every import through `@/`, by file: a host's source never uses it, as a caller compiles that source. */
export function aliasImports(files: readonly SourceFile[]): AliasImportEntry[] {
  return files.flatMap((file) =>
    importSpecifiers(file.content)
      .filter((specifier) => specifier.startsWith('@/'))
      .map((specifier) => ({ file: file.path, specifier })),
  );
}
