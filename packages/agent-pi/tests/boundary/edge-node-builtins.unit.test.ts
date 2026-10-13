// The edge build's Node built-ins (`portfolio/rules/packages/shared-packages.md` §1): a runtime library may load one
// in its edge build only when `workerd`'s `nodejs_compat` provides it and a boundary test names the load, its
// importer and its reason. This is that test, for the core's edge build and this package's together: the bundle of a
// Worker importing both (tests/boundary/fixtures/edge-worker.ts) holds exactly the loads of `ALLOWLIST`, and no
// server-only module; `edge-scan.ts` says what counts as a load.
import { beforeAll, describe, expect, it } from 'vitest';

import { failuresOf, scanEntry, scanText, type Row, type Scan } from './edge-scan.js';

/**
 * Every module reachable from a Worker's imports of the two packages that loads a Node built-in. `nodejs_compat` provides each built-in
 * named here (`node:fs`, `node:fs/promises`, `node:os`, `node:util`); one it does not provide may not be added.
 */
const ALLOWLIST: readonly Row[] = [
  {
    builtins: ['node:util'],
    importer: 'openai/lib/EventStream.mjs',
    reason:
      'the OpenAI SDK’s stream helper looks for `util.types.isProxy`: `openai` `lib/EventStream.mjs` l.66 reads ' +
      '`getBuiltinModule` off `process` and l.71 calls it through `Reflect.apply`, going on without it when absent',
    found: ['getBuiltinModule', 'literal node:util'],
  },
  {
    builtins: ['node:fs/promises', 'node:os'],
    importer: 'pi-ai/dist/auth/context.js',
    reason:
      'Pi’s auth context reads credential files: `pi-ai` `dist/auth/context.js` l.10 imports a specifier it is ' +
      'handed, l.27 `node:fs/promises` and l.30 `node:os`. The adapter resolves its key in code, never from a file',
    found: ['dynamic', 'literal node:fs/promises', 'literal node:os'],
  },
  {
    builtins: ['node:os'],
    importer: 'pi-ai/dist/utils/pi-user-agent.js',
    reason:
      'Pi’s user agent names the OS: `pi-ai` `dist/utils/pi-user-agent.js` l.5 calls ' +
      '`process.getBuiltinModule?.("node:os")` as the module loads. The adapter sends no `user-agent` of Pi’s',
    found: ['getBuiltinModule', 'literal node:os'],
  },
  {
    builtins: ['node:fs'],
    importer: 'pi-ai/dist/utils/provider-env.js',
    reason:
      'a Bun sandbox fallback: `pi-ai` `dist/utils/provider-env.js` l.19 requires `node:fs` inside a function ' +
      'that returns at l.14-16 unless the runtime is Bun. Wrangler’s bundle turns that `require` into an import at ' +
      'the top of the Worker’s script, so `workerd` loads the built-in as the Worker starts, though the edge path ' +
      'never calls the module (tests/unit/pi-provider-env.unit.test.ts)',
    found: ['literal node:fs'],
  },
  {
    builtins: ['node:fs'],
    importer: 'agent/src/runtime-fs.ts',
    reason:
      'the files of both builds: the run folder writes an input file part under `/tmp/agent/<runId>/`, and Pi’s ' +
      'edge environment (`read`, `write`, `edit`) acts on the Worker’s files; each reaches `node:fs` through this ' +
      'file of the core alone (its tests/unit/runtime-fs.unit.test.ts, and tests/unit/pi-env-edge-runtime.unit.test.ts)',
    found: ['literal node:fs'],
  },
];

const FIXTURES = 'tests/boundary/fixtures';

