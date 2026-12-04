import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Step 2.8 — the permanent type barrel (contract §2).
 *
 * Every assertion here reads the **built output**, not `src/`: the barrel's job
 * is what `package.json` `exports` points at, and a study in another repository
 * imports `RunConfig` from `dist/index.js` by relative path. A test over the
 * source would pass while `dist/` was empty or emitting the wrong shape.
 */
const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(PACKAGE_ROOT, 'dist');
const TSC = path.join(PACKAGE_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

/**
 * The ten modules `src/index.ts` re-exports with `export *`. Named here
 * rather than derived from the barrel's own source, so the tests below compare
 * the barrel against an independent list — deriving it from `index.js` would
 * make a missing `export *` line invisible.
 */
const BARREL_MODULES = [
  'types',
  'errors',
  'endpoints',
  'env',
  'config',
  'key',
  'cache',
  'output',
  'grades',
  'sheet',
] as const;

/**
 * Modules the package ships and the barrel deliberately does **not**
 * re-export, each with a name that would appear on the front door if it did.
 *
 * They are the four modules that *act* rather than describe: the vendor client,
 * the runner that statically imports it, the `bin` entry point that statically
 * imports both, and Phase 5's git helpers. The assertion below is the policy
 * stated as a test, so a later `export *` line has to argue with a failing case
 * rather than with a comment.
 *
 * **`git.ts` was missing from this list while `index.ts` already excluded it in
 * prose**, which is the exact hole the list exists to close: `export * from
 * './git.js'` would have passed silently and put `keep`, `drop` and `log` on the
 * package's front door — a commit writer and a working-tree discarder, reachable
 * from a study's `import type { RunConfig }`.
 */
const EXCLUDED_MODULE_NAMES = [
  // fal.ts — the one module that talks to a vendor.
  'createFalProvider',
  // run.ts — the thing that spends money; reaches ./fal.js statically.
  'run',
  // cli.ts — a process entry point with a shebang and a top-level entry guard.
  'main',
  // git.ts — `keep` commits and `drop` discards working-tree state, both
  // against a live product repository. Named rather than `assertGitLfs` because
  // this is the one a mistaken `export *` would put nearest to a config author's
  // hand, and because a barrel module that ever exported `keep` itself would
  // fail here rather than shadow the helper.
  'keep',
] as const;

/**
 * Modules the barrel reaches transitively but does not re-export — shared
 * internals, deliberately absent from the package's public surface.
 *
 * They are listed separately rather than folded into {@link BARREL_MODULES}
 * because the two lists carry different properties: a name leaving
 * `BARREL_MODULES` is a break in the package's front door, whereas one here is
 * an implementation detail. The import-graph assertion below accepts their
 * union, since what it guards is that no **bare** specifier — a transpiler, a
 * vendor client — reaches a consumer through a type-only import. A local
 * module cannot do that whichever list it sits in.
 */
const INTERNAL_MODULES = ['blind', 'internal'] as const;

/**
 * Every runtime name each of `files` exports, in file order, read in a fresh
 * **child node process**.
 *
 * Not an in-process `import()`: vitest transforms the module rather than
 * handing it to node's loader, and its `export *` semantics differ from
 * node's — an ambiguous name survives under vitest and is dropped by node. A
 * consumer of this package runs under node, so the assertion must too, and the
 * negative control below is what proves the difference is not academic.
 */
function runtimeExportNames(files: readonly string[]): string[][] {
  const urls = files.map((file) => pathToFileURL(file).href);
  const script = `
const urls = ${JSON.stringify(urls)};
Promise.all(urls.map((url) => import(url))).then((namespaces) => {
  process.stdout.write(JSON.stringify(namespaces.map((ns) => Object.keys(ns).sort())));
});
`;
  const output = execFileSync(process.execPath, ['-e', script], {
    cwd: PACKAGE_ROOT,
    stdio: 'pipe',
  }).toString();

  return JSON.parse(output) as string[][];
}

/**
 * Every name a built `.d.ts` declares as an export — types included, which the
 * runtime namespace cannot show. Read through the TypeScript checker over the
 * built declarations, so `export *` is resolved the way a consumer's `tsc`
 * resolves it.
 */
function declaredExportNames(): Map<string, string[]> {
  const files = ['index', ...BARREL_MODULES].map((module) => path.join(DIST, `${module}.d.ts`));
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
  });
  const checker = program.getTypeChecker();

  const byModule = new Map<string, string[]>();
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (source === undefined) throw new Error(`no built declarations at ${file}`);
    const symbol = checker.getSymbolAtLocation(source);
    if (symbol === undefined) throw new Error(`${file} is not a module`);
    byModule.set(
      path.basename(file, '.d.ts'),
      checker
        .getExportsOfModule(symbol)
        .map((exported) => exported.name)
        .sort(),
    );
  }

  return byModule;
}

