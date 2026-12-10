/**
 * run — a Durable Object host's own checks, on `full-multi-stack`'s host.
 *
 * The host runs none of the Worker battery (`run-worker-checks`): each of its rows reads an HTTP worker's OpenAPI
 * surface, bundle or error codes, or runs on the first worker of a shape. Its rows are plain test rows here, outside
 * `RUN_ROWS`, as `run-host-callers` has them.
 *
 *  | check                 | positive + proof of work                       |
 *  |-----------------------|------------------------------------------------|
 *  | build                 | `dist/index.js`; the bundle-input gate's line  |
 *  | lint:code             | files linted > 0                               |
 *  | test:unit (+coverage) | tests > 0; istanbul measured the host's source |
 *  |                       | at the config's 90% on each metric             |
 *
 * `lint:tsc` is not a row: `build-install-and-typecheck-worker` typechecks the host.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  countEslintFiles,
  countTotalTests,
  getScenario,
  loadSharedScaffolds,
  requireTier,
  runCommand,
  runVitestJson,
  Tier,
  workerDir,
  type CommandResult,
  type GeneratedScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.Run);

/** The host in full-multi-stack, and the class its caller binds. */
const HOST = (() => {
  const components = getScenario('full-multi-stack').components;
  const host = components.find((c) => c.type === 'worker' && c.role === 'durable-object');
  if (host === undefined) throw new Error('full-multi-stack has no Durable Object host: this file has nothing to check');
  for (const comp of components) {
    const bound = comp.bindings?.find((b) => b.kind === 'durable-object' && b.to === host.name);
    if (bound) return { name: host.name, caller: comp.name, className: bound.class! };
  }
  throw new Error(`no worker in full-multi-stack binds a class of host ${host.name}`);
})();
const HOST_DIR = workerDir(HOST.name);

/** The bundle-input gate's line once it read the script's inputs: the host takes the i18n part, so its build runs it. */
const GATE_READ = /^bundle-inputs: \d+ inputs read from .*, 0 refused$/m;

/** The thresholds of the host's `vitest.unit.config.ts`. */
const COVERAGE_THRESHOLD = 90;

/** Run a host `package.json` script; never throws. */
function hostScript(projectDir: string, script: string, args: readonly string[] = []): Promise<CommandResult> {
  return runCommand('pnpm', ['run', script, ...args], {
    cwd: path.join(projectDir, HOST_DIR),
    timeout: 10 * 60_000,
  });
}

/** Covered and total of one istanbul metric. */
interface Metric {
  covered: number;
  total: number;
}

/**
 * Each metric's totals over a `coverage-final.json`, as istanbul sums them: a line is covered when a statement
 * starting on it ran.
 */
function istanbulTotals(report: Record<string, IstanbulFile>): Record<'statements' | 'branches' | 'functions' | 'lines', Metric> {
  const totals = {
    statements: { covered: 0, total: 0 },
    branches: { covered: 0, total: 0 },
    functions: { covered: 0, total: 0 },
    lines: { covered: 0, total: 0 },
  };
  const add = (metric: Metric, hits: readonly number[]) => {
    metric.total += hits.length;
    metric.covered += hits.filter((n) => n > 0).length;
  };
  for (const file of Object.values(report)) {
    add(totals.statements, Object.values(file.s));
    add(totals.functions, Object.values(file.f));
    add(totals.branches, Object.values(file.b).flat());
    const lines = new Map<number, number>();
    for (const [id, hits] of Object.entries(file.s)) {
      const line = file.statementMap[id]!.start.line;
      lines.set(line, Math.max(lines.get(line) ?? 0, hits));
    }
    add(totals.lines, [...lines.values()]);
  }
  return totals;
}

interface IstanbulFile {
  statementMap: Record<string, { start: { line: number } }>;
  s: Record<string, number>;
  f: Record<string, number>;
  b: Record<string, number[]>;
}

const percent = ({ covered, total }: Metric): number => (total === 0 ? 100 : (covered / total) * 100);

describe(`run — Durable Object host checks (${HOST.name}, full-multi-stack) [run]`, () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = (await loadSharedScaffolds()).fullMultiStack;
  });

  // ── build ──────────────────────────────────────────────────────────────
  it.skipIf(gate.skip)(
    `build — produces dist/index.js through the bundle-input gate [positive] (${gate.reason})`,
    async () => {
      const result = await hostScript(scaffold.projectDir, 'build');
      expect(result.exitCode, `host ${HOST.name} build failed:\n${result.output.slice(-2500)}`).toBe(0);
      const bundle = await readFile(path.join(scaffold.projectDir, HOST_DIR, 'dist', 'index.js'), 'utf-8');
      expect(bundle.length, `host ${HOST.name} build wrote an empty dist/index.js`).toBeGreaterThan(0);
      expect(bundle, 'the bundle holds the class its caller binds').toContain(HOST.className);
      expect(result.output).toMatch(GATE_READ);
    },
    12 * 60_000,
  );

  // ── lint:code ──────────────────────────────────────────────────────────
  it.skipIf(gate.skip)(
    'lint:code — passes; files linted > 0 [positive]',
    async () => {
      // The script itself, with a JSON report added, so a change to the script cannot bypass the row.
      const result = await hostScript(scaffold.projectDir, 'lint:code', ['--format', 'json']);
      expect(result.exitCode, `host ${HOST.name} lint:code:\n${result.output.slice(-2500)}`).toBe(0);
      expect(countEslintFiles(result), `host ${HOST.name} eslint linted 0 files`).toBeGreaterThan(0);
    },
    12 * 60_000,
  );

  // ── test:unit (+coverage) ──────────────────────────────────────────────
  it.skipIf(gate.skip)(
    `test:unit — passes; tests > 0; coverage at ${COVERAGE_THRESHOLD}% on each metric [positive]`,
    async () => {
      const hostDir = path.join(scaffold.projectDir, HOST_DIR);
      const result = await runVitestJson(['run', '--config', 'vitest.unit.config.ts', '--coverage'], {
        cwd: hostDir,
        timeout: 10 * 60_000,
      });
      expect(result.exitCode, `host ${HOST.name} test:unit:\n${result.output.slice(-2500)}`).toBe(0);
      expect(countTotalTests(result), `host ${HOST.name} test:unit ran 0 tests`).toBeGreaterThan(0);
      const report = JSON.parse(
        await readFile(path.join(hostDir, '.unit-tests', 'coverage-final.json'), 'utf-8'),
      ) as Record<string, IstanbulFile>;
      // The report measured the host's own source: the shell and the class its caller binds.
      const measured = Object.keys(report).map((file) => path.relative(hostDir, file).split(path.sep).join('/'));
      expect(measured, 'istanbul measured the object shell').toContain('src/object-shell.ts');
      const classesModule = await readFile(path.join(hostDir, 'src', 'classes.generated.ts'), 'utf-8');
      const classModule = new RegExp(`export \\{ ${HOST.className} \\} from '#/(.+)\\.js'`).exec(classesModule)?.[1];
      expect(classModule, `src/classes.generated.ts exports ${HOST.className}`).toBeDefined();
      expect(measured, `istanbul measured ${HOST.className}'s module`).toContain(`src/${classModule!}.ts`);
      for (const [metric, totals] of Object.entries(istanbulTotals(report))) {
        expect(totals.total, `${metric}: istanbul counted none`).toBeGreaterThan(0);
        expect(percent(totals), `${metric} coverage`).toBeGreaterThanOrEqual(COVERAGE_THRESHOLD);
      }
    },
    12 * 60_000,
  );
});
