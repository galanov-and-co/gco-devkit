/**
 * run — a caller of a Durable Object host passes its CI jobs on a clean checkout, `pnpm install --frozen-lockfile`
 * alone, as `gco-workers-ci.yml` runs them in the caller's directory.
 *
 * A caller's `tsc` compiles the host's source through the host's package, and its integration test runs the host as
 * an auxiliary worker, built in the test's own global setup. Neither may lean on anything a build or an earlier run
 * left behind: the shared scaffold holds no such output, but a copy of it is made clean the way a checkout is, every
 * gitignored file removed (`git clean -X`), then installed.
 *
 * - Lint row: `full-multi-stack`'s `api` binds the host `tenant`'s class; `lint:tsc` and `lint:code` pass.
 * - Integration row: `test:integration` passes and ran the bound-object test against the host.
 * - Negative: the same clean copy with `@worker/tenant` removed from `api`'s `package.json` and relocked. `lint:tsc`
 *   no longer resolves the host, `lint:code` finds every use of the host's stub in the caller's call module unsafe,
 *   and the integration test's global setup names the host it cannot find.
 */

import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  copyScaffold,
  getScenario,
  loadSharedScaffolds,
  requireTier,
  runCommand,
  Tier,
  WITHOUT_NODE_MODULES,
  type CommandResult,
} from '../harness/index.js';
import { runLockfileOnly } from '../harness/generate.js';
import { bindingEnvName } from '../../src/manifest/bindings.js';

const gate = requireTier(Tier.Run);

/** The caller and the host it binds in full-multi-stack. */
const PAIR = (() => {
  for (const comp of getScenario('full-multi-stack').components) {
    const bound = comp.bindings?.find((b) => b.kind === 'durable-object');
    if (bound) return { caller: comp.name, host: bound.to, className: bound.class! };
  }
  throw new Error('full-multi-stack binds no host: this file has nothing to check');
})();
const HOST_PACKAGE = `@worker/${PAIR.host}`;
const CALLER_DIR = path.join('edge', 'workers', PAIR.caller);

/** The caller's binding to the host's class, by its env name. */
const HOST_ENV_NAME = bindingEnvName({
  kind: 'durable-object',
  to: PAIR.host,
  class: PAIR.className,
});

/** The caller's module that calls the host's class, relative to the caller's directory. */
const HOST_CALL_MODULE = 'src/host-items.ts';

/**
 * A lint-clean module in the caller that calls the host's class through its binding, typed by the host. The scaffold's
 * caller only imports the host's types, which typed lint never reads; this module makes lint:code depend on the host.
 */
const HOST_CALL_SOURCE = `import type { Env } from './env.js';
import { objectStub } from './object-stub.js';

/** Adds \`item\` to the host object named \`name\`, and returns the names of every item it holds. */
export async function addHostItem(env: Env, name: string, item: string): Promise<string[]> {
  const stub = objectStub(env.${HOST_ENV_NAME}, name, 'owned');
  await stub.addItem(item);
  const items = await stub.listItems();
  return items.map((entry) => entry.name);
}
`;

/**
 * Git without the developer's global or system config: a global excludes file would change what `git clean -X`
 * removes. An inherited `GIT_*` path would point it at another repository ({@link isInheritedGitPath}).
 */
const ISOLATED_GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

/** The inherited git paths the copy's git drops. */
function isInheritedGitPath(name: string): boolean {
  return ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'].includes(name);
}

/**
 * A clean, installed copy of the shared full-multi-stack scaffold: no `node_modules`, every gitignored file removed,
 * the caller's call module written, `edit` applied, then `pnpm install --frozen-lockfile` in the caller's directory as
 * the CI job runs it.
 */
async function cleanInstalledCopy(
  label: string,
  edit?: (project: string) => Promise<void>,
): Promise<string> {
  const shared = await loadSharedScaffolds();
  const project = await copyScaffold(shared.fullMultiStack.projectDir, {
    label,
    reads: WITHOUT_NODE_MODULES,
  });
  for (const args of [
    ['init', '-q'],
    ['clean', '-fdXq'],
  ]) {
    const git = await runCommand('git', args, {
      cwd: project,
      env: ISOLATED_GIT_ENV,
      unsetEnv: isInheritedGitPath,
      timeout: 2 * 60_000,
    });
    if (git.exitCode !== 0)
      throw new Error(`git ${args.join(' ')} failed in ${project}:\n${git.output}`);
  }
  await writeFile(path.join(project, CALLER_DIR, HOST_CALL_MODULE), HOST_CALL_SOURCE, 'utf-8');
  if (edit) await edit(project);
  const install = await runCommand('pnpm', ['install', '--frozen-lockfile'], {
    cwd: path.join(project, CALLER_DIR),
    timeout: 20 * 60_000,
  });
  if (install.exitCode !== 0) {
    throw new Error(
      `pnpm install --frozen-lockfile failed in ${project}:\n${install.output.slice(-3000)}`,
    );
  }
  return project;
}

/** Run the caller's `script` as its CI job does, with `args` after it. */
function callerScript(
  project: string,
  script: string,
  args: readonly string[] = [],
): Promise<CommandResult> {
  return runCommand('pnpm', ['run', script, ...args], {
    cwd: path.join(project, CALLER_DIR),
    timeout: 12 * 60_000,
  });
}