/**
 * Every specifier a **real** import of `entry` resolves, collected with
 * `module.registerHooks` in a fresh child process.
 *
 * A child process rather than an in-process hook: vitest has already imported
 * the barrel by the time these run, so a second import would resolve nothing
 * and the probe would report an empty graph as a pass. The hook sees what the
 * loader actually asks for, which is why it catches the two forms a regex over
 * `… from '…'` cannot — a side-effect `import 'pkg'` and a top-level
 * `await import('pkg')`. A resolution failure is not an error here: the
 * specifier is recorded before it is resolved, which is what makes the
 * negative control below possible.
 */
function resolvedSpecifiers(entry: string): string[] {
  const probe = `
const { registerHooks } = require('node:module');
const seen = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    seen.push(specifier);
    return nextResolve(specifier, context);
  },
});
const report = () => { process.stdout.write(JSON.stringify(seen)); };
import(${JSON.stringify(pathToFileURL(entry).href)}).then(report, report);
`;
  const output = execFileSync(process.execPath, ['-e', probe], {
    cwd: PACKAGE_ROOT,
    stdio: 'pipe',
  }).toString();

  // The entry itself arrives as the `file:` URL the probe passed in; every
  // other specifier is one the graph asked for.
  return (JSON.parse(output) as string[]).filter((specifier) => !specifier.startsWith('file:'));
}

/**
 * `quality:local` is `lint:tsc && build && test`, so `dist/` is present by the
 * time these run. A bare `pnpm test` has no such ordering, so the suite builds
 * once itself when the barrel's output is missing — `tsc` is offline, so this
 * costs a compile and never a network call.
 */
function ensureBuilt(): void {
  if (existsSync(path.join(DIST, 'index.js')) && existsSync(path.join(DIST, 'index.d.ts'))) return;
  execFileSync(process.execPath, [TSC], { cwd: PACKAGE_ROOT, stdio: 'pipe' });
}

/** Type-checks one directory's `run.config.ts` in isolation; returns tsc's output, or null when it accepted the file. */
function typeCheck(studyDir: string): string | null {
  try {
    execFileSync(
      process.execPath,
      [
        TSC,
        '--noEmit',
        '--strict',
        '--target',
        'es2022',
        '--module',
        'nodenext',
        '--moduleResolution',
        'nodenext',
        path.join(studyDir, 'run.config.ts'),
      ],
      { cwd: studyDir, stdio: 'pipe' },
    );
    return null;
  } catch (error) {
    const failure = error as { stdout?: Buffer; stderr?: Buffer };
    return `${failure.stdout?.toString() ?? ''}${failure.stderr?.toString() ?? ''}`;
  }
}

