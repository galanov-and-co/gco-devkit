/**
 * run — a Durable Object host's own checks, on `full-multi-stack`'s host.
 *
 * The host runs none of the Worker battery (`run-worker-checks`): each of its rows reads an HTTP worker's OpenAPI
 * surface, bundle or error codes, or runs on the first worker of a shape. Its rows are plain test rows here, outside
 * `RUN_ROWS`, as `run-host-callers` has them.
 *
 *  | check                 | positive + proof of work                       | negative                          |
 *  |-----------------------|------------------------------------------------|-----------------------------------|
 *  | build                 | `dist/index.js`; the bundle-input gate's line  | —                                 |
 *  | lint:code             | files linted > 0                               | a second module imports the first |
 *  |                       |                                                | module's schema                   |
 *  | test:unit (+coverage) | tests > 0; istanbul measured the host's source | the class's journal out of order  |
 *  |                       | at the config's 90% on each metric             |                                   |
 *  | gco-doctor            | `--rule binding-parity` passes on the files it | the host stops exporting the      |
 *  |                       | reads                                          | class its caller binds            |
 *
 * `lint:code` and `test:unit` run the host's own scripts, with a JSON report added, so a change to a script cannot
 * bypass its row; `test:unit`'s `i18n:sync` writes nothing into the shared scaffold. `lint:tsc` is not a row:
 * `build-install-and-typecheck-worker` typechecks the host. The migration and cross-module negatives run vitest and
 * eslint, installed tools, so each copies the whole scaffold; gco-doctor reads only the files in its read set,
 * `bindingParity` in `harness/read-sets.ts`.
 */