/** Each test in a vitest JSON report, by its full title, with its status. */
async function reportedTests(reportFile: string): Promise<Map<string, string>> {
  const report = JSON.parse(await readFile(reportFile, 'utf-8')) as {
    testResults: { assertionResults: { fullName: string; status: string }[] }[];
  };
  return new Map(
    report.testResults.flatMap((file) =>
      file.assertionResults.map((test) => [test.fullName, test.status]),
    ),
  );
}

/** Remove the host's package from the caller's `package.json` and relock the workspace. */
async function dropHostPackage(project: string): Promise<void> {
  const manifestPath = path.join(project, CALLER_DIR, 'package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf-8')) as Record<
    string,
    Record<string, string> | undefined
  >;
  const section = ['devDependencies', 'dependencies'].find(
    (key) => manifest[key]?.[HOST_PACKAGE] !== undefined,
  );
  if (section === undefined) throw new Error(`${manifestPath} does not depend on ${HOST_PACKAGE}`);
  delete manifest[section]![HOST_PACKAGE];
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
  await runLockfileOnly(project);
}

describe(`run — a host's caller on a clean checkout (${PAIR.caller} → ${PAIR.host}, full-multi-stack) [run]`, () => {
  let project: string | undefined;

  beforeAll(async () => {
    if (gate.skip) return;
    project = await cleanInstalledCopy('host-caller-clean');
  }, 25 * 60_000);

  afterAll(async () => {
    if (project) await cleanupDir(path.dirname(project));
  });

  it.skipIf(gate.skip)(
    `${PAIR.caller} lint:tsc and lint:code pass after the install alone [positive] (${gate.reason})`,
    async () => {
      const tsc = await callerScript(project!, 'lint:tsc');
      expect(tsc.exitCode, `lint:tsc:\n${tsc.output.slice(-3000)}`).toBe(0);
      const eslint = await callerScript(project!, 'lint:code');
      expect(eslint.exitCode, `lint:code:\n${eslint.output.slice(-3000)}`).toBe(0);
    },
    20 * 60_000,
  );

  it.skipIf(gate.skip)(
    `${PAIR.caller} test:integration runs against the host after the install alone [positive]`,
    async () => {
      // Outside the project, so the clean copy stays as the checkout left it.
      const reportDir = await mkdtemp(path.join(tmpdir(), 'gco-host-caller-integration-'));
      try {
        const reportFile = path.join(reportDir, 'report.json');
        const run = await callerScript(project!, 'test:integration', [
          '--reporter=default',
          '--reporter=json',
          `--outputFile.json=${reportFile}`,
        ]);
        expect(run.exitCode, `test:integration:\n${run.output.slice(-3000)}`).toBe(0);
        // The bound-object test ran on the host and passed: a caller binding nothing skips it, and the run would
        // still pass.
        const title = `bound Durable Object classes creates, reads and erases a ${PAIR.host.toUpperCase()} object on its host`;
        const tests = await reportedTests(reportFile);
        expect(tests.get(title), `${title}, among:\n${[...tests.keys()].join('\n')}`).toBe(
          'passed',
        );
      } finally {
        await cleanupDir(reportDir);
      }
    },
    15 * 60_000,
  );
});

describe(`run — a caller without its host's package fails both rows (${PAIR.caller}, full-multi-stack) [run]`, () => {
  let project: string | undefined;

  beforeAll(async () => {
    if (gate.skip) return;
    project = await cleanInstalledCopy('host-caller-unlinked', dropHostPackage);
  }, 25 * 60_000);

  afterAll(async () => {
    if (project) await cleanupDir(path.dirname(project));
  });

  it.skipIf(gate.skip)(
    `${PAIR.caller} lint:tsc fails without ${HOST_PACKAGE} [negative] (${gate.reason})`,
    async () => {
      const tsc = await callerScript(project!, 'lint:tsc');
      console.log(`[host-callers] lint:tsc without ${HOST_PACKAGE}:\n${tsc.output.slice(-3000)}`);
      expect(tsc.exitCode).not.toBe(0);
      expect(tsc.output).toContain(`Cannot find module '${HOST_PACKAGE}'`);
      const eslint = await callerScript(project!, 'lint:code');
      console.log(
        `[host-callers] lint:code without ${HOST_PACKAGE} (exit ${eslint.exitCode}):\n${eslint.output.slice(-3000)}`,
      );
      // Typed lint reads the host's class through the call module: unresolved, every use of the stub is unsafe.
      expect(
        eslint.exitCode,
        `lint:code passed without ${HOST_PACKAGE}:\n${eslint.output.slice(-3000)}`,
      ).toBe(1);
      // eslint's stylish output: a file's path at the line start, its problems indented below it.
      const problems = eslint.output
        .split(/\n(?=\S)/)
        .find((block) => block.split('\n')[0]!.endsWith(HOST_CALL_MODULE));
      expect(
        problems,
        `lint:code reported nothing in ${HOST_CALL_MODULE}:\n${eslint.output.slice(-3000)}`,
      ).toMatch(/@typescript-eslint\/no-unsafe-/);
    },
    20 * 60_000,
  );

  it.skipIf(gate.skip)(
    `${PAIR.caller} test:integration fails without ${HOST_PACKAGE} [negative]`,
    async () => {
      const run = await callerScript(project!, 'test:integration');
      console.log(
        `[host-callers] test:integration without ${HOST_PACKAGE}:\n${run.output.slice(-3000)}`,
      );
      expect(run.exitCode).not.toBe(0);
      expect(run.output).toContain(
        `The host "${HOST_PACKAGE}" this worker binds is not installed in its node_modules`,
      );
    },
    15 * 60_000,
  );
});