describe('the built type barrel', () => {
  beforeAll(() => {
    ensureBuilt();
  }, 180_000);

  it('emits dist/index.d.ts and dist/index.js', () => {
    expect(existsSync(path.join(DIST, 'index.d.ts'))).toBe(true);
    expect(existsSync(path.join(DIST, 'index.js'))).toBe(true);
  });

  it('exports the role enum from dist/index.js as a runtime value', async () => {
    const barrel = (await import(pathToFileURL(path.join(DIST, 'index.js')).href)) as {
      REFERENCE_ROLES?: readonly string[];
    };

    expect(barrel.REFERENCE_ROLES).toEqual(['sheet', 'photo', 'plate', 'support', 'layout-guide']);
  });

  /**
   * Step 2.8 replaced Phase 1's *named* re-exports with `export *`, and
   * an **ambiguous** name is silently dropped by the runtime — no error, no
   * warning, and the name simply stops being on the package's front door. Only
   * `RunConfig` is protected by the sibling-checkout `tsc` test below; the
   * other names are not. Comparing the barrel's export-name set against the
   * union of the ten modules' is what makes a drop a test failure.
   */
  it('re-exports every runtime name the ten modules declare', () => {
    const [barrelNames, ...moduleNames] = runtimeExportNames([
      path.join(DIST, 'index.js'),
      ...BARREL_MODULES.map((module) => path.join(DIST, `${module}.js`)),
    ]);
    const barrel = new Set(barrelNames);

    const union = new Set<string>();
    for (const names of moduleNames) for (const name of names) union.add(name);

    expect(union.size).toBeGreaterThan(0);
    expect([...union].filter((name) => !barrel.has(name)).sort()).toStrictEqual([]);
    expect([...barrel].filter((name) => !union.has(name)).sort()).toStrictEqual([]);
  });

  /**
   * The guard on the guard: the same comparison, run over a barrel that really
   * does drop a name, must report it. Two modules exporting `X` is the exact
   * shape a future module adding a colliding name would take, and the runtime
   * answers with `['A_ONLY', 'B_ONLY']` — `X` gone, silently.
   */
  it('detects a dropped name — an ambiguous export * is absent from the barrel', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'media-lab-ambiguous-'));
    try {
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
      writeFileSync(path.join(dir, 'a.js'), 'export const X = 1;\nexport const A_ONLY = 1;\n', 'utf8');
      writeFileSync(path.join(dir, 'b.js'), 'export const X = 2;\nexport const B_ONLY = 2;\n', 'utf8');
      writeFileSync(
        path.join(dir, 'barrel.js'),
        "export * from './a.js';\nexport * from './b.js';\n",
        'utf8',
      );

      const [barrelNames, aNames, bNames] = runtimeExportNames([
        path.join(dir, 'barrel.js'),
        path.join(dir, 'a.js'),
        path.join(dir, 'b.js'),
      ]);
      const barrel = new Set(barrelNames);
      const union = new Set([...(aNames ?? []), ...(bNames ?? [])]);

      expect([...barrel].sort()).toStrictEqual(['A_ONLY', 'B_ONLY']);
      expect([...union].filter((name) => !barrel.has(name))).toStrictEqual(['X']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /**
   * The same equality over the **declared** names, which is the larger surface:
   * the runtime namespace carries values only, while a study importing from
   * the barrel is importing types. A removed `export *` line, or a type that
   * stops being re-exported, fails here.
   *
   * It is not a substitute for the runtime check above. Where the runtime drops
   * an ambiguous name outright, `tsc` keeps the first binding and reports
   * TS2308 instead — a different signal, on a different surface, which is why
   * both comparisons are made.
   */
  it('declares every type the ten modules export', () => {
    const byModule = declaredExportNames();
    const barrel = new Set(byModule.get('index') ?? []);

    const union = new Set<string>();
    for (const module of BARREL_MODULES) {
      for (const name of byModule.get(module) ?? []) union.add(name);
    }

    expect(union.size).toBeGreaterThan(0);
    expect([...union].filter((name) => !barrel.has(name)).sort()).toStrictEqual([]);
    expect([...barrel].filter((name) => !union.has(name)).sort()).toStrictEqual([]);
  });

  /**
   * The barrel is imported by a study's `run.config.ts` for *types*. Dragging a
   * transpiler (`tsx`) or the vendor client (`@fal-ai/client`) into every
   * consumer would make the type import a runtime dependency, so the barrel's
   * statically reachable graph must stay on `node:` builtins and its own
   * modules.
   */
  it('reaches only node: builtins and its own local modules', () => {
    const specifiers = resolvedSpecifiers(path.join(DIST, 'index.js'));

    expect(
      specifiers.filter((s) => !s.startsWith('node:') && !s.startsWith('.')),
    ).toStrictEqual([]);
    expect([...new Set(specifiers.filter((s) => s.startsWith('.')))].sort()).toStrictEqual(
      [...BARREL_MODULES, ...INTERNAL_MODULES].map((module) => `./${module}.js`).sort(),
    );
    // The probe really traversed the graph rather than reporting an empty one.
    expect(specifiers.some((s) => s.startsWith('node:'))).toBe(true);
  });

  /**
   * The exclusion half of the policy, stated as a test.
   *
   * The set-equality assertions above pin what the barrel *does* carry, and the
   * graph assertion catches an inclusion that drags a **bare** specifier in.
   * Neither catches the case that actually matters here: `run.ts` and `cli.ts`
   * reach `@fal-ai/client` through `./fal.js`, whose vendor import is *dynamic*
   * and inside a function — so a barrel re-exporting either would still show a
   * `node:`-only graph, while putting the provider module, the runner and a
   * process entry point on the package's front door.
   *
   * Asserting the three names are absent says the thing the doc comment says,
   * in a form a later `export *` line has to argue with.
   */
  it('does not re-export the provider, the runner or the CLI entry point', () => {
    const [barrelNames] = runtimeExportNames([path.join(DIST, 'index.js')]);
    const barrel = new Set(barrelNames);

    expect(EXCLUDED_MODULE_NAMES.filter((name) => barrel.has(name))).toStrictEqual([]);

    // The guard on the guard: those three names really are exported by the
    // modules they belong to, so their absence above is an exclusion rather
    // than a typo that would pass whatever the barrel did.
    const [fal, runner, cli] = runtimeExportNames([
      path.join(DIST, 'fal.js'),
      path.join(DIST, 'run.js'),
      path.join(DIST, 'cli.js'),
    ]);
    expect(fal).toContain('createFalProvider');
    expect(runner).toContain('run');
    expect(cli).toContain('main');
  });

  /**
   * The negative control on the probe. Each case drags a bare specifier into
   * the graph by a different route; the first is the only one the previous
   * regex-based guard could see.
   */
  it('catches a bare specifier reached by import, side effect or top-level await import', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'media-lab-probe-'));
    try {
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
      const cases = [
        ['static.js', "import x from 'bare-static-pkg';\nexport const v = x;\n", 'bare-static-pkg'],
        ['side-effect.js', "import 'bare-side-effect-pkg';\n", 'bare-side-effect-pkg'],
        ['dynamic.js', "const m = await import('bare-dynamic-pkg');\nexport const v = m;\n", 'bare-dynamic-pkg'],
      ] as const;

      for (const [file, source, specifier] of cases) {
        writeFileSync(path.join(dir, file), source, 'utf8');
        expect(resolvedSpecifiers(path.join(dir, file))).toContain(specifier);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * Contract §2's worked example, reproduced in a temporary tree laid out as the
 * standard sibling checkout: the study sits three levels below the workspace
 * root that also holds `gco-devkit`, so `../../../gco-devkit/tools/media-lab/dist/index.js`
 * is the path that resolves. The check is a real `tsc` invocation over that
 * file — not a string match — and the negative case proves it fails when the
 * barrel stops exporting `RunConfig`.
 */
describe('a study run.config.ts at a sibling-checkout path', () => {
  let root = '';
  let studyDir = '';

  beforeAll(() => {
    ensureBuilt();

    root = mkdtempSync(path.join(tmpdir(), 'media-lab-sibling-'));
    const toolsDir = path.join(root, 'gco-devkit', 'tools');
    mkdirSync(toolsDir, { recursive: true });
    symlinkSync(PACKAGE_ROOT, path.join(toolsDir, 'media-lab'), 'dir');

    // plan.md's own study workspace: `nightale/media-lab/character-sheet/`,
    // three levels below the workspace root — which is what makes contract §2's
    // `../../../gco-devkit/...` the path that resolves.
    studyDir = path.join(root, 'nightale', 'media-lab', 'character-sheet');
    mkdirSync(studyDir, { recursive: true });
    writeFileSync(path.join(studyDir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
  }, 180_000);

  afterAll(() => {
    if (root !== '') rmSync(root, { recursive: true, force: true });
  });

  const BARREL = '../../../gco-devkit/tools/media-lab/dist/index.js';

  function writeStudy(importLine: string): void {
    writeFileSync(
      path.join(studyDir, 'run.config.ts'),
      `${importLine}

export default {
  arms: [{ id: 'gpt-image-2', endpoint: 'openai/gpt-image-2/edit', params: { quality: 'high' } }],
  subjects: [
    { id: 'S1', references: [
        { file: 'in/S1/face-front.png', role: 'photo', order: 1 },
        { file: 'in/S1/face-profile.png', role: 'photo', order: 3 },
      ], params: { name: 'Ada' } },
  ],
  sharedReferences: [{ file: 'in/style/plate-1.png', role: 'plate', order: 7 }],
  prompt: (subject, arm) => \`a portrait of \${subject.id} on \${arm.id}\`,
  replicates: 4,
} satisfies RunConfig
`,
      'utf8',
    );
  }

  it('type-checks against the built barrel', () => {
    writeStudy(`import type { RunConfig } from '${BARREL}'`);

    expect(typeCheck(studyDir)).toBeNull();
  });

  it('fails when the config violates the barrel RunConfig type', () => {
    writeStudy(`import type { RunConfig } from '${BARREL}'`);
    const good = readFileSync(path.join(studyDir, 'run.config.ts'), 'utf8');
    writeFileSync(
      path.join(studyDir, 'run.config.ts'),
      good.replace("role: 'plate'", "role: 'not-a-role'"),
      'utf8',
    );

    expect(typeCheck(studyDir)).toContain('not-a-role');
  });

  /**
   * The guard on the guard: if the barrel stopped exporting `RunConfig`, the
   * positive case above must stop passing. Importing a name the barrel does not
   * export reproduces exactly that state, and tsc must reject it.
   */
  it('fails when the imported type is not exported by the barrel', () => {
    writeStudy(`import type { RunConfig } from '${BARREL}'
import type { NotExportedByTheBarrel } from '${BARREL}'
type _Unused = NotExportedByTheBarrel`);

    expect(typeCheck(studyDir)).toContain('NotExportedByTheBarrel');
  });
});
