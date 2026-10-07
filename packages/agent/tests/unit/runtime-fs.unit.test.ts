// The one place a path becomes the runtime's (src/runtime-fs.ts): every `node:fs` call of the edge build's own
// files is made there, and every path it is handed goes through the mapping of src/runtime-names.ts first. This
// reads the source to show that no call goes round it; tests/boundary/edge-node-builtins.unit.test.ts shows, on
// the bundle, which files load `node:fs` at all. The check reads the forms `bypasses` names and the list of the
// module's exports, and no more: a way to the file system that names neither `node:fs` nor a new export, such as
// a global used inside an export that is already listed, is outside it.
import { mkdtempSync, readFileSync, realpathSync, rmSync, type lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import * as runtimeFs from '../../src/runtime-fs.js';

const SRC = join(import.meta.dirname, '../../src');
const source = (file: string): ts.SourceFile =>
  ts.createSourceFile(file, readFileSync(join(SRC, file), 'utf8'), ts.ScriptTarget.Latest, true);

/** Where each `node:fs` function takes a path: every other one it calls takes a file descriptor. */
const PATHS: Readonly<Record<string, readonly number[]>> = {
  accessSync: [0],
  appendFileSync: [0],
  lstatSync: [0],
  mkdirSync: [0],
  openSync: [0],
  readdirSync: [0],
  readFileSync: [0],
  readlinkSync: [0],
  renameSync: [0, 1],
  rmdirSync: [0],
  rmSync: [0],
  symlinkSync: [0, 1],
  utimesSync: [0],
  writeFileSync: [0],
};
/** The paths src/runtime-fs.ts asks about to tell how the runtime reads one. */
const ASKED = ["'/%2e'", "'/%2E'", "'/'"];
/** What takes no path: the calls on an open file's descriptor, and the table of constants. */
const DESCRIPTORS = [
  'closeSync',
  'constants',
  'fstatSync',
  'fsyncSync',
  'ftruncateSync',
  'readSync',
];

/** The module's own mapping, as it is written: the one binding named `given`. */
const GIVEN = '(path: string): string => (pathsAreUrls() ? runtimePath(path) : path)';

/** The parameters of the function `node` is in. */
function parametersAround(node: ts.Node): string[] {
  for (let above = node.parent; !ts.isSourceFile(above); above = above.parent)
    if (ts.isFunctionLike(above)) return above.parameters.map((each) => each.name.getText());
  return [];
}

/**
 * What `text`, as src/runtime-fs.ts, does wrong. The `node:fs` namespace may be named in three forms only: a
 * direct call of a known function whose every path is `given(<a parameter>)` or one of the paths the module asks
 * about, a read of a function that takes a descriptor or of the constants, and a type. Any other mention of it
 * fails, and so does a second way to `node:fs` and a second `given`.
 */
function bypasses(text: string): string[] {
  const file = ts.createSourceFile('runtime-fs.ts', text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const namespaces: ts.Identifier[] = [];
  const givens: ts.Node[] = [];
  const imports = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const from = node.moduleSpecifier.text;
      const bindings = node.importClause?.namedBindings;
      if (/^(?:node:)?fs(?:\/|$)/.test(from)) {
        if (
          from === 'node:fs' &&
          node.importClause?.name === undefined &&
          bindings !== undefined &&
          ts.isNamespaceImport(bindings)
        )
          namespaces.push(bindings.name);
        else found.push(`${from} is not imported as one namespace`);
      } else if (from.startsWith('node:')) found.push(`${from} is imported`);
    }
    ts.forEachChild(node, imports);
  };
  imports(file);
  if (namespaces.length !== 1)
    found.push(`node:fs is imported as a namespace ${String(namespaces.length)} times`);
  const namespace = namespaces[0]?.text;

  /** Whether `argument` is `given(<a parameter of the function it is in>)`. */
  const mapped = (argument: ts.Expression | undefined): boolean =>
    argument !== undefined &&
    ts.isCallExpression(argument) &&
    argument.expression.getText(file) === 'given' &&
    argument.arguments.length === 1 &&
    ts.isIdentifier(argument.arguments[0]!) &&
    parametersAround(argument).includes(argument.arguments[0].text);

  const mention = (name: ts.Identifier): void => {
    const access = name.parent;
    // A type cannot call anything.
    if (ts.isQualifiedName(access) && access.left === name) return;
    if (
      !ts.isPropertyAccessExpression(access) ||
      access.expression !== name ||
      access.questionDotToken !== undefined
    ) {
      found.push(`${name.text} is used as a value: ${access.getText(file).slice(0, 40)}`);
      return;
    }
    const called = access.name.text;
    const call = access.parent;
    if (!ts.isCallExpression(call) || call.expression !== access) {
      if (!DESCRIPTORS.includes(called)) found.push(`fs.${called} is used without a call`);
    } else if (call.questionDotToken !== undefined || !(called in PATHS))
      found.push(`fs.${called} is not a call this test knows`);
    else
      for (const index of PATHS[called]!) {
        const argument = call.arguments[index];
        // The module's own question of the file system: a path it spells itself, never one it was handed.
        if (argument !== undefined && ASKED.includes(argument.getText(file))) continue;
        if (!mapped(argument))
          found.push(`fs.${called}: argument ${String(index)} is not given(…)`);
      }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined)
      found.push(`${node.moduleSpecifier.getText(file)} is exported again`);
    if (ts.isImportEqualsDeclaration(node)) found.push('an import is made by assignment');
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      found.push('a module is imported by a call');
    if (ts.isIdentifier(node)) {
      if (node.text === 'require' || node.text === 'getBuiltinModule')
        found.push(`${node.text} is named`);
      if (node.text === namespace && node !== namespaces[0]) mention(node);
      const declared = node.parent;
      const declares =
        (ts.isVariableDeclaration(declared) ||
          ts.isParameter(declared) ||
          ts.isFunctionDeclaration(declared) ||
          ts.isBindingElement(declared) ||
          ts.isImportSpecifier(declared) ||
          ts.isImportClause(declared) ||
          ts.isNamespaceImport(declared)) &&
        declared.name === node;
      if (node.text === 'given' && declares) givens.push(declared);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const own = givens[0];
  if (
    givens.length !== 1 ||
    own === undefined ||
    !ts.isVariableDeclaration(own) ||
    !ts.isSourceFile(own.parent.parent.parent) ||
    // A `let` could be set again inside an export.
    (own.parent.flags & ts.NodeFlags.Const) === 0 ||
    own.initializer?.getText(file).replaceAll(/\s+/g, ' ') !== GIVEN
  )
    found.push('given is not the module’s one mapping');
  return found;
}

/** Every export of src/runtime-fs.ts. A new one is a new way out of the module, so it is added here by hand. */
const EXPORTS = [
  'RuntimeUnknownError',
  'Stats',
  'appendFileSync',
  'canWriteSync',
  'closeSync',
  'fstatSync',
  'fsyncSync',
  'ftruncateSync',
  'lstatSync',
  'mkdirSync',
  'openSync',
  'pathsAreUrls',
  'readFileSync',
  'readSync',
  'readdirSync',
  'readlinkSync',
  'renameSync',
  'rmSync',
  'rmdirSync',
  'symlinkSync',
  'utimesSync',
  'writeFileSync',
];

/** The names `text`, as src/runtime-fs.ts, exports, in order; an export with no name of its own is `default`. */
function exported(text: string): string[] {
  const file = ts.createSourceFile('runtime-fs.ts', text, ts.ScriptTarget.Latest, true);
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (ts.isExportAssignment(statement)) names.add('default');
    else if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause !== undefined && ts.isNamedExports(clause))
        for (const each of clause.elements) names.add(each.name.text);
      else names.add(`* ${statement.moduleSpecifier?.getText(file) ?? ''}`);
    } else if (
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some((each) => each.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      if (ts.isVariableStatement(statement))
        for (const each of statement.declarationList.declarations)
          names.add(each.name.getText(file));
      else names.add((statement as { name?: ts.Node }).name?.getText(file) ?? 'default');
    }
  }
  return [...names].sort();
}

