// The one place a path becomes the runtime's (src/runtime-fs.ts): every `node:fs` call of the edge build's own
// files is made there, and every path it is handed goes through the mapping of src/runtime-names.ts first. This
// reads the source to show that no call goes round it; tests/boundary/edge-node-builtins.unit.test.ts shows, on
// the bundle, which files load `node:fs` at all.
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

/** What `text`, as src/runtime-fs.ts, does wrong: a `node:fs` call whose path is not mapped, or one not known. */
function bypasses(text: string): string[] {
  const file = ts.createSourceFile('runtime-fs.ts', text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  let namespace: string | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier.getText(file) === "'node:fs'") {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) namespace = bindings.name.text;
      else found.push('node:fs is not imported as one namespace');
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined)
      found.push(`${node.moduleSpecifier.getText(file)} is exported again`);
    if (ts.isPropertyAccessExpression(node) && node.expression.getText(file) === namespace) {
      const name = node.name.text;
      const call = node.parent;
      if (!ts.isCallExpression(call) || call.expression !== node) {
        if (!DESCRIPTORS.includes(name)) found.push(`fs.${name} is used without a call`);
      } else if (!(name in PATHS)) found.push(`fs.${name} is not a call this test knows`);
      else
        for (const index of PATHS[name]!) {
          const argument = call.arguments[index];
          const mapped =
            argument !== undefined &&
            ts.isCallExpression(argument) &&
            argument.expression.getText(file) === 'given' &&
            argument.arguments.length === 1;
          // The module's own question of the file system: a path it spells itself, never one it was handed.
          if (argument !== undefined && ASKED.includes(argument.getText(file))) continue;
          if (!mapped) found.push(`fs.${name}: argument ${String(index)} is not given(…)`);
        }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (namespace === undefined) found.push('node:fs is not imported');
  return found;
}

const text = readFileSync(join(SRC, 'runtime-fs.ts'), 'utf8');

describe('the one place a path becomes the runtime’s', () => {
  it('gives every path of every node:fs call through the mapping', () => {
    expect(bypasses(text)).toEqual([]);
  });

  it('the check fails a call that goes round the mapping, in each form', () => {
    const swapped = (from: string, to: string): string[] => {
      expect(text).toContain(from);
      return bypasses(text.replace(from, to));
    };
    expect(swapped('fs.lstatSync(given(path))', 'fs.lstatSync(path)')).toEqual([
      'fs.lstatSync: argument 0 is not given(…)',
    ]);
    expect(
      swapped('fs.renameSync(given(from), given(to))', 'fs.renameSync(given(from), to)'),
    ).toEqual(['fs.renameSync: argument 1 is not given(…)']);
    expect(swapped('fs.rmSync(given(path)', 'fs.statSync(given(path)')).toEqual([
      'fs.statSync is not a call this test knows',
    ]);
    expect(bypasses(`${text}\nexport const raw = fs.writeFileSync;`)).toEqual([
      'fs.writeFileSync is used without a call',
    ]);
    expect(bypasses(`${text}\nexport { lstatSync as closeSync } from 'node:fs';`)).toEqual([
      "'node:fs' is exported again",
    ]);
    expect(
      bypasses(text.replace("import * as fs from 'node:fs'", "import { rmSync } from 'node:fs'")),
    ).toContain('node:fs is not imported as one namespace');
  });

  it.each(['harnesses/pi/env-edge.ts', 'run-folder.ts'])(
    '%s reaches node:fs through it alone',
    (file) => {
      const imports = source(file).statements.filter(ts.isImportDeclaration);
      const from = imports.map((each) => each.moduleSpecifier.getText().slice(1, -1));
      expect(from.filter((specifier) => specifier.startsWith('node:'))).toEqual([]);
      expect(from.some((specifier) => specifier.endsWith('/runtime-fs.js'))).toBe(true);
    },
  );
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
