/**
 * Guard for the budgets gco-devkit#590 turned on, read back from a REAL vitest
 * resolution rather than from the config source.
 *
 * The defect was that the config CI then loaded (a bare `vitest run`) carried no
 * budget, so the integration files ran at vitest's 5000 ms default, file-parallel,
 * while `quality:local` ran the same files at 60 s serial. Asserting the
 * declaration would not have caught it — the declaration was correct, in a file
 * that path never loaded. So this spawns vitest's own `createVitest`, in a child
 * process with the package root as cwd, and asserts what came out.
 *
 * Two paths are resolved. The default config (`vitest.config.ts`) is what
 * `test:watch` and a bare `vitest` reach. The CI path, since gco-devkit#239, is
 * `test` → `test:all` → `test:unit` + `test:integration`, which load
 * `vitest.unit.config.ts` and `vitest.integration.config.ts` as ROOT configs; the
 * second describe resolves each of those the same way and asserts the skip gate,
 * and for the unit config the coverage thresholds, that only a root config carries.
 *
 * Deleting the `projects` block from `vitest.config.ts` turns the first describe
 * red, together with `vitest-project-globs.unit.test.ts`.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// One spawn, bounded well below the 60 s this scope encloses it in, so a wedged
// resolution reports ETIMEDOUT with its own output rather than a bare vitest kill
// (the rule in `vitest.integration.config.ts`).
const RESOLVE_TIMEOUT_MS = 30_000;

const SENTINEL = '__RESOLVED__';

/**
 * Resolves a config the way `vitest run` does — the package's default config
 * when `PROBE_CONFIG` is empty, else the file it names, loaded as the ROOT config
 * exactly as `--config` loads it — and prints one JSON line. `reporters` and
 * `coverage` are resolved once for the whole run, so they are read off the
 * vitest instance, not the project.
 */
const PROBE = `
const { createVitest } = await import('vitest/node');
const config = process.env.PROBE_CONFIG || undefined;
const vitest = await createVitest('test', { watch: false, ...(config ? { config } : {}) });
const name = (reporter) =>
  Array.isArray(reporter)
    ? String(reporter[0])
    : typeof reporter === 'string'
      ? reporter
      : (reporter?.constructor?.name ?? String(reporter));
console.log(
  '${SENTINEL}' +
    JSON.stringify({
      reporters: (vitest.config.reporters ?? []).flat().map(name),
      coverage: {
        provider: vitest.config.coverage?.provider ?? null,
        thresholds: vitest.config.coverage?.thresholds ?? null,
      },
      projects: vitest.projects.map((project) => ({
        name: project.name,
        testTimeout: project.config.testTimeout,
        hookTimeout: project.config.hookTimeout,
        fileParallelism: project.config.fileParallelism ?? null,
        include: project.config.include,
      })),
    }),
);
await vitest.close();
`;

interface Resolved {
  reporters: string[];
  coverage: { provider: string | null; thresholds: Record<string, unknown> | null };
  projects: {
    name: string;
    testTimeout: number;
    hookTimeout: number;
    fileParallelism: boolean | null;
    include: string[];
  }[];
}

/** `configFile` empty resolves the default config; otherwise that file, as the root. */
function resolveConfig(configFile = ''): Resolved {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE], {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
    timeout: RESOLVE_TIMEOUT_MS,
    env: { ...process.env, PROBE_CONFIG: configFile },
  });
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  expect(result.status, output).toBe(0);
  const line = output.split('\n').find((l) => l.startsWith(SENTINEL));
  expect(line, output).toBeDefined();
  return JSON.parse(line!.slice(SENTINEL.length)) as Resolved;
}

describe('the budgets the default config resolves (`test:watch`, a bare `vitest`)', () => {
  // In a `beforeAll`, not in this describe body: collection runs outside the
  // test/hook budgets this scope declares, so a resolution that hung there would
  // not be bounded by the 60 s `hookTimeout` the spawn's 30 s sits inside.
  let resolved: Resolved;
  let projects: Record<string, Resolved['projects'][number] | undefined>;

  beforeAll(() => {
    resolved = resolveConfig();
    projects = Object.fromEntries(resolved.projects.map((p) => [p.name, p]));
  });

  it('resolves exactly the two scoped projects', () => {
    expect(resolved.projects.map((p) => p.name).sort()).toEqual(['integration', 'unit']);
  });

  it('budgets the integration scope at 60 s per test and per hook, files serial', () => {
    expect(projects['integration']).toMatchObject({
      testTimeout: 60_000,
      hookTimeout: 60_000,
      fileParallelism: false,
    });
    expect(projects['integration']?.include).toEqual([
      '**/*.integration.test.{ts,js}',
      '**/*.e2e.test.{ts,js}',
      '**/*.vrt.test.{ts,js}',
    ]);
  });

  it('leaves the unit scope at 10 s, so a blanket 60 s never weakens it', () => {
    expect(projects['unit']).toMatchObject({ testTimeout: 10_000 });
    expect(projects['unit']?.include).toEqual(['**/*.unit.test.{ts,js}']);
  });

  it('arms the skip gate on this path', () => {
    expect(resolved.reporters).toContain('NoUnexpectedSkips');
  });
});

/**
 * The CI path since gco-devkit#239: `test` → `test:all` → `test:unit` (`vitest run
 * --config vitest.unit.config.ts --coverage`) and `test:integration` (`vitest run
 * --config vitest.integration.config.ts`). Loaded as the ROOT config, each scoped
 * file's own root-only options are the ones that apply — so the skip gate and the
 * unit coverage floor are read back here, not from the delegating config above,
 * whose reporter and coverage keys never reach this path. That `test:unit` passes
 * `--coverage` and `test` runs `test:all` is asserted by
 * `package-scripts.unit.test.ts`.
 */
describe('the scoped configs, each resolved as the root config (the CI path)', () => {
  // Both spawns in `beforeAll`, serially: 2 × the 30 s spawn bound, inside this
  // hook's own 70 s budget, so the spawn's ETIMEDOUT is the diagnostic you get.
  let unit: Resolved;
  let integration: Resolved;

  beforeAll(
    () => {
      unit = resolveConfig('vitest.unit.config.ts');
      integration = resolveConfig('vitest.integration.config.ts');
    },
    2 * RESOLVE_TIMEOUT_MS + 10_000,
  );

  it('arms the skip gate under `test:unit`', () => {
    expect(unit.reporters).toContain('NoUnexpectedSkips');
  });

  it('arms the skip gate under `test:integration`', () => {
    expect(integration.reporters).toContain('NoUnexpectedSkips');
  });

  it('carries the 90 % coverage floor under `test:unit`', () => {
    expect(unit.coverage).toEqual({
      provider: 'istanbul',
      thresholds: { lines: 90, functions: 90, branches: 90, statements: 90 },
    });
  });

  it('keeps each scope at its own budget when it is the root', () => {
    expect(unit.projects.map((p) => p.testTimeout)).toEqual([10_000]);
    expect(integration.projects).toMatchObject([
      { testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false },
    ]);
  });
});
