/**
 * UNIT — `gco-e2e-ci.yml` serves the frontend's production build when a caller
 * names a port (`production-port`), and does nothing new when it does not.
 *
 * Two halves. The structural half reads the workflow: the input, the three steps'
 * conditions, their order and what they hand to the tests. The executed half runs
 * the serve and stop step bodies under the runner's `run:` shell, with `pnpm` replaced
 * by a stub that starts a local HTTP server in a CHILD process, as `pnpm exec`
 * starts wrangler and wrangler starts workerd. It shows that the serve step waits
 * for an answer and exports `PRODUCTION_URL`, that it starts nothing on a port
 * something else holds, and that the stop step leaves nothing listening.
 *
 * Not checked here: that `wrangler dev --local` serves a real `dist/`. That is the
 * caller's run of the workflow.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-e2e-ci.yml');

const INPUT = 'production-port';
const ENABLED = `inputs.${INPUT} != ''`;
const SERVE = 'Serve production build';
const STOP = 'Stop production build server';
const UPLOAD = 'Upload production server log';
const RUN_TESTS = 'Run E2E Tests';
const BUILD = 'Build frontend';
/** The build directory. */
const BUILD_DIRECTORY = '${{ inputs.website-path }}';
/**
 * Wrangler 4.124.0 logs a generic error's message at `error` and its stack at `debug`
 * (`wrangler-dist/cli.js` 479071-479076), and inspects the error its dev environment emits, with
 * its `cause`, at `debug` only (479856-479859). It exits at once when `main` fails
 * (487061-487064), so its asynchronously appended debug file can miss them; at `debug` they
 * reach the server log this job uploads.
 */
const WRANGLER_LOG_LEVEL = 'WRANGLER_LOG=debug';

interface Step {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
  'working-directory'?: string;
}

interface Workflow {
  on: { workflow_call: { inputs: Record<string, Record<string, unknown>> } };
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  env?: Record<string, string>;
  jobs: Record<string, { env?: Record<string, string>; steps?: Step[] }>;
}

async function workflow(): Promise<Workflow> {
  return parseYaml(await readFile(WORKFLOW, 'utf-8')) as Workflow;
}

async function e2eSteps(): Promise<Step[]> {
  return (await workflow()).jobs['e2e_tests']?.steps ?? [];
}

async function step(name: string): Promise<Step> {
  const found = (await e2eSteps()).filter((entry) => entry.name === name);
  expect(found, `e2e_tests has ${found.length} steps named "${name}"`).toHaveLength(1);
  return found[0]!;
}

describe('gco-e2e-ci — website-path', () => {
  it('declares one website directory input, optional and empty by default', async () => {
    const inputs = (await workflow()).on.workflow_call.inputs;

    expect(inputs['website-path']).toMatchObject({ required: false, type: 'string', default: '' });
    // The directory inputs; `stack-health-path` is a URL path.
    const directories = Object.keys(inputs).filter((name) => name.endsWith('-path') && name !== 'stack-health-path');
    expect(directories.sort()).toEqual(['e2e-path', 'website-path']);
  });

  it('builds in website-path, and only when it is set', async () => {
    const build = await step(BUILD);

    expect(build.if).toBe("inputs.website-path != ''");
    expect(build['working-directory']).toBe(BUILD_DIRECTORY);
  });

  it('keys the concurrency group on website-path, so two matrix legs never share one', async () => {
    const concurrency = (await workflow()).concurrency;

    expect(concurrency).toEqual({
      group: 'e2e-${{ inputs.website-path }}-${{ github.ref }}',
      'cancel-in-progress': true,
    });
    const group = (website: string): string =>
      (concurrency?.group ?? '')
        .replace('${{ inputs.website-path }}', website)
        .replace('${{ github.ref }}', 'refs/pull/1/merge');
    const callers = [group(''), group('website/a'), group('website/b')];
    expect(new Set(callers).size).toBe(callers.length);
  });
});

