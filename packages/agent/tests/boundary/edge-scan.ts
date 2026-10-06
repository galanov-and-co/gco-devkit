// The edge boundary scan: what a Worker's bundler makes of an entry, read as text for every way a module can load a
// Node built-in. It fails closed: a load is whatever the scan cannot rule out, and each needs an allowlist row.
//
// A load is one of:
// - `literal`: a string literal whose whole value is a built-in specifier: any `node:*` string wherever it stands,
//   or a bare built-in name (`fs`) where a module is named, in an `import`/`export … from` or as the argument of
//   `import()`, `require()` or the bundler's `__require()`. A specifier inside a longer string is not one, and a
//   bare name elsewhere is a word (`"url"` as a format's name);
// - `getBuiltinModule`: any reference to that name, as an identifier, a property or a string;
// - `dynamic`: an `import()` or `require()` whose argument is not a string literal, so it can name anything.
import { build, type Metafile } from 'esbuild';
import { builtinModules } from 'node:module';
import path from 'node:path';
import ts from 'typescript';

export const ROOT = path.join(import.meta.dirname, '../..');

export interface Load {
  readonly kind: 'literal' | 'getBuiltinModule' | 'dynamic';
  /** The built-in a `literal` names; empty for the other kinds, which name none. */
  readonly specifier: string;
  /** The module the load is in, as the bundle names it. */
  readonly importer: string;
}

export interface Scan {
  readonly loads: readonly Load[];
  /** Every module in the bundle, as its path comment names it. */
  readonly modules: readonly string[];
}

/** One allowlist row: a module that may load built-ins, which ones, and why. */
export interface Row {
  /** The built-ins the importer loads. */
  readonly builtins: readonly string[];
  /** The importer: a path under `packages/agent/` for our own module, or a vendor package's path from its name. */
  readonly importer: string;
  readonly reason: string;
  /** Every load the scan finds in the importer, each as `kind` or `literal <specifier>`, in the bundle's order. */
  readonly found: readonly string[];
}

const BARE = new Set(builtinModules.filter((name) => !name.startsWith('_')));
const LOADERS = new Set(['require', '__require']);
/** The comment esbuild writes before each module of an unminified bundle. */
const MODULE_COMMENT = /^\/\/ (\S+\.(?:[cm]?[jt]s|json))$/gm;
/** A module's path with pnpm's store prefix and the way up to it removed: `<package>/<file>`, or our own path. */
export const moduleName = (file: string): string =>
  file.replace(/^(?:\.\.\/)+/, '').replace(/^.*node_modules\/(?:@[^/]+\/)?(?=[^/]+\/)/, '');

function loaderOf(call: ts.CallExpression): 'import' | 'require' | undefined {
  if (call.expression.kind === ts.SyntaxKind.ImportKeyword) return 'import';
  return ts.isIdentifier(call.expression) && LOADERS.has(call.expression.text)
    ? 'require'
    : undefined;
}

/** Whether `node` names a module: a static import's or export's source, or a loader call's first argument. */
function namesModule(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent))
    return parent.moduleSpecifier === node;
  return (
    ts.isCallExpression(parent) && loaderOf(parent) !== undefined && parent.arguments[0] === node
  );
}

/**
 * Scans a bundle's text. `statics` attributes the imports esbuild hoists above the first module comment: each is
 * `[specifier, importer]` from the bundler's own record of who imported what.
 */