describe('the edge bundle’s Node built-ins', () => {
  let scan: Scan = { loads: [], modules: [] };
  beforeAll(async () => {
    scan = await scanEntry(`${FIXTURES}/edge-worker.ts`);
  }, 60_000);

  it('bundles both packages’ edge entries with Pi’s vendor code: a non-empty module set', () => {
    expect(scan.modules).toContain('agent/src/edge.ts');
    expect(scan.modules).toContain('src/edge.ts');
    expect(scan.modules).toContain('src/env-edge.ts');
    expect(scan.modules).toContain('src/adapter.ts');
    expect(scan.modules).toContain('pi-ai/dist/api/openai-completions.js');
    expect(scan.modules.some((module) => module.startsWith('pi-durable/dist/'))).toBe(true);
  });

  it('holds exactly the allowlist’s loads, each in the module its row names', () => {
    expect(failuresOf(scan, ALLOWLIST)).toEqual([]);
    expect(scan.loads).toEqual([
      { kind: 'literal', specifier: 'node:fs', importer: 'agent/src/runtime-fs.ts' },
      { kind: 'getBuiltinModule', specifier: '', importer: 'openai/lib/EventStream.mjs' },
      { kind: 'literal', specifier: 'node:util', importer: 'openai/lib/EventStream.mjs' },
      { kind: 'dynamic', specifier: '', importer: 'pi-ai/dist/auth/context.js' },
      { kind: 'literal', specifier: 'node:fs/promises', importer: 'pi-ai/dist/auth/context.js' },
      { kind: 'literal', specifier: 'node:os', importer: 'pi-ai/dist/auth/context.js' },
      { kind: 'getBuiltinModule', specifier: '', importer: 'pi-ai/dist/utils/pi-user-agent.js' },
      { kind: 'literal', specifier: 'node:os', importer: 'pi-ai/dist/utils/pi-user-agent.js' },
      { kind: 'literal', specifier: 'node:fs', importer: 'pi-ai/dist/utils/provider-env.js' },
    ]);
  });

  it('names only built-ins nodejs_compat provides', () => {
    const provided = ['node:fs', 'node:fs/promises', 'node:os', 'node:util'];
    expect([...new Set(ALLOWLIST.flatMap((row) => row.builtins))].sort()).toEqual(provided);
  });

  it('holds no server-only module', () => {
    expect(scan.modules.filter((module) => module.endsWith('.server.ts'))).toEqual([]);
    // The Node-bound half of Pi's adapter is one of them.
    expect(scan.modules).not.toContain('src/adapter.server.ts');
  });

  it('fails on a row that matches nothing, and on a row that names a built-in its loads do not', () => {
    const stale: Row = {
      builtins: ['node:zlib'],
      importer: 'pi-ai/dist/gone.js',
      reason: 'none',
      found: ['literal node:zlib'],
    };
    expect(failuresOf(scan, [...ALLOWLIST, stale])).toEqual([
      'stale row: pi-ai/dist/gone.js loads nothing in the bundle',
    ]);
    const wider = ALLOWLIST.map((row) =>
      row.importer === 'agent/src/runtime-fs.ts'
        ? { ...row, builtins: ['node:fs', 'node:path'] }
        : row,
    );
    expect(failuresOf(scan, wider)).toEqual([
      'agent/src/runtime-fs.ts: the row names [node:fs, node:path], its loads name [node:fs]',
    ]);
  });

  it('fails when a module loads other than its row says', () => {
    const fewer = ALLOWLIST.map((row) =>
      row.importer === 'pi-ai/dist/auth/context.js'
        ? { ...row, found: ['literal node:fs/promises', 'literal node:os'] }
        : row,
    );
    expect(failuresOf(scan, fewer)).toEqual([
      'pi-ai/dist/auth/context.js loads [dynamic, literal node:fs/promises, literal node:os], ' +
        'its row says [literal node:fs/promises, literal node:os]',
    ]);
  });
});

describe('the scan fails each fixture, a load with no row', () => {
  const failures = async (fixture: string): Promise<string[]> =>
    failuresOf(await scanEntry(`${FIXTURES}/${fixture}`), ALLOWLIST);

  it('a static import of node:child_process', async () => {
    expect(await failures('edge-child-process.ts')).toEqual([
      'tests/boundary/fixtures/edge-child-process.ts has no row: literal node:child_process',
    ]);
  }, 60_000);

  it('node:os loaded through a variable specifier', async () => {
    expect(await failures('edge-variable-os.ts')).toEqual([
      'tests/boundary/fixtures/edge-variable-os.ts has no row: dynamic',
    ]);
  }, 60_000);

  it('process.getBuiltinModule("node:os")', async () => {
    expect(await failures('edge-getbuiltin-os.ts')).toEqual([
      'tests/boundary/fixtures/edge-getbuiltin-os.ts has no row: getBuiltinModule, literal node:os',
    ]);
  }, 60_000);

  it('an import of the server-only events.jsonl sink, and that module’s own loads', async () => {
    expect(await failures('edge-server-import.ts')).toEqual([
      'agent/src/log.server.ts is a server-only module',
      'agent/src/log.server.ts has no row: literal node:fs, literal node:readline',
    ]);
  }, 60_000);
});

