/**
 * Guard for the budgets gco-devkit#590 turned on, read back from a REAL vitest
 * resolution rather than from the config source.
 *
 * The defect was that the config CI loads (a bare `vitest run`) carried no
 * budget, so the integration files ran at vitest's 5000 ms default, file-parallel,
 * while `quality:local` ran the same files at 60 s serial. Asserting the
 * declaration would not have caught it — the declaration was correct, in a file
 * the CI path never loaded. So this spawns vitest's own `createVitest`, in a
 * child process with the package root as cwd (exactly how the `test` script
 * resolves its config), and asserts what came out.
 *
 * Deleting the `projects` block from `vitest.config.ts` turns this red, together
 * with `vitest-project-globs.unit.test.ts`.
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
 * Resolves the package's default config the way a bare `vitest run` does and
 * prints one JSON line per project. `reporters` is resolved once for the whole
 * run, so it is read off the vitest instance, not the project.
 */
const PROBE = `
const { createVitest } = await import('vitest/node');
const vitest = await createVitest('test', { watch: false });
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
  projects: {
    name: string;
    testTimeout: number;
    hookTimeout: number;
    fileParallelism: boolean | null;
    include: string[];
  }[];
}

function resolveDefaultConfig(): Resolved {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE], {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
    timeout: RESOLVE_TIMEOUT_MS,
  });
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  expect(result.status, output).toBe(0);
  const line = output.split('\n').find((l) => l.startsWith(SENTINEL));
  expect(line, output).toBeDefined();
  return JSON.parse(line!.slice(SENTINEL.length)) as Resolved;
}

describe('the budgets a bare `vitest run` resolves (the CI path)', () => {
  // In a `beforeAll`, not in this describe body: collection runs outside the
  // test/hook budgets this scope declares, so a resolution that hung there would
  // not be bounded by the 60 s `hookTimeout` the spawn's 30 s sits inside.
  let resolved: Resolved;
  let projects: Record<string, Resolved['projects'][number] | undefined>;

  beforeAll(() => {
    resolved = resolveDefaultConfig();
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