export function scanText(text: string, statics: readonly (readonly [string, string])[] = []): Scan {
  const source = ts.createSourceFile(
    'bundle.js',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const comments = [...text.matchAll(MODULE_COMMENT)].map(
    (match) => [match.index, moduleName(match[1]!)] as const,
  );
  const first = comments[0]?.[0] ?? Infinity;
  const loads: Load[] = [];
  const importerAt = (position: number): string => {
    let last = '(no module)';
    for (const [index, name] of comments) {
      if (index > position) break;
      last = name;
    }
    return last;
  };
  const literal = (node: ts.Node, specifier: string): void => {
    const position = node.getStart(source);
    if (position > first) {
      loads.push({ kind: 'literal', specifier, importer: importerAt(position) });
      return;
    }
    // A hoisted import: every module the bundler recorded as importing the specifier, or none, which no row allows.
    const importers = statics
      .filter(([name]) => name === specifier)
      .map(([, importer]) => importer);
    for (const importer of importers.length > 0 ? importers : ['(no module)'])
      loads.push({ kind: 'literal', specifier, importer });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) {
      if (node.text.startsWith('node:') || (BARE.has(node.text) && namesModule(node)))
        literal(node, node.text);
      else if (node.text === 'getBuiltinModule')
        loads.push({
          kind: 'getBuiltinModule',
          specifier: '',
          importer: importerAt(node.getStart(source)),
        });
    } else if (
      (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) &&
      node.text === 'getBuiltinModule'
    ) {
      loads.push({
        kind: 'getBuiltinModule',
        specifier: '',
        importer: importerAt(node.getStart(source)),
      });
    } else if (ts.isCallExpression(node) && loaderOf(node) !== undefined) {
      const argument = node.arguments[0];
      if (argument === undefined || !ts.isStringLiteralLike(argument))
        loads.push({
          kind: 'dynamic',
          specifier: '',
          importer: importerAt(node.getStart(source)),
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { loads, modules: comments.map(([, name]) => name) };
}

/** The built-in imports the bundler recorded per module: what `scanText` attributes hoisted imports with. */
function staticsOf(metafile: Metafile): [string, string][] {
  return Object.entries(metafile.inputs).flatMap(([input, { imports }]) =>
    imports
      .filter((imported) => imported.external === true && imported.kind === 'import-statement')
      .map((imported): [string, string] => [imported.path, moduleName(input)]),
  );
}

/** Bundles `entry` as a Worker's bundler resolves it, unminified, and scans the result. */
export async function scanEntry(entry: string): Promise<Scan> {
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    platform: 'neutral',
    format: 'esm',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    // A built-in stays an import in the bundle, under either name, for the scan to find.
    external: ['node:*', ...BARE],
    minify: false,
    logLevel: 'silent',
  });
  return scanText(result.outputFiles[0]!.text, staticsOf(result.metafile));
}

const SERVER_MODULE = /^src\/.*\.server\.ts$/;
const describeLoad = (load: Load): string =>
  load.kind === 'literal' ? `literal ${load.specifier}` : load.kind;

/**
 * What is wrong with a scan against the allowlist, each as one sentence: a load in a module with no row, a module
 * whose loads are not exactly its row's, a row whose importer the bundle does not hold or whose `builtins` are not
 * the ones its loads name, and a server-only module in the bundle. Empty when the bundle is as the allowlist says.
 */
export function failuresOf(scan: Scan, allowlist: readonly Row[]): string[] {
  const failures: string[] = [];
  for (const module of scan.modules)
    if (SERVER_MODULE.test(module)) failures.push(`${module} is a server-only module`);

  const byImporter = new Map<string, string[]>();
  for (const load of scan.loads)
    byImporter.set(load.importer, [...(byImporter.get(load.importer) ?? []), describeLoad(load)]);

  for (const [importer, found] of byImporter) {
    const row = allowlist.find((each) => each.importer === importer);
    if (row === undefined) failures.push(`${importer} has no row: ${found.join(', ')}`);
    else if (JSON.stringify(row.found) !== JSON.stringify(found))
      failures.push(
        `${importer} loads [${found.join(', ')}], its row says [${row.found.join(', ')}]`,
      );
  }
  for (const row of allowlist) {
    if (!byImporter.has(row.importer))
      failures.push(`stale row: ${row.importer} loads nothing in the bundle`);
    const named = [
      ...new Set(row.found.flatMap((load) => (load.startsWith('literal ') ? [load.slice(8)] : []))),
    ].sort();
    if (JSON.stringify(named) !== JSON.stringify([...row.builtins].sort()))
      failures.push(
        `${row.importer}: the row names [${row.builtins.join(', ')}], its loads name [${named.join(', ')}]`,
      );
  }
  return failures;
}