describe('what the scan reads as a load', () => {
  const loads = (body: string): string[] =>
    scanText(`// a.js\n${body}`).loads.map((load) =>
      [load.kind, load.specifier, load.importer].join(' '),
    );

  it('a specifier inside a longer string is not one', () => {
    expect(loads('throw new Error("cannot load node:fs in this runtime");')).toEqual([]);
    expect(loads('const text = `see node:os`; const other = "a node:fs b";')).toEqual([]);
  });

  it('a node: string is one wherever it stands, also in a list handed to something else', () => {
    expect(loads('Reflect.apply(load, process, ["node:util"]);')).toEqual([
      'literal node:util a.js',
    ]);
    expect(loads('const name = `node:zlib`;')).toEqual(['literal node:zlib a.js']);
  });

  it('a bare built-in name is one where it names a module, and a word elsewhere', () => {
    expect(loads('const fs = require("fs"); const p = import("path");')).toEqual([
      'literal fs a.js',
      'literal path a.js',
    ]);
    expect(loads('var os = __require("os");')).toEqual(['literal os a.js']);
    expect(
      loads('formats.set("url", check); Object.getOwnPropertyDescriptor(g, "buffer");'),
    ).toEqual([]);
  });

  it('a hoisted import is its importer’s, by the bundler’s record, and no module’s without one', () => {
    const text = 'import { spawn } from "child_process";\n// a.js\nspawn("x");';
    expect(scanText(text, [['child_process', 'a.js']]).loads).toEqual([
      { kind: 'literal', specifier: 'child_process', importer: 'a.js' },
    ]);
    expect(scanText(text).loads).toEqual([
      { kind: 'literal', specifier: 'child_process', importer: '(no module)' },
    ]);
    expect(scanText('export * from "node:fs";\n// a.js\n').loads).toEqual([
      { kind: 'literal', specifier: 'node:fs', importer: '(no module)' },
    ]);
  });

  it('every reference to getBuiltinModule is one: a call, an optional call, a property name as a string', () => {
    expect(loads('process.getBuiltinModule("node:os");')).toEqual([
      'getBuiltinModule  a.js',
      'literal node:os a.js',
    ]);
    expect(loads('const load = process.getBuiltinModule?.bind(process);')).toEqual([
      'getBuiltinModule  a.js',
    ]);
    expect(loads('Object.getOwnPropertyDescriptor(process, "getBuiltinModule");')).toEqual([
      'getBuiltinModule  a.js',
    ]);
    expect(loads('const { getBuiltinModule } = process;')).toEqual(['getBuiltinModule  a.js']);
  });

  it('an import() or require() of anything but a literal is one', () => {
    expect(loads('const load = (name) => import(name);')).toEqual(['dynamic  a.js']);
    expect(loads('require(prefix + "os"); __require(names[0]); require();')).toEqual([
      'dynamic  a.js',
      'dynamic  a.js',
      'dynamic  a.js',
    ]);
    expect(loads('import("./chunk.js"); require("typebox");')).toEqual([]);
  });

  it('a function that loads what it is handed is a loader: a bare name it is given is a load', () => {
    expect(loads('const load = (name) => import(rewritten(name)); load("os");')).toEqual([
      'dynamic  a.js',
      'literal os a.js',
    ]);
    expect(loads('function load(name) { return require(name); }\nawait load("fs");')).toEqual([
      'dynamic  a.js',
      'literal fs a.js',
    ]);
    // A function that hands its argument on to one is one too, wherever it is declared.
    expect(
      loads(
        'second("path"); function second(name) { return first(name); }\n' +
          'const first = function (name) { return import(name); };',
      ),
    ).toEqual(['literal path a.js', 'dynamic  a.js', 'dynamic  a.js']);
  });

  it('a chain of such functions is followed to its end, however long and in whatever order it is written', () => {
    // Each pass over the text finds one more of the three, the last-declared first.
    expect(
      loads(
        'third("os"); function third(name) { return second(name); }\n' +
          'function second(name) { return first(name); }\n' +
          'const first = (name) => import(name);',
      ),
    ).toEqual(['literal os a.js', 'dynamic  a.js', 'dynamic  a.js', 'dynamic  a.js']);
  });

  it('the loader is the nearest function whose parameter is handed on, not one around it', () => {
    expect(
      loads(
        'function outer(name) { const inner = function (name) { return import(name); };\n' +
          'return inner("fs"); }\nouter("os");',
      ),
    ).toEqual(['dynamic  a.js', 'literal fs a.js']);
  });

  it('a loader in a form the scan does not name still shows: a dynamic load, or the import of node:module', () => {
    const dynamic = ['dynamic  a.js'];
    // The parameter copied first, `arguments`, a loader as a default parameter, a later assignment, a call at once.
    expect(
      loads('const load = (name) => { const copy = name; return import(copy); }; load("os");'),
    ).toEqual(dynamic);
    expect(loads('function load() { return import(arguments[0]); }\nload("os");')).toEqual(dynamic);
    expect(
      loads('const load = (name, via = (each) => import(each)) => via(name); load("os");'),
    ).toEqual(dynamic);
    expect(loads('let load; load = (name) => import(name); load("os");')).toEqual(dynamic);
    expect(loads('((name) => import(name))("os");')).toEqual(dynamic);
    // A loader held as a property.
    expect(loads('const loaders = { node: (name) => import(name) }; loaders.node("os");')).toEqual(
      dynamic,
    );
    // What `createRequire` returns, assigned later, under another name, or taken out of an object.
    const made = ['literal node:module a.js'];
    const imported = 'import { createRequire as make } from "node:module";';
    expect(loads(`${imported} let load; load = make("/"); load("os");`)).toEqual(made);
    expect(loads(`${imported} const load = make("/"); const again = load; again("os");`)).toEqual(
      made,
    );
    expect(loads(`${imported} const { load } = { load: make("/") }; load("os");`)).toEqual(made);
  });

  it('what createRequire returns is a loader, by either name of its module', () => {
    expect(loads('const load = createRequire(import.meta.url); load("child_process");')).toEqual([
      'literal child_process a.js',
    ]);
    expect(loads('var load = module.createRequire("/"); load(name);')).toEqual(['dynamic  a.js']);
    expect(loads('createRequire("/")("os"); createRequire("/")(name);')).toEqual([
      'literal os a.js',
      'dynamic  a.js',
    ]);
  });

  it('a loader passed as an argument, returned from a call or held on `this` shows as a dynamic load', () => {
    const dynamic = ['dynamic  a.js'];
    expect(loads('const use = (via) => via("os"); use((name) => import(name));')).toEqual(dynamic);
    expect(loads('const make = () => (name) => import(name); make()("os");')).toEqual(dynamic);
    expect(
      loads('class Host { load(name) { return import(name); } run() { return this.load("os"); } }'),
    ).toEqual(dynamic);
  });

  it('a member of `process` taken by a computed name can be getBuiltinModule: a dynamic load', () => {
    const dynamic = ['dynamic  a.js'];
    expect(loads('globalThis.process["getBuiltin" + "Module"]("os");')).toEqual(dynamic);
    expect(loads('process[name]("os");')).toEqual(dynamic);
    expect(loads('const load = process?.[`getBuiltin${"Module"}`];')).toEqual(dynamic);
    expect(loads('(process)[name]; (globalThis.process!)[name];')).toEqual([
      ...dynamic,
      ...dynamic,
    ]);
    // A member taken by a name that is written out is that member, and a load only when it is the one.
    expect(loads('process["env"]; globalThis.process["platform"]; process.env[name];')).toEqual([]);
    expect(loads('globalThis.process["getBuiltinModule"]("os");')).toEqual([
      'getBuiltinModule  a.js',
    ]);
    // Another object's member is not one.
    expect(loads('table[name]; processes[name]; this.process.env[name];')).toEqual([]);
  });

  it('a bare name handed to a function that is no loader stays a word', () => {
    expect(loads('const pick = (name) => table[name]; pick("os");')).toEqual([]);
    // Nor is a function that loads a name of its own choosing, whatever it is handed.
    expect(loads('const run = (job) => import(names[0]); run("os"); run(job);')).toEqual([
      'dynamic  a.js',
    ]);
  });

  it('a load before the first module comment belongs to no module, so no row allows it', () => {
    const scan = scanText('process.getBuiltinModule("node:os");');
    expect(failuresOf(scan, [])).toEqual([
      '(no module) has no row: getBuiltinModule, literal node:os',
    ]);
  });
});