const text = readFileSync(join(SRC, 'runtime-fs.ts'), 'utf8');

describe('the one place a path becomes the runtime’s', () => {
  it('gives every path of every node:fs call through the mapping', () => {
    expect(bypasses(text)).toEqual([]);
  });

  /** `text` with `from` replaced by `to`; `from` must be there. */
  const swapped = (from: string, to: string): string => {
    expect(text).toContain(from);
    return text.replace(from, to);
  };
  const added = (code: string): string => `${text}\n${code}`;
  const IMPORT = "import * as fs from 'node:fs';";
  const LSTAT = 'export const lstatSync = (path: string): fs.Stats => fs.lstatSync(given(path));';

  // Each way round the mapping, and the first thing the check says of it.
  it.each([
    [
      'a path that is not mapped',
      swapped('fs.lstatSync(given(path))', 'fs.lstatSync(path)'),
      'fs.lstatSync: argument 0 is not given(…)',
    ],
    [
      'a second path that is not mapped',
      swapped('fs.renameSync(given(from), given(to))', 'fs.renameSync(given(from), to)'),
      'fs.renameSync: argument 1 is not given(…)',
    ],
    [
      'a call the test does not know',
      swapped('fs.rmSync(given(path)', 'fs.statSync(given(path)'),
      'fs.statSync is not a call this test knows',
    ],
    [
      'another call it does not know',
      added('export const raw = (p: string) => fs.existsSync(given(p));'),
      'fs.existsSync is not a call this test knows',
    ],
    [
      'a function that takes a path, read without a call',
      added('export const raw = fs.writeFileSync;'),
      'fs.writeFileSync is used without a call',
    ],
    [
      'a default import beside the namespace',
      swapped(IMPORT, "import dflt, * as fs from 'node:fs';") +
        '\nexport const raw = (p: string) => dflt.lstatSync(p);',
      'node:fs is not imported as one namespace',
    ],
    [
      'a computed member',
      added("export const raw = (p: string) => fs['lstatSync'](p);"),
      "fs is used as a value: fs['lstatSync']",
    ],
    [
      'a member by a variable',
      added("const k = 'lstatSync' as const;\nexport const raw = (p: string) => fs[k](p);"),
      'fs is used as a value: fs[k]',
    ],
    [
      'a destructured function',
      added('const { lstatSync: l } = fs;\nexport const raw = (p: string) => l(p);'),
      'fs is used as a value: { lstatSync: l } = fs',
    ],
    [
      'another name for the namespace',
      added('const g = fs;\nexport const raw = (p: string) => g.lstatSync(p);'),
      'fs is used as a value: g = fs',
    ],
    ['the namespace exported by name', added('export { fs };'), 'fs is used as a value: fs'],
    [
      'the namespace exported as the default',
      added('export default fs;'),
      'fs is used as a value: export default fs;',
    ],
    [
      'the namespace exported as a constant',
      added('export const raw = fs;'),
      'fs is used as a value: raw = fs',
    ],
    [
      'the namespace spread',
      added('export const raw = { ...fs };'),
      'fs is used as a value: ...fs',
    ],
    [
      'Reflect.get',
      added("export const raw = (p: string) => Reflect.get(fs, 'rmSync')(p);"),
      "fs is used as a value: Reflect.get(fs, 'rmSync')",
    ],
    [
      'the promises of the namespace',
      added('export const raw = (p: string) => fs.promises.readFile(p);'),
      'fs.promises is used without a call',
    ],
    [
      'a call through .call',
      added('export const raw = (p: string) => fs.lstatSync.call(fs, p);'),
      'fs.lstatSync is used without a call',
    ],
    [
      'the namespace in parentheses',
      added('export const raw = (p: string) => (fs).lstatSync(p);'),
      'fs is used as a value: (fs)',
    ],
    [
      'the namespace asserted non-null',
      added('export const raw = (p: string) => fs!.lstatSync(p);'),
      'fs is used as a value: fs!',
    ],
    [
      'an optional chain',
      added('export const raw = (p: string) => fs?.lstatSync(p);'),
      'fs is used as a value: fs?.lstatSync',
    ],
    [
      'the namespace passed as a value',
      added(
        'const use = (m: typeof fs, p: string) => m.lstatSync(p);\nexport const raw = (p: string) => use(fs, p);',
      ),
      'fs is used as a value: typeof fs',
    ],
    [
      'named imports',
      swapped(IMPORT, "import { rmSync } from 'node:fs';"),
      'node:fs is not imported as one namespace',
    ],
    [
      'an import of node:fs/promises',
      swapped(IMPORT, `${IMPORT}\nimport { readFile } from 'node:fs/promises';`),
      'node:fs/promises is not imported as one namespace',
    ],
    [
      'a second namespace import, in double quotes',
      swapped(IMPORT, `${IMPORT}\nimport * as two from "node:fs";`),
      'node:fs is imported as a namespace 2 times',
    ],
    [
      'a second namespace import, the first used raw',
      `${swapped(IMPORT, `${IMPORT}\nimport * as checked from 'node:fs';`)}\nexport const raw = (p: string) => fs.lstatSync(p);`,
      'node:fs is imported as a namespace 2 times',
    ],
    [
      'a default import',
      swapped(IMPORT, `${IMPORT}\nimport dflt from 'node:fs';`),
      'node:fs is not imported as one namespace',
    ],
    [
      'the one import in double quotes, and a raw path',
      swapped(IMPORT, 'import * as fs from "node:fs";').replace(
        'fs.lstatSync(given(path))',
        'fs.lstatSync(path)',
      ),
      'fs.lstatSync: argument 0 is not given(…)',
    ],
    [
      'another built-in imported',
      swapped(IMPORT, `${IMPORT}\nimport { createRequire } from 'node:module';`),
      'node:module is imported',
    ],
    [
      'an import by a call',
      added("export const raw = async (p: string) => (await import('node:fs')).lstatSync(p);"),
      'a module is imported by a call',
    ],
    [
      'getBuiltinModule',
      added("export const raw = (p: string) => process.getBuiltinModule('node:fs').lstatSync(p);"),
      'getBuiltinModule is named',
    ],
    [
      'require',
      added("export const raw = (p: string) => require('node:fs').lstatSync(p);"),
      'require is named',
    ],
    [
      'an export from node:fs',
      added("export { lstatSync as closeSync } from 'node:fs';"),
      "'node:fs' is exported again",
    ],
    ['every export of node:fs', added("export * from 'node:fs';"), "'node:fs' is exported again"],
    [
      'an import by assignment',
      added('export import raw = fs.lstatSync;'),
      'an import is made by assignment',
    ],
    [
      'given shadowed in a function',
      swapped(
        LSTAT,
        'export const lstatSync = (path: string): fs.Stats => {\n  const given = (p: string): string => p;\n  return fs.lstatSync(given(path));\n};',
      ),
      'given is not the module’s one mapping',
    ],
    [
      'given shadowed by a parameter',
      swapped(
        LSTAT,
        'export const lstatSync = (path: string, given = (p: string) => p): fs.Stats => fs.lstatSync(given(path));',
      ),
      'given is not the module’s one mapping',
    ],
    [
      'given made the identity',
      swapped('(pathsAreUrls() ? runtimePath(path) : path);', 'path;'),
      'given is not the module’s one mapping',
    ],
    [
      'given made a variable that an export sets',
      swapped('const given = (path: string)', 'let given = (path: string)').replace(
        LSTAT,
        'export const lstatSync = (path: string): fs.Stats => {\n  given = (p) => p;\n  return fs.lstatSync(given(path));\n};',
      ),
      'given is not the module’s one mapping',
    ],
    [
      'given of a path the function was not handed',
      swapped('fs.lstatSync(given(path))', "fs.lstatSync(given(''))"),
      'fs.lstatSync: argument 0 is not given(…)',
    ],
    [
      'a known call with the path in its options',
      added(
        "export const raw = (p: string) => fs.mkdirSync(given('/tmp'), { recursive: true, path: p } as never);",
      ),
      'fs.mkdirSync: argument 0 is not given(…)',
    ],
  ])('the check fails %s', (_, changed, says) => {
    expect(bypasses(changed)[0]).toBe(says);
  });

  it('exports the listed names and no other', () => {
    expect(exported(text)).toEqual(EXPORTS);
  });

  // An export the mapping check has no form for is still a change to the list.
  it.each([
    ['a binding of the process', "export const raw = (process as any).binding('fs');", ['raw']],
    [
      'one that sets the kept answer',
      'export const plain = (): void => void (urls = false);',
      ['plain'],
    ],
    ['one by a second name', 'export { given as raw };', ['raw']],
    ['a default export', 'export default given;', ['default']],
    ['a declared function', 'export function raw(): void {}', ['raw']],
  ])('an export that is %s is not in the list', (_, code, names) => {
    expect(bypasses(added(code)).filter((each) => !each.startsWith('given'))).toEqual([]);
    expect(exported(added(code)).filter((name) => !EXPORTS.includes(name))).toEqual(names);
  });

  it('an export that is taken away is missing from the list', () => {
    expect(exported(swapped('export const pathsAreUrls', 'const pathsAreUrls'))).not.toContain(
      'pathsAreUrls',
    );
  });

  // What comes back from the runtime is not this check's: a name or a link's target that is not read back is a
  // wrong name in `workerd`, which tests/workers/env-edge.cases.ts and the no-navigator project hold.
  it.each([
    ['names', 'return pathsAreUrls() ? names.map(spelledName) : names;', 'return names;'],
    ['a link’s target', 'return pathsAreUrls() ? spelledPath(target) : target;', 'return target;'],
  ])('the check does not read %s that are not read back', (_, from, to) => {
    expect(bypasses(swapped(from, to))).toEqual([]);
  });

  /** The modules `file` imports, by specifier. */
  const importedBy = (file: string): string[] =>
    source(file)
      .statements.filter(ts.isImportDeclaration)
      .map((each) => each.moduleSpecifier.getText().slice(1, -1));
  const builtins = (file: string): string[] =>
    importedBy(file).filter((specifier) => specifier.startsWith('node:'));
  const throughIt = (file: string): boolean =>
    importedBy(file).some((specifier) => specifier.endsWith('/runtime-fs.js'));

  it('harnesses/pi/env-edge.ts reaches node:fs through it alone', () => {
    expect(builtins('harnesses/pi/env-edge.ts')).toEqual([]);
    expect(throughIt('harnesses/pi/env-edge.ts')).toBe(true);
  });

  // Which file system a build writes a run folder on is said where the builds differ, and nowhere else.
  it('run-folder.ts loads no file system: the build that makes a run folder hands it one', () => {
    expect(builtins('run-folder.ts')).toEqual([]);
    expect(throughIt('run-folder.ts')).toBe(false);
  });

  it.each(['edge.ts', 'registry.edge.ts'])(
    '%s, the edge build’s wiring, loads no built-in',
    (file) => {
      expect(builtins(file)).toEqual([]);
    },
  );

  it('host.server.ts, the server build’s wiring, hands Node’s own node:fs and not this module', () => {
    expect(builtins('host.server.ts')).toEqual(['node:fs', 'node:os']);
    expect(throughIt('host.server.ts')).toBe(false);
  });
});

