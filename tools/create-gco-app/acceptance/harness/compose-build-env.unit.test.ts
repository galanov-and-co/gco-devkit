import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  take: vi.fn<(builder: string, opts?: { wait?: boolean; needGb?: number }) => Promise<void>>(),
  held: vi.fn<() => string | undefined>(),
}));

vi.mock('./build-cache.js', () => ({
  BUILDX_BUILDER_ENV: 'BUILDX_BUILDER',
  IMAGE_FILE_HOOK_TIMEOUT_MS: 3_580_000,
  heldTurn: hoisted.held,
  takeImageFileTurn: hoisted.take,
}));
vi.mock('../../../start-stack/src/compose-bake-workaround.js', () => ({
  readComposeShortVersion: () => '5.6.1',
  bakeWorkaroundEnv: () => ({ BUILDX_BAKE_ENTITLEMENTS_FS: '0' }),
}));

const { composeBuildEnv, npmrcEnv, reserveImageFile } = await import('./compose-build-env.js');
// The real text: the mock above stands in for the turn, not for the hook it names.
const { TURN_HOOK } = await vi.importActual<typeof import('./build-cache.js')>('./build-cache.js');

beforeEach(() => {
  // A CI runner sets it (setup-node); these cases pin the turn, not the npmrc mapping.
  vi.stubEnv('NPM_CONFIG_USERCONFIG', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  hoisted.take.mockReset();
  hoisted.held.mockReset();
});

const BUILDER = 'gco-acceptance-aaaaaa-33-1000';

describe('npmrcEnv', () => {
  it("maps NPMRC_PATH to the runner's npm userconfig, the file holding the registry token", () => {
    expect(npmrcEnv({ NPM_CONFIG_USERCONFIG: '/runner/_temp/.npmrc' })).toEqual({ NPMRC_PATH: '/runner/_temp/.npmrc' });
  });

  it("keeps an NPMRC_PATH already set, and the compose file's $HOME fallback when neither is set", () => {
    expect(npmrcEnv({ NPM_CONFIG_USERCONFIG: '/a/.npmrc', NPMRC_PATH: '/b/.npmrc' })).toEqual({});
    expect(npmrcEnv({})).toEqual({});
    expect(npmrcEnv({ NPM_CONFIG_USERCONFIG: '' })).toEqual({});
  });

  it('reaches every building compose call through composeBuildEnv', async () => {
    vi.stubEnv('NPM_CONFIG_USERCONFIG', '/runner/_temp/.npmrc');
    expect(await composeBuildEnv()).toEqual({ BUILDX_BAKE_ENTITLEMENTS_FS: '0', NPMRC_PATH: '/runner/_temp/.npmrc' });
  });
});

describe('composeBuildEnv', () => {
  it('takes no turn while this process holds one', async () => {
    vi.stubEnv('BUILDX_BUILDER', BUILDER);
    hoisted.held.mockReturnValue(BUILDER);
    expect(await composeBuildEnv()).toEqual({ BUILDX_BAKE_ENTITLEMENTS_FS: '0' });
    expect(hoisted.take).not.toHaveBeenCalled();
  });

  it('without a turn, takes one if the engine is free, and never waits', async () => {
    vi.stubEnv('BUILDX_BUILDER', BUILDER);
    hoisted.take.mockResolvedValue(undefined);
    expect(await composeBuildEnv()).toEqual({ BUILDX_BAKE_ENTITLEMENTS_FS: '0' });
    expect(hoisted.take.mock.calls).toEqual([[BUILDER, { wait: false }]]);
    // A turn held for another builder is not this one's.
    hoisted.held.mockReturnValue('gco-acceptance-aaaaaa-9-1000');
    await composeBuildEnv();
    expect(hoisted.take).toHaveBeenCalledTimes(2);
  });

  it('fails the build when the check fails', async () => {
    vi.stubEnv('BUILDX_BUILDER', BUILDER);
    hoisted.take.mockRejectedValue(new Error('need 30 GB free on the Docker disk, have 12 GB'));
    await expect(composeBuildEnv()).rejects.toThrow('need 30 GB free');
  });

  it('checks nothing without a builder', async () => {
    vi.stubEnv('BUILDX_BUILDER', undefined);
    await composeBuildEnv();
    await reserveImageFile();
    expect(hoisted.take).not.toHaveBeenCalled();
  });
});

describe('reserveImageFile', () => {
  it("waits for the run's turn: the check's default", async () => {
    vi.stubEnv('BUILDX_BUILDER', BUILDER);
    hoisted.take.mockResolvedValue(undefined);
    await reserveImageFile();
    expect(hoisted.take.mock.calls).toEqual([[BUILDER]]);
    hoisted.held.mockReturnValue(BUILDER);
    await reserveImageFile();
    expect(hoisted.take).toHaveBeenCalledTimes(1);
  });

  it("asks the turn for the file's own need when it names one", async () => {
    vi.stubEnv('BUILDX_BUILDER', BUILDER);
    hoisted.take.mockResolvedValue(undefined);
    await reserveImageFile({ needGb: 10 });
    expect(hoisted.take.mock.calls).toEqual([[BUILDER, { needGb: 10 }]]);
    hoisted.held.mockReturnValue(BUILDER);
    await reserveImageFile({ needGb: 10 });
    expect(hoisted.take).toHaveBeenCalledTimes(1);
  });
});

/** What a test module does with the engine turn, read from its syntax tree. */
interface TurnShape {
  /** Every hook or test callback that builds, in source order: its kind and offset. */
  readonly building: { readonly kind: string; readonly at: number }[];
  /** The offset of the turn hook ({@link TURN_HOOK}), if any. */
  readonly turnHook: number | undefined;
  /** Whether that hook takes the turn only under `if (!skip)`: a skipped file holds no turn. */
  readonly turnHookSkips: boolean;
  /** The functions this module exports that build. */
  readonly exportedBuilders: Set<string>;
}

// `buildVrtRunnerImage`: a raw `docker build` of packages/vrt-runner (harness/vrt-image.ts) on the run's builder.
const BUILD_CALLS = ['buildVrtRunnerImage', 'composeBuildEnv', 'startLiveStack'];
const REGISTRARS = new Set(['beforeAll', 'beforeEach', 'it', 'test']);

/** Names called anywhere under `node`. */
function calledNames(node: ts.Node): Set<string> {
  const names = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (ts.isIdentifier(callee)) names.add(callee.text);
      else if (ts.isPropertyAccessExpression(callee)) names.add(callee.name.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return names;
}

/** Whether every `reserveImageFile()` call under `node` runs only under `if (!skip)`. */
function underSkipGuard(node: ts.Node): boolean {
  let calls = 0;
  let guarded = 0;
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'reserveImageFile') {
      calls++;
      for (let up: ts.Node = n; up !== node; up = up.parent) {
        const parent = up.parent;
        if (ts.isIfStatement(parent) && parent.thenStatement === up && parent.expression.getText() === '!skip') {
          guarded++;
          break;
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return calls > 0 && guarded === calls;
}

/** The identifier a registrar call chain starts from: `it` in `it.each(rows)('name', fn)`. */
function registrar(call: ts.CallExpression): string | undefined {
  let callee: ts.Expression = call.expression;
  while (!ts.isIdentifier(callee)) {
    if (ts.isPropertyAccessExpression(callee)) callee = callee.expression;
    else if (ts.isCallExpression(callee)) callee = callee.expression;
    else return undefined;
  }
  return REGISTRARS.has(callee.text) ? callee.text : undefined;
}

function turnShape(text: string, imported: ReadonlyMap<string, Set<string>> = new Map()): TurnShape {
  const source = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true);
  // Local functions and what they call; builders are found to a fixed point.
  const bodies = new Map<string, ts.Node>();
  const exported = new Set<string>();
  const builders = new Set(BUILD_CALLS);
  const visit = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n.name !== undefined && n.body !== undefined) {
      bodies.set(n.name.text, n.body);
      if (n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) exported.add(n.name.text);
    }
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer !== undefined &&
      (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
    ) {
      bodies.set(n.name.text, n.initializer.body);
      const statement = n.parent.parent;
      if (
        ts.isVariableStatement(statement) &&
        statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        exported.add(n.name.text);
      }
    }
    if (
      ts.isImportDeclaration(n) &&
      ts.isStringLiteral(n.moduleSpecifier) &&
      n.importClause?.namedBindings !== undefined &&
      ts.isNamedImports(n.importClause.namedBindings)
    ) {
      const from = imported.get(path.basename(n.moduleSpecifier.text).replace(/\.js$/, '.ts'));
      for (const element of n.importClause.namedBindings.elements) {
        if (from?.has((element.propertyName ?? element.name).text)) builders.add(element.name.text);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  const calls = new Map([...bodies].map(([name, body]) => [name, calledNames(body)]));
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, called] of calls) {
      if (!builders.has(name) && [...called].some((c) => builders.has(c))) {
        builders.add(name);
        grew = true;
      }
    }
  }
  const building: { kind: string; at: number }[] = [];
  let turnHook: number | undefined;
  let turnHookSkips = false;
  const walk = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const kind = registrar(n);
      const callback = n.arguments.find(
        (arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg),
      );
      if (kind !== undefined && callback !== undefined) {
        const called = calledNames(callback);
        if (
          kind === 'beforeAll' &&
          called.has('reserveImageFile') &&
          n.arguments[1]?.getText(source) === 'IMAGE_FILE_HOOK_TIMEOUT_MS'
        ) {
          if (turnHook === undefined) {
            turnHook = n.getStart(source);
            turnHookSkips = underSkipGuard(callback);
          }
        }
        if ([...called].some((c) => builders.has(c))) building.push({ kind, at: n.getStart(source) });
      }
    }
    ts.forEachChild(n, walk);
  };
  walk(source);
  return {
    building,
    turnHook,
    turnHookSkips,
    exportedBuilders: new Set([...exported].filter((name) => builders.has(name))),
  };
}