describe('gco-e2e-ci — the production-port input and its three steps', () => {
  it('declares one optional input, off by default', async () => {
    const inputs = (await workflow()).on.workflow_call.inputs;

    expect(inputs[INPUT]).toMatchObject({ required: false, type: 'string', default: '' });
    expect(typeof inputs[INPUT]?.['description']).toBe('string');
  });

  it('serves in the website directory, only when the input is set, from the step’s own env', async () => {
    const serve = await step(SERVE);

    expect(serve.if).toBe(ENABLED);
    expect(serve['working-directory']).toBe(BUILD_DIRECTORY);
    expect(serve.env).toEqual({ PRODUCTION_PORT: `\${{ inputs.${INPUT} }}` });
    // The input reaches the shell as a variable, never as text in the script.
    expect(serve.run).not.toContain('${{');
    expect(serve.run).toContain('pnpm exec wrangler dev --local --port "$PRODUCTION_PORT"');
  });

  it('starts wrangler at debug level, on the line that starts it', async () => {
    const serve = await step(SERVE);
    const start = (serve.run ?? '').split('\n').filter((line) => line.includes('wrangler dev'));

    expect(start).toHaveLength(1);
    expect(start[0]).toMatch(new RegExp(`^${WRANGLER_LOG_LEVEL} nohup pnpm exec wrangler dev `));
  });

  it('runs after the frontend build and before the tests, and stops after them', async () => {
    const names = (await e2eSteps()).map((entry) => entry.name ?? '');
    const at = (name: string): number => {
      expect(names, `e2e_tests has no "${name}" step`).toContain(name);
      return names.indexOf(name);
    };

    expect(at(BUILD)).toBeLessThan(at(SERVE));
    // After the stack is up: the serve step's busy-port check then sees a stack that took the port.
    expect(at('Wait for stack health')).toBeLessThan(at(SERVE));
    expect(at(SERVE)).toBeLessThan(at(RUN_TESTS));
    expect(at(RUN_TESTS)).toBeLessThan(at(STOP));
    expect(at(STOP)).toBeLessThan(at(UPLOAD));
    expect(at(STOP)).toBeLessThan(at('Tear down stack'));
  });

  it('stops the server on every outcome, and uploads its log when the job failed or was cancelled', async () => {
    const stop = await step(STOP);
    const upload = await step(UPLOAD);

    expect(stop.if).toBe(`always() && ${ENABLED}`);
    expect(stop.env).toEqual({ PRODUCTION_PORT: `\${{ inputs.${INPUT} }}` });
    expect(stop.run).not.toContain('${{');
    // `failure()` alone is false on a cancelled job.
    expect(upload.if).toBe(`(failure() || cancelled()) && ${ENABLED}`);
    expect(upload.uses ?? '').toMatch(/^actions\/upload-artifact@/);
    expect(upload.with?.['path']).toBe('${{ runner.temp }}/production-server.log');
  });

  it('hands PRODUCTION_URL to the tests through GITHUB_ENV, and no `env:` block names it', async () => {
    // An `env:` mapping exists whether or not the input is set. Unset, it would give
    // the tests an EMPTY `PRODUCTION_URL`, and a suite that skips its production
    // tests on an undefined variable would run them against no server.
    const doc = await workflow();
    const blocks = [
      doc.env,
      ...Object.values(doc.jobs).flatMap((job) => [
        job.env,
        ...(job.steps ?? []).map((entry) => entry.env),
      ]),
    ];
    // Denominator: the walk reaches step-level blocks.
    expect(blocks.filter(Boolean).length).toBeGreaterThan(2);
    expect(blocks.filter((block) => block && 'PRODUCTION_URL' in block)).toEqual([]);

    expect((await step(SERVE)).run).toContain('echo "PRODUCTION_URL=${URL}" >> "$GITHUB_ENV"');
  });
});

/**
 * The runner's shell for a `run:` with no `shell:` key, as this workflow's are, minus the `{0}`
 * script path: nightale job 115457645286 logs `shell: /usr/bin/bash -e {0}` on the serve step.
 * `bash --noprofile --norc -eo pipefail` is what `shell: bash` gives, and is not used here.
 */
const STEP_SHELL = ['bash', '-e', '-c'] as const;

/**
 * The stand-in for `pnpm exec wrangler dev`. It records its arguments and its
 * working directory, then starts the listener as a child and waits for it, so a
 * stop that signalled this script alone would leave the listener running. The
 * listener's own PID goes to a file, for this file's cleanup.
 */