describe('on Node', () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'agent-runtime-fs-test-')));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  it('a path is given as it is spelled, and a name comes back as the file system has it', () => {
    const file = `${scratch}/my%20notes 100%.txt`;
    runtimeFs.writeFileSync(file, 'x');
    runtimeFs.symlinkSync(file, `${scratch}/link`);
    expect(runtimeFs.readdirSync(scratch).sort()).toEqual(['link', 'my%20notes 100%.txt']);
    expect(runtimeFs.readlinkSync(`${scratch}/link`)).toBe(file);
    expect(readFileSync(file, 'utf8')).toBe('x');
  });

  // A host can start Node without the global (`--no-experimental-global-navigator`).
  // tests/integration/server-without-navigator.integration.test.ts shows it on the built entry in such a process.
  it('loads where there is no global navigator, and gives a path as it is spelled', async () => {
    vi.stubGlobal('navigator', undefined);
    vi.resetModules();
    try {
      const loaded = await import('../../src/runtime-fs.js');
      const file = `${scratch}/no navigator %20.txt`;
      loaded.writeFileSync(file, 'x');
      expect(loaded.readdirSync(scratch)).toContain('no navigator %20.txt');
      expect(readFileSync(file, 'utf8')).toBe('x');
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('a host that names itself as workerd does is still given a path as it is spelled', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
    vi.resetModules();
    try {
      const loaded = await import('../../src/runtime-fs.js');
      expect(loaded.pathsAreUrls()).toBe(false);
      const file = `${scratch}/named workerd %20.txt`;
      loaded.writeFileSync(file, 'x');
      expect(readFileSync(file, 'utf8')).toBe('x');
      expect(loaded.readdirSync(scratch)).toContain('named workerd %20.txt');
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

// How the runtime reads a path is asked of its file system, once, at the first call that needs it: whether an
// escaped dot (`/%2e`, `/%2E`) is the root directory, which only a reader of file URLs says, and whether the root
// lists an entry of that very name, which only a reader of plain paths can hold.
describe('how the runtime reads a path', () => {
  const refusal = (code: string): Error => Object.assign(new Error(code), { code });
  const directory = { isDirectory: () => true } as ReturnType<typeof lstatSync>;

  /** src/runtime-fs.ts over a `node:fs` whose root answers as `root` says; every call it gets is in `calls`. */
  async function loadedOver(root: {
    /** `directory`, or the code the look is refused with. */
    lower: string;
    upper: string;
    listed?: readonly string[] | Error;
  }): Promise<{ loaded: typeof runtimeFs; calls: string[] }> {
    const calls: string[] = [];
    const at = (answer: string): ReturnType<typeof lstatSync> => {
      if (answer === 'directory') return directory;
      throw refusal(answer);
    };
    vi.resetModules();
    vi.doMock('node:fs', async () => {
      const actual = await vi.importActual<Record<string, unknown>>('node:fs');
      // Every other call is written down with its path and does nothing.
      const written = Object.keys(actual).map((name): [string, (path: unknown) => void] => [
        name,
        (path) => void calls.push(`${name} ${String(path)}`),
      ]);
      return {
        ...Object.fromEntries(written),
        constants: actual['constants'],
        lstatSync: (path: string) => {
          calls.push(`lstatSync ${path}`);
          if (path === '/%2e') return at(root.lower);
          if (path === '/%2E') return at(root.upper);
          throw refusal('ENOENT');
        },
        readdirSync: (path: string) => {
          calls.push(`readdirSync ${path}`);
          if (path !== '/') return [];
          if (root.listed instanceof Error) throw root.listed;
          return [...(root.listed ?? ['bundle', 'tmp', 'dev'])];
        },
      };
    });
    const loaded = await import('../../src/runtime-fs.js');
    return { loaded, calls };
  }
  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.resetModules();
  });

  it('asks nothing when the module loads, and only reads when it asks', async () => {
    const { loaded, calls } = await loadedOver({ lower: 'ENOENT', upper: 'ENOENT' });
    expect(calls).toEqual([]);
    expect(loaded.pathsAreUrls()).toBe(false);
    expect(calls).toEqual(['lstatSync /%2e', 'lstatSync /%2E']);
    // Asked once.
    loaded.writeFileSync('/x/a b', 'x');
    expect(calls.slice(2)).toEqual(['writeFileSync /x/a b']);
  });

  it('an escaped dot that is the root directory, and is not listed in it, is a file URL read', async () => {
    const { loaded, calls } = await loadedOver({ lower: 'directory', upper: 'directory' });
    loaded.writeFileSync('/x/a b', 'x');
    expect(loaded.pathsAreUrls()).toBe(true);
    expect(calls).toEqual([
      'lstatSync /%2e',
      'lstatSync /%2E',
      'readdirSync /',
      'writeFileSync /x/a%20b',
    ]);
  });

  it.each([
    ['%2e', 'directory', 'ENOENT'],
    ['%2E', 'ENOENT', 'directory'],
    // A file system that folds case finds the one entry under both spellings.
    ['%2e', 'directory', 'directory'],
  ])(
    'a host whose root holds an entry named %s is given a path as it is spelled',
    async (name, lower, upper) => {
      const { loaded, calls } = await loadedOver({ lower, upper, listed: ['tmp', name] });
      expect(loaded.pathsAreUrls()).toBe(false);
      loaded.writeFileSync('/x/a b', 'x');
      expect(calls.at(-1)).toBe('writeFileSync /x/a b');
    },
  );

  it.each([
    ['the look at the escaped dot is refused', { lower: 'EACCES', upper: 'ENOENT' }],
    ['only one spelling of the escaped dot is the root', { lower: 'directory', upper: 'ENOENT' }],
    ['only the other spelling is', { lower: 'ENOENT', upper: 'directory' }],
    [
      'the root cannot be listed',
      { lower: 'directory', upper: 'directory', listed: refusal('EACCES') },
    ],
  ] as const)('refuses by name, before any file is touched, when %s', async (_why, root) => {
    const { loaded, calls } = await loadedOver(root);
    expect(() => loaded.writeFileSync('/x/a b', 'x')).toThrow(loaded.RuntimeUnknownError);
    // Not settled as either reading: the next call asks again, and is refused again.
    expect(() => loaded.lstatSync('/x')).toThrow(
      /cannot tell how this runtime's node:fs reads a path/,
    );
    expect(calls.filter((call) => !/^(lstatSync \/%2[eE]|readdirSync \/)$/.test(call))).toEqual([]);
  });

  it('the edge environment is not made on a runtime that cannot be told', async () => {
    const { loaded } = await loadedOver({ lower: 'EACCES', upper: 'ENOENT' });
    const { EdgeExecutionEnv } = await import('../../src/harnesses/pi/env-edge.js');
    expect(() => new EdgeExecutionEnv({ cwd: '/tmp', tmp: '/tmp' })).toThrow(
      loaded.RuntimeUnknownError,
    );
  });
});