/** Why a module's turn is wrong, or undefined when it is right. */
function turnProblem(shape: TurnShape): string | undefined {
  if (shape.building.length === 0) return undefined;
  if (shape.turnHook === undefined) {
    return `builds images without its turn hook: ${TURN_HOOK}`;
  }
  if (!shape.turnHookSkips) {
    return 'takes the turn even when the file skips: call reserveImageFile() under if (!skip)';
  }
  const turnHook = shape.turnHook;
  const early = shape.building.find(
    ({ kind, at }) => (kind === 'beforeAll' || kind === 'beforeEach') && at < turnHook,
  );
  return early === undefined ? undefined : `a ${early.kind} that builds comes before the turn hook`;
}

describe('the turn guard reads a module', () => {
  const hook = 'beforeAll(async () => {\n  if (!skip) await reserveImageFile();\n}, IMAGE_FILE_HOOK_TIMEOUT_MS);';
  const build = 'async function build() {\n  return { ...(await composeBuildEnv()) };\n}';

  it('passes a turn hook before the hooks that build, wherever the builds are called from', () => {
    expect(turnProblem(turnShape(`${build}\nbeforeAll(prep);\n${hook}\nit('x', async () => { await build(); });`))).toBeUndefined();
    expect(turnProblem(turnShape(`${hook}\nbeforeAll(async () => { await startLiveStack(dir); });`))).toBeUndefined();
    expect(turnProblem(turnShape("it('x', () => { expect(1).toBe(1); });"))).toBeUndefined();
  });

  it('fails a module without the hook, or with a building hook before it', () => {
    expect(turnProblem(turnShape(`${build}\nit('x', async () => { await build(); });`))).toMatch(/without its turn hook/);
    expect(turnProblem(turnShape(`beforeAll(async () => { await startLiveStack(dir); });\n${hook}`))).toMatch(
      /a beforeAll that builds comes before the turn hook/,
    );
    expect(turnProblem(turnShape(`${build}\nbeforeEach(async () => { await build(); });\n${hook}`))).toMatch(
      /a beforeEach that builds/,
    );
    // The hook needs its own budget.
    expect(
      turnProblem(turnShape(`beforeAll(async () => { await reserveImageFile(); });\nit('x', async () => { await composeBuildEnv(); });`)),
    ).toMatch(/without its turn hook/);
    // A skipped file must not take the engine: its turn would hold it for tests that never run.
    const unguarded = 'beforeAll(async () => {\n  await reserveImageFile();\n}, IMAGE_FILE_HOOK_TIMEOUT_MS);';
    expect(turnProblem(turnShape(`${unguarded}\nit('x', async () => { await composeBuildEnv(); });`))).toMatch(
      /takes the turn even when the file skips/,
    );
  });

  it('passes the hook the messages name', () => {
    const named = `${TURN_HOOK};\nit('x', async () => { await composeBuildEnv(); });`;
    expect(turnProblem(turnShape(named))).toBeUndefined();
    expect(turnProblem(turnShape("it('x', async () => { await composeBuildEnv(); });"))).toContain(TURN_HOOK);
  });

  it('follows builders a shared module exports', () => {
    const shared = turnShape(`export ${build}`);
    expect([...shared.exportedBuilders]).toEqual(['build']);
    const imported = new Map([['x.acceptance.shared.ts', shared.exportedBuilders]]);
    const user = "import { build as b } from './x.acceptance.shared.js';\nit('x', async () => { await b(); });";
    expect(turnProblem(turnShape(user, imported))).toMatch(/without its turn hook/);
  });
});

