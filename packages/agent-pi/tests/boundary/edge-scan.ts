// The edge boundary scan: what a Worker's bundler makes of an entry, read as text for every way a module can load a
// Node built-in. It reads the forms this header names, and each load it finds needs an allowlist row; any other
// route to a built-in is outside it.
//
// A load is one of:
// - `literal`: a string literal whose whole value is a built-in specifier: any `node:*` string wherever it stands,
//   or a bare built-in name (`fs`) where a module is named, in an `import`/`export … from` or as the first argument
//   of `import()` or of a loader. A specifier inside a longer string is not one, and a bare name elsewhere is a
//   word (`"url"` as a format's name);
// - `getBuiltinModule`: any reference to that name, as an identifier, a property or a string;
// - `dynamic`: an `import()` or a loader call whose argument is not a string literal, so it can name anything, or a
//   member of `process` or of `<anything>.process` taken by a name that is not a string literal
//   (`globalThis.process["getBuiltin" + "Module"]`), which can be `getBuiltinModule`.
//
// A loader is one of these forms, and no other:
// - `require` and the bundler's `__require`, called by that name;
// - `createRequire(…)` or `<anything>.createRequire(…)`, called at once or held in the variable it is declared with;
// - a function with a name (its own, or the variable it is declared as the value of) that hands a loader something
//   made of its own parameter, such as `pi-ai`'s `const importNodeModule = (specifier) => import(rewritten(specifier))`,
//   and a function that hands its parameter to one of those, to any depth and in any order of declaration
//   (`loadersOf`). The nearest function around the call whose parameter is handed on is the loader.
// A bare name given to a loader needs a row like any other load.
//
// A loader in any other form is not named, so a bare name given to it is not read. It still shows, as a `dynamic`
// load in the function that holds the `import()` or `require()`, or as the `node:module` import that
// `createRequire` comes from, each of which needs a row and a reason: that is where a reviewer of a new row looks
// for such callers. The forms, each a case in tests/boundary/edge-node-builtins.unit.test.ts:
// - a parameter copied to a local before the `import()`, `arguments[0]`, a loader that is a default parameter, a
//   function assigned after its declaration, a function called where it is written;
// - what `createRequire` returns when it is assigned later, held under a second name, taken out of an object, or
//   when `createRequire` is imported under another name;
// - a loader held as a property, passed as an argument or returned from a call (`this.load("os")`,
//   `loaders.node("os")`).
//
// What cannot load anything in a Worker, and is not read either: a bare name reaching `require` by another road
// (`const load = require; load("os")`, `(0, require)("os")`, `require.call(this, "os")`, a tagged template, a
// vendor's own copy of the `__require` shim under another name). A module Worker has no `require` (measured in
// `workerd` at 2026-08-15: `typeof require` is `undefined`), so each of these throws where it runs.
import { build, type Metafile, type Plugin } from 'esbuild';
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
  /**
   * The importer: a path under this package for its own module, `agent/src/…` for the core's, or a vendor package's
   * path from its name.
   */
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

const isCreateRequire = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  ((ts.isIdentifier(node.expression) && node.expression.text === 'createRequire') ||
    (ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'createRequire'));

/** How `call` loads a module, when it does: `loaders` holds the names of the functions that load what they are handed. */
function loaderOf(
  call: ts.CallExpression,
  loaders: ReadonlySet<string>,
): 'import' | 'require' | undefined {
  if (call.expression.kind === ts.SyntaxKind.ImportKeyword) return 'import';
  if (isCreateRequire(call.expression)) return 'require';
  return ts.isIdentifier(call.expression) && loaders.has(call.expression.text)
    ? 'require'
    : undefined;
}

/** Whether `node` names a module: a static import's or export's source, or a loader call's first argument. */
function namesModule(node: ts.Node, loaders: ReadonlySet<string>): boolean {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent))
    return parent.moduleSpecifier === node;
  return (
    ts.isCallExpression(parent) &&
    loaderOf(parent, loaders) !== undefined &&
    parent.arguments[0] === node
  );
}

/** Every identifier in `node`, a parameter's binding or an expression. */
function identifiersIn(node: ts.Node, into = new Set<string>()): Set<string> {
  if (ts.isIdentifier(node)) into.add(node.text);
  // `forEachChild` stops at a callback's first truthy return, so this one returns nothing.
  ts.forEachChild(node, (child) => {
    identifiersIn(child, into);
  });
  return into;
}

type FunctionLike = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;
const isFunction = (node: ts.Node): node is FunctionLike =>
  ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node);