const PNPM_STUB = `#!/bin/sh
echo "PNPM-ARGS $*"
echo "PNPM-CWD $(pwd)"
echo "PNPM-WRANGLER_LOG \${WRANGLER_LOG:-unset}"
if [ -n "\${STUB_EXIT:-}" ]; then
  echo "STUB-SERVER-FAILED"
  exit "$STUB_EXIT"
fi
for last; do :; done
node -e '
  require("node:http")
    .createServer((req, res) => { res.statusCode = 302; res.end(); })
    .listen(Number(process.argv[1]), "127.0.0.1");
' "$last" &
echo "$!" > "$(dirname "$0")/listener.pid"
wait
`;

const created: string[] = [];

afterEach(async () => {
  for (const dir of created.splice(0)) {
    // A case whose stop failed, or never ran, must not leave a listener behind.
    const pid = Number(await readFile(path.join(dir, 'bin/listener.pid'), 'utf-8').catch(() => ''));
    if (pid > 0) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone: the stop step did its work.
      }
    }
    await rm(dir, { recursive: true, force: true });
  }
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

/** Whether anything accepts a connection on the port. */
function answers(port: number): boolean {
  return (
    spawnSync('curl', ['-s', '-o', '/dev/null', '--max-time', '2', `http://127.0.0.1:${port}/`])
      .status === 0
  );
}

/** A runner's view of one job: a temp directory, a frontend with a `dist/`, and the stub. */
async function makeJob(options: { dist?: boolean } = {}): Promise<{ dir: string; port: number }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gco-prod-'));
  const port = await freePort();
  created.push(dir);
  await mkdir(path.join(dir, 'bin'));
  await mkdir(path.join(dir, 'runner-temp'));
  await mkdir(path.join(dir, 'frontend'));
  if (options.dist !== false) await mkdir(path.join(dir, 'frontend/dist'));
  await writeFile(path.join(dir, 'bin/pnpm'), PNPM_STUB, { mode: 0o755 });
  await writeFile(path.join(dir, 'github-env'), '', 'utf-8');
  return { dir, port };
}

