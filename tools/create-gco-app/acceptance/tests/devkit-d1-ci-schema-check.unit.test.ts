/**
 * UNIT — `gco-d1-ci.yml`'s schema step, EXECUTED on the three package shapes it meets.
 *
 * WHAT IS GUARDED. The step after "Install dependencies" proves the D1 package's Drizzle schema compiles. A package
 * scaffolded today exports its schema from source and declares `lint:tsc` (`tsc --noEmit -p .`) and no `build`; a
 * package scaffolded earlier declares `build` (`tsc`, emitting `dist/`). The step runs `build` when the package
 * declares it, else `lint:tsc`, else fails naming the package, so neither shape is skipped and neither is refused.
 * `--if-present` would turn a package with neither script into a silent pass, so the step never uses it.
 *
 * WHY EXECUTED. What goes wrong is which script runs and what a package with neither is told. The step's `run:` body
 * is written to a file and executed under `bash --noprofile --norc -e`, GitHub's form for a `run:` step, in a package
 * directory of each shape. `pnpm` is a stub on `PATH` that behaves as `pnpm run` does: it runs the named script with
 * `sh -c`, and refuses a script the package does not declare with pnpm's own error and exit 1. `node` is the real one,
 * since the step reads `package.json` with `node -p`.
 *
 * WHY `.unit.test.ts`. It reads only devkit's own workflow through `DEVKIT_ROOT`, so it runs under the default
 * `pnpm test` config on every pull request (`devkit/how-to/update-acceptance-suite.md`).
 */

import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const execFileAsync = promisify(execFile);

const WORKFLOW = 'gco-d1-ci.yml';
const PACKAGE = '@d1/main';

interface Step {
  name?: string;
  run?: string;
}

/** The `run:` body of the step right after "Install dependencies": the step that proves the schema compiles. */
const schemaStep = async (): Promise<string> => {
  const doc = parseYaml(await readFile(path.join(DEVKIT_ROOT, '.github/workflows', WORKFLOW), 'utf8')) as {
    jobs?: Record<string, { steps?: Step[] }>;
  };
  const steps = Object.values(doc.jobs ?? {}).flatMap((job) => job.steps ?? []);
  const install = steps.findIndex((step) => step.name === 'Install dependencies');
  if (install < 0) throw new Error(`${WORKFLOW}: no "Install dependencies" step — every row here would pass vacuously`);
  const run = steps[install + 1]?.run;
  if (typeof run !== 'string' || run.trim() === '') {
    throw new Error(`${WORKFLOW}: the step after "Install dependencies" has no \`run:\` body`);
  }
  return run;
};

/** `pnpm run <script>` as pnpm behaves: the declared script under `sh -c`, or pnpm's refusal of a missing one. */
const PNPM_STUB = `#!/bin/sh
[ "$1" = run ] || { echo "pnpm stub: only 'pnpm run' is stubbed, got: $*" >&2; exit 64; }
cmd=$(node -p "(require('./package.json').scripts ?? {})[process.argv[1]] ?? ''" "$2")
if [ -z "$cmd" ]; then
  echo " ERR_PNPM_NO_SCRIPT  Missing script: $2" >&2
  exit 1
fi
exec sh -c "$cmd"
`;

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

let scratch: string;
let bin: string;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'gco-d1-ci-'));
  bin = path.join(scratch, 'bin');
  await mkdir(bin);
  await writeFile(path.join(bin, 'pnpm'), PNPM_STUB, 'utf8');
  await chmod(path.join(bin, 'pnpm'), 0o755);
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** Execute the step's body verbatim in a package directory whose `package.json` is `pkg`. */
const runStep = async (pkg: object): Promise<RunResult> => {
  const dir = await mkdtemp(path.join(scratch, 'pkg-'));
  await writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg), 'utf8');
  const script = path.join(dir, 'step.sh');
  await writeFile(script, await schemaStep(), 'utf8');
  const nodeDir = path.dirname(process.execPath);
  try {
    const { stdout, stderr } = await execFileAsync('bash', ['--noprofile', '--norc', '-e', script], {
      cwd: dir,
      env: { PATH: [bin, nodeDir, '/usr/bin', '/bin'].join(path.delimiter) },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? -1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
};

describe(`${WORKFLOW} — the schema step`, () => {
  it('runs lint:tsc for a package that exports its schema from source and declares no build', async () => {
    const result = await runStep({ name: PACKAGE, scripts: { 'lint:tsc': 'echo ran lint:tsc', 'db:check': 'true' } });
    expect(result).toEqual({
      code: 0,
      stdout: `gco-d1-ci: ${PACKAGE} declares no build; running lint:tsc\nran lint:tsc\n`,
      stderr: '',
    });
  });

  it('runs build for a package that declares one, and never lint:tsc beside it', async () => {
    const result = await runStep({ name: PACKAGE, scripts: { build: 'echo ran build', 'lint:tsc': 'echo ran lint:tsc' } });
    expect(result).toEqual({ code: 0, stdout: `gco-d1-ci: ${PACKAGE} declares build; running it\nran build\n`, stderr: '' });
  });

  it("fails the step when the package's build fails, without falling back to lint:tsc", async () => {
    const result = await runStep({ name: PACKAGE, scripts: { build: 'echo build broke; exit 3', 'lint:tsc': 'echo ran lint:tsc' } });
    expect(result.stdout).toBe(`gco-d1-ci: ${PACKAGE} declares build; running it\nbuild broke\n`);
    expect(result.code).toBe(3);
  });

  it('fails the step when lint:tsc fails', async () => {
    const result = await runStep({ name: PACKAGE, scripts: { 'lint:tsc': 'echo schema.ts: TS2322; exit 2' } });
    expect(result.stdout).toBe(`gco-d1-ci: ${PACKAGE} declares no build; running lint:tsc\nschema.ts: TS2322\n`);
    expect(result.code).toBe(2);
  });

  it.each([
    ['declares other scripts only', { name: PACKAGE, scripts: { 'db:check': 'true' } }],
    ['declares no scripts at all', { name: PACKAGE }],
  ])('fails naming the package when it %s', async (_shape, pkg) => {
    const result = await runStep(pkg);
    expect(result).toEqual({
      code: 1,
      stdout: '',
      stderr: `::error::gco-d1-ci: ${PACKAGE} declares neither build nor lint:tsc; add lint:tsc (tsc --noEmit -p .)\n`,
    });
  });

  it('never skips a missing script with --if-present', async () => {
    expect(await schemaStep()).not.toContain('--if-present');
  });
});