import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { bindingEnvName } from '../../src/manifest/bindings.js';
import {
  bindingParity,
  cleanupDir,
  countEslintFiles,
  countTotalTests,
  eslintMessages,
  getScenario,
  loadSharedScaffolds,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
  withoutAnsi,
  workerDir,
  type CommandResult,
  type GeneratedScaffold,
  type VitestJsonResult,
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

/** What `gco-doctor --rule binding-parity` reads. */
const BINDING_PARITY = bindingParity(HOST.name);

/** The line `binding-parity` prints when the host's classes module stops exporting the bound class. */
const NOT_EXPORTED =
  `The Durable Object binding "${bindingEnvName({ kind: 'durable-object', to: HOST.name, class: HOST.className })}" ` +
  `(${HOST.name} ${HOST.className}) names a class its host does not export: ` +
  `${HOST_DIR}/src/classes.generated.ts does not export ${HOST.className}`;

/** The module the cross-module negative adds beside the host's one module, `example`. */
const SECOND_MODULE = 'audit';

/** Run a host `package.json` script; never throws. */
function hostScript(projectDir: string, script: string, args: readonly string[] = []): Promise<CommandResult> {
  return runCommand('pnpm', ['run', script, ...args], {
    cwd: path.join(projectDir, HOST_DIR),
    timeout: 10 * 60_000,
  });
}

/**
 * Run the host's `test:unit` script with vitest's JSON report added to its vitest command, the script's last; never
 * throws.
 */
async function hostTestUnit(projectDir: string): Promise<VitestJsonResult> {
  // Outside the project, so the report adds nothing to the scaffold.
  const dir = await mkdtemp(path.join(tmpdir(), 'gco-host-test-unit-'));
  try {
    const reportFile = path.join(dir, 'report.json');
    const result = await hostScript(projectDir, 'test:unit', [
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${reportFile}`,
    ]);
    return { ...result, report: await readFile(reportFile, 'utf-8').catch(() => '') };
  } finally {
    await cleanupDir(dir);
  }
}

/** Run `gco-doctor --rule binding-parity` in `projectDir`, from the shared scaffold's `node_modules/.bin`. */
function runBindingParity(scaffold: GeneratedScaffold, projectDir: string): Promise<CommandResult> {
  return runCommand(path.join(scaffold.projectDir, 'node_modules', '.bin', 'gco-doctor'), ['--rule', 'binding-parity'], {
    cwd: projectDir,
    timeout: 4 * 60_000,
  });
}

/** The error lines gco-doctor printed (`output.ts`: `✗ <file> — <message>`), message only. */
function doctorErrors(output: string): string[] {
  return withoutAnsi(output)
    .split('\n')
    .flatMap((line) => /^\s+✗ \S+ — (.*)$/.exec(line)?.[1] ?? []);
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

  it.skipIf(gate.skip)(
    'lint:code — fails on a module importing another module\'s schema [negative cross-module]',
    async () => {
      const file = `src/${SECOND_MODULE}/index.ts`;
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const dir = path.join(copy, HOST_DIR, 'src', SECOND_MODULE);
          await mkdir(dir, { recursive: true });
          await writeFile(
            path.join(dir, 'index.ts'),
            "import { item } from '#schema/example';\n\n/** The example module's table, read from another module. */\nexport const auditedItems = item;\n",
            'utf-8',
          );
          return hostScript(copy, 'lint:code', ['--format', 'json']);
        },
        { label: `host-${HOST.name}-cross-module-neg` },
      );
      expect(result.exitCode, `host ${HOST.name} lint:code must fail:\n${result.output.slice(-2500)}`).toBe(1);
      const findings = eslintMessages(result).filter((m) => m.filePath.endsWith(`/${HOST_DIR}/${file}`));
      expect(findings, `eslint's findings in ${file}`).toContainEqual(
        expect.objectContaining({
          ruleId: 'local/schema-ownership',
          message: `Module '${SECOND_MODULE}' must import from '#schema/${SECOND_MODULE}', not '#schema/example'.`,
        }),
      );
    },
    15 * 60_000,
  );

  // ── test:unit (+coverage) ──────────────────────────────────────────────
  it.skipIf(gate.skip)(
    `test:unit — passes; tests > 0; coverage at ${COVERAGE_THRESHOLD}% on each metric [positive]`,
    async () => {
      const hostDir = path.join(scaffold.projectDir, HOST_DIR);
      const result = await hostTestUnit(scaffold.projectDir);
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

  it.skipIf(gate.skip)(
    `test:unit — fails on ${HOST.className}'s migrations out of order [negative migration]`,
    async () => {
      const journalFile = `drizzle/${HOST.className}/meta/_journal.json`;
      let tags: string[] = [];
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const file = path.join(copy, HOST_DIR, journalFile);
          const journal = JSON.parse(await readFile(file, 'utf-8')) as { entries: { when: number; tag: string }[] };
          expect(journal.entries.length, `${journalFile} holds two entries to reorder`).toBeGreaterThanOrEqual(2);
          // The second migration's `when` below the first's: an object that applied the first skips it.
          journal.entries[1]!.when = journal.entries[0]!.when - 1;
          tags = journal.entries.slice(0, 2).map((entry) => entry.tag);
          await writeFile(file, `${JSON.stringify(journal, null, 2)}\n`, 'utf-8');
          return hostScript(copy, 'test:unit');
        },
        { label: `host-${HOST.name}-migration-neg` },
      );
      expect(result.exitCode, `host ${HOST.name} test:unit must fail:\n${result.output.slice(-2500)}`).toBe(1);
      // The migration test's order rule names the class, both entries and the fix.
      const text = withoutAnsi(result.output);
      expect(text).toContain(`${HOST.className}: order: ${tags[1]!} (when `);
      expect(text).toContain(`is not after ${tags[0]!} (when `);
      expect(text).toContain("check this machine's clock first");
    },
    15 * 60_000,
  );

  // ── gco-doctor binding-parity ──────────────────────────────────────────
  it.skipIf(gate.skip)(
    'gco-doctor binding-parity — passes on the files it reads [positive]',
    async () => {
      const result = await withMutatedCopy(scaffold.projectDir, (copy) => runBindingParity(scaffold, copy), {
        label: `host-${HOST.name}-binding-parity-pos`,
        reads: BINDING_PARITY,
      });
      expect(result.exitCode, `gco-doctor --rule binding-parity:\n${result.output.slice(-2500)}`).toBe(0);
      // The rule read the host and its caller: both are resources of the report.
      for (const name of [HOST.name, HOST.caller]) expect(result.output).toContain(`${workerDir(name)}\n  ✓ All checks passed`);
    },
    8 * 60_000,
  );

  it.skipIf(gate.skip)(
    `gco-doctor binding-parity — fails when the host stops exporting ${HOST.className} [negative]`,
    async () => {
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const file = path.join(copy, HOST_DIR, 'src', 'classes.generated.ts');
          const source = await readFile(file, 'utf-8');
          const mutated = source.replace(new RegExp(`^export \\{ ${HOST.className} \\} from .*\\n`, 'm'), '');
          expect(mutated, `src/classes.generated.ts exports ${HOST.className}`).not.toBe(source);
          await writeFile(file, mutated, 'utf-8');
          return runBindingParity(scaffold, copy);
        },
        { label: `host-${HOST.name}-binding-parity-neg`, reads: BINDING_PARITY },
      );
      expect(result.exitCode, `gco-doctor --rule binding-parity must fail:\n${result.output.slice(-2500)}`).toBe(1);
      expect(doctorErrors(result.output), result.output.slice(-2500)).toEqual([NOT_EXPORTED]);
    },
    8 * 60_000,
  );
});