function stepEnv(dir: string, port: number | string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${path.join(dir, 'bin')}:${process.env['PATH'] ?? ''}`,
    RUNNER_TEMP: path.join(dir, 'runner-temp'),
    GITHUB_ENV: path.join(dir, 'github-env'),
    PRODUCTION_PORT: String(port),
  };
  // Only the step's start line may set it: an ambient value would pass the executed case alone.
  delete env['WRANGLER_LOG'];
  return env;
}

/** `runStep` without blocking this process, for a case that itself serves the port. */
async function runStepAsync(
  name: string,
  dir: string,
  port: number,
): Promise<{ status: number; out: string }> {
  const [shell, ...flags] = STEP_SHELL;
  const child = spawn(shell, [...flags, (await step(name)).run ?? ''], {
    cwd: path.join(dir, 'frontend'),
    env: stepEnv(dir, port),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
  const status = await new Promise<number>((resolve) =>
    child.on('close', (code) => resolve(code ?? -1)),
  );
  return { status, out };
}

async function runStep(
  name: string,
  dir: string,
  port: number | string,
  extraEnv: Record<string, string> = {},
): Promise<{ status: number; out: string }> {
  const [shell, ...flags] = STEP_SHELL;
  const result = spawnSync(shell, [...flags, (await step(name)).run ?? ''], {
    cwd: path.join(dir, 'frontend'),
    encoding: 'utf-8',
    timeout: 60_000,
    env: { ...stepEnv(dir, port), ...extraEnv },
  });
  return { status: result.status ?? -1, out: `${result.stdout}${result.stderr}` };
}

describe('gco-e2e-ci — the serve and stop steps, executed', () => {
  it('serves, exports PRODUCTION_URL once the server answers, and stops every process', async () => {
    const { dir, port } = await makeJob();
    // Control: nothing listens before the step.
    expect(answers(port)).toBe(false);

    const served = await runStep(SERVE, dir, port);
    expect(served.out).toContain(`http://localhost:${port}`);
    expect(served.status).toBe(0);
    expect(answers(port)).toBe(true);
    expect(await readFile(path.join(dir, 'github-env'), 'utf-8')).toBe(
      `PRODUCTION_URL=http://localhost:${port}\n`,
    );
    const log = await readFile(path.join(dir, 'runner-temp/production-server.log'), 'utf-8');
    expect(log).toContain(`PNPM-ARGS exec wrangler dev --local --port ${port}`);
    expect(log).toMatch(/PNPM-CWD .*\/frontend\n/);
    expect(log).toContain(`PNPM-${WRANGLER_LOG_LEVEL.replace('=', ' ')}\n`);

    const stopped = await runStep(STOP, dir, port);
    expect(stopped.status).toBe(0);
    expect(answers(port)).toBe(false);
  }, 60_000);

  it('fails, prints the server log and exports nothing when the server exits', async () => {
    const { dir, port } = await makeJob();

    const served = await runStep(SERVE, dir, port, { STUB_EXIT: '7' });
    expect(served.status).not.toBe(0);
    expect(served.out).toContain('STUB-SERVER-FAILED');
    expect(await readFile(path.join(dir, 'github-env'), 'utf-8')).toBe('');
    // The stop step still runs (`always()`), and has nothing left to stop.
    expect((await runStep(STOP, dir, port)).status).toBe(0);
  }, 60_000);

  it('fails, naming the port, and starts nothing when something already answers on it', async () => {
    const { dir, port } = await makeJob();
    const foreign = createHttpServer((_request, response) => response.end('foreign'));
    await new Promise<void>((resolve) => foreign.listen(port, '127.0.0.1', resolve));
    try {
      // `spawnSync` would block the listener above, so this case runs the step asynchronously.
      const served = await runStepAsync(SERVE, dir, port);

      expect(served.out).toContain(`port ${port}`);
      expect(served.status).not.toBe(0);
      expect(await readFile(path.join(dir, 'github-env'), 'utf-8')).toBe('');
      // Nothing was started: no PID for the stop step, and the stub never ran.
      expect(existsSync(path.join(dir, 'runner-temp/production-server.pid'))).toBe(false);
      expect(existsSync(path.join(dir, 'bin/listener.pid'))).toBe(false);
    } finally {
      await new Promise((resolve) => foreign.close(resolve));
    }
  }, 60_000);

  it('fails before it starts anything on a port that is not a number, or with no dist/', async () => {
    for (const port of ['', '80a', '8788; id']) {
      const { dir } = await makeJob();
      const served = await runStep(SERVE, dir, port);
      expect(served.status, `port '${port}'`).not.toBe(0);
      expect(served.out).toContain('production-port');
      expect(served.out).not.toContain('PNPM-ARGS');
    }

    const { dir, port } = await makeJob({ dist: false });
    const served = await runStep(SERVE, dir, port);
    expect(served.status).not.toBe(0);
    expect(served.out).toContain('dist/');
    expect(answers(port)).toBe(false);
  }, 60_000);

  it('serves a website with cloudflare.config.ts by astro preview, and stops it the same way', async () => {
    const { dir, port } = await makeJob();
    await writeFile(path.join(dir, 'frontend/cloudflare.config.ts'), 'export default {};\n');

    const served = await runStep(SERVE, dir, port);
    expect(served.status, served.out).toBe(0);
    expect(served.out).toContain('serving the build with astro preview');
    expect(answers(port)).toBe(true);
    const log = await readFile(path.join(dir, 'runner-temp/production-server.log'), 'utf-8');
    expect(log).toContain(`PNPM-ARGS exec astro preview --port ${port}\n`);
    expect(log).not.toContain('wrangler');
    expect(await readFile(path.join(dir, 'github-env'), 'utf-8')).toBe(`PRODUCTION_URL=http://localhost:${port}\n`);

    expect((await runStep(STOP, dir, port)).status).toBe(0);
    expect(answers(port)).toBe(false);
  }, 60_000);

  it('stops cleanly when the serve step never wrote a PID', async () => {
    const { dir, port } = await makeJob();

    expect((await runStep(STOP, dir, port)).status).toBe(0);
  });
});