/** The name a function is called by: its own, or the variable it is the value of. */
function nameOf(node: FunctionLike): string | undefined {
  if (node.name !== undefined) return node.name.text;
  const parent = node.parent;
  return ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)
    ? parent.name.text
    : undefined;
}

/**
 * The names that load a module in `source`: `require`, the bundler's `__require`, a variable holding what
 * `createRequire` returned, and every named function that hands a loader something made of its own parameter
 * (`const load = (name) => import(rewritten(name))`), found until no pass adds one.
 */
function loadersOf(source: ts.SourceFile): Set<string> {
  const loaders = new Set(LOADERS);
  for (let before = -1; before !== loaders.size;) {
    before = loaders.size;
    const enclosing: FunctionLike[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer !== undefined &&
        isCreateRequire(node.initializer)
      )
        loaders.add(node.name.text);
      if (ts.isCallExpression(node) && loaderOf(node, loaders) !== undefined) {
        const argument = node.arguments[0];
        const handed =
          argument === undefined || ts.isStringLiteralLike(argument)
            ? new Set<string>()
            : identifiersIn(argument);
        // The nearest function one of whose parameters the argument is made of.
        const from = [...enclosing]
          .reverse()
          .find((each) =>
            each.parameters.some((parameter) =>
              [...identifiersIn(parameter.name)].some((name) => handed.has(name)),
            ),
          );
        const name = from === undefined ? undefined : nameOf(from);
        if (name !== undefined) loaders.add(name);
      }
      if (isFunction(node)) enclosing.push(node);
      ts.forEachChild(node, visit);
      if (isFunction(node)) enclosing.pop();
    };
    visit(source);
  }
  return loaders;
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
  const loaders = loadersOf(source);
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
      if (node.text.startsWith('node:') || (BARE.has(node.text) && namesModule(node, loaders)))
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
    } else if (ts.isElementAccessExpression(node)) {
      if (isProcess(node.expression) && !ts.isStringLiteralLike(node.argumentExpression))
        loads.push({
          kind: 'dynamic',
          specifier: '',
          importer: importerAt(node.getStart(source)),
        });
    } else if (ts.isCallExpression(node) && loaderOf(node, loaders) !== undefined) {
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

/** Whether an expression is `process` or `<anything>.process`, through parentheses and a non-null mark. */
function isProcess(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node))
    return isProcess(node.expression);
  return (
    (ts.isIdentifier(node) && node.text === 'process') ||
    (ts.isPropertyAccessExpression(node) && node.name.text === 'process')
  );
}

/** The built-in imports the bundler recorded per module: what `scanText` attributes hoisted imports with. */
function staticsOf(metafile: Metafile): [string, string][] {
  return Object.entries(metafile.inputs).flatMap(([input, { imports }]) =>
    imports
      .filter((imported) => imported.external === true && imported.kind === 'import-statement')
      .map((imported): [string, string] => [imported.path, moduleName(input)]),
  );
}

/**
 * What a Worker's bundler resolves each of the two packages' names to under the `workerd` condition, as sources: the
 * `exports` of each name its built `dist/`, and the scan reads the modules as they are written, with no build first.
 * Paths are from this package's root; the core's are named `agent/src/…` in a scan (`moduleName`).
 */
const SOURCES: Readonly<Record<string, string>> = {
  '@galanov-and-co/agent': '../agent/src/edge.ts',
  '@galanov-and-co/agent/edge': '../agent/src/edge.ts',
  '@galanov-and-co/agent/harness': '../agent/src/harnesses/kit.ts',
  '@galanov-and-co/agent/harness/edge': '../agent/src/harnesses/kit.edge.ts',
  '@galanov-and-co/agent-pi': 'src/edge.ts',
  '@galanov-and-co/agent-pi/edge': 'src/edge.ts',
};
const fromSources: Plugin = {
  name: 'the-packages-from-their-sources',
  setup(builder) {
    builder.onResolve({ filter: /^@galanov-and-co\/agent(?:-pi)?(?:\/|$)/ }, (args) => {
      const source = SOURCES[args.path];
      return source === undefined
        ? { errors: [{ text: `${args.path} is no entry of the core or of agent-pi` }] }
        : { path: path.join(ROOT, source) };
    });
  },
};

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
    plugins: [fromSources],
  });
  return scanText(result.outputFiles[0]!.text, staticsOf(result.metafile));
}

const SERVER_MODULE = /^(?:agent\/)?src\/.*\.server\.ts$/;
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