describe('every image file takes its turn in a hook of its own, before any hook that builds', () => {
  const testsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests');
  const read = (suffix: string) =>
    readdirSync(testsDir)
      .filter((name) => name.endsWith(suffix))
      .map((name) => ({ name, text: readFileSync(path.join(testsDir, name), 'utf-8') }));
  // Shared modules first: a test module that calls a builder they export builds too.
  const shared = read('.acceptance.shared.ts').map(({ name, text }) => ({ name, shape: turnShape(text) }));
  const exported = new Map(shared.map(({ name, shape }) => [name, shape.exportedBuilders]));
  const modules = [
    ...shared,
    ...read('.acceptance.test.ts').map(({ name, text }) => ({ name, shape: turnShape(text, exported) })),
  ];

  it('finds the image files', () => {
    expect(
      modules
        .filter(({ shape }) => shape.building.length > 0)
        .map(({ name }) => name)
        .sort(),
    ).toEqual([
      'run-d1-schema-from-source.acceptance.test.ts',
      'run-dev-image-start.acceptance.test.ts',
      'run-e2e-checks.acceptance.test.ts',
      'run-postgres-database.acceptance.test.ts',
      'run-website-visual.acceptance.test.ts',
    ]);
  });

  it.each(modules.map(({ name, shape }) => [name, shape] as const))('%s', (_name, shape) => {
    expect(turnProblem(shape)).toBeUndefined();
  });
});
