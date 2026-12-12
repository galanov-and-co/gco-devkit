import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  killProcessGroup,
  liveProcessGroupPids,
  reapChildProcessGroups,
  trackProcessGroup,
  untrackProcessGroup,
} from '../acceptance/harness/exec.js';
import { fixtureContext } from './engine/template-fixture.js';
import { renderTemplate } from './engine/template.js';

/**
 * What the rendered `scan:secrets:staged` DOES, not how it is spelt
 * (gco-devkit#570). `secret-scan-invocation.test.ts` pins the wording; it stayed
 * green while Docker Desktop's file share served the container a stale
 * `.git/index` and the scan passed a staged credential.
 *
 * The rendered script runs whole under host `sh`, with a `docker` shim first on
 * `PATH`. The shim takes the in-container body from its own argv and runs it with
 * host `sh` in the host directory the `-w` mount names. The body's environment is
 * `env -i` plus the rendered `-e` arguments, as the host shell expanded them, and
 * a `PATH` for the `gitleaks` shim: nothing the host step inherited and nothing
 * this file sets. A dropped forward (`-e GL_STATE_ID`) or a host identity that
 * reads the wrong index therefore shows here as it would in Docker.
 *
 * The `gitleaks` shim writes an invocation marker, runs `git diff --cached`, and
 * behaves like `ghcr.io/gitleaks/gitleaks:v8.30.1`: on a git error it prints
 * `ERR [git] <stderr>` and exits 0 (measured against that release); on the fixture
 * it prints `leaks found: 1` and exits 1; otherwise `no leaks found`, exit 0.
 *
 * A stale view is simulated where the container would meet it: a harness hook
 * runs after the host step handed `docker` its arguments and before the body
 * starts, and swaps the file under the forwarded path. A scanner hook runs
 * inside the `gitleaks` shim before its `git diff`: an index writer that lands
 * after the identity matched (cell (i)), or a scanner that answers in a shape
 * the body must still judge (cells (j), (k)).
 *
 * The body runs under the host's `/bin/sh` with the host's `grep`, `mktemp` and
 * `sleep`, except where a cell puts its own in the container's `PATH` (`mktemp`
 * in cell (l), a counting `sleep` in cell (b)); the image's busybox is
 * exercised only by the Docker legs in `run-lefthook.acceptance.test.ts`.
 */

const REFUSAL = /^scan:secrets:staged: the scan did not run - (.+)$/gm;
const MESSAGE = {
  index: 'the container did not see the index git handed the hook',
  gitRead: 'git could not read the repository inside the container',
  emptyIdentity: 'no staged-state identity reached the container',
  host: 'the index git handed the hook was not readable on the host',
  snapshot: 'no private copy of the index could be made inside the container',
} as const;
const BRANCH = 'work';
/**
 * How long one run of the script may take before the harness kills it. The
 * stale cells ((a), (c)) are the slowest: the body runs its whole 50 x 0.1 s
 * retry budget, some 300 short-lived processes, before it refuses, so their
 * time grows with CPU contention. Measured (gco-devkit#673): 96 CI runs of
 * (a) and (c) took 8.1 s median, 11.4 s p95, 16.9 s max, and one was killed
 * at the old 25 s; in a Linux container on 0.25 of a CPU shared with eight
 * busy loops they took 52-65 s (the scripted sweep) and up to 100 s (an
 * earlier sweep run by hand).
 */
const SCRIPT_TIMEOUT = 120_000;
/**
 * The budget of a whole cell: its sandbox plus one script run. Vitest fails a
 * cell that runs past it, however its run ended, so it stays above
 * SCRIPT_TIMEOUT: below it, a slow but correct run would fail again as in
 * gco-devkit#673, and a run past SCRIPT_TIMEOUT would lose runStaged's message.
 */
const CELL_TIMEOUT = SCRIPT_TIMEOUT + 30_000;

const DOCKER_SHIM = `
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const options = JSON.parse(process.env.GCO_DOCKER_SHIM_OPTIONS ?? '{}');
const argv = process.argv.slice(2);
const refuse = (why) => {
  process.stderr.write('docker shim: ' + why + '\\n');
  process.exit(97);
};
if (argv[0] !== 'run') refuse('only run is emulated');
const env = { PATH: options.containerPath };
const mounts = [];
let workdir;
let entrypoint;
let i = 1;
for (; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === '--rm') continue;
  if (arg === '-v') { const [host, container] = argv[++i].split(':'); mounts.push([host, container]); continue; }
  if (arg === '-w') { workdir = argv[++i]; continue; }
  if (arg === '-e') {
    const pair = argv[++i];
    const eq = pair.indexOf('=');
    if (eq < 0) refuse('a bare -e passthrough is not emulated: ' + pair);
    env[pair.slice(0, eq)] = pair.slice(eq + 1);
    continue;
  }
  if (arg === '--user') { i++; continue; }
  if (arg === '--entrypoint') { entrypoint = argv[++i]; continue; }
  if (arg.startsWith('-')) refuse('unknown flag ' + arg);
  break;
}
const cwd = mounts.find(([, container]) => container === workdir)?.[0];
if (cwd === undefined || entrypoint === undefined) refuse('no -w mount or no --entrypoint');
for (const name of options.dropEnv ?? []) delete env[name];
writeFileSync(options.containerMarker, JSON.stringify(Object.keys(env).sort()));
if (options.hook) spawnSync('/bin/sh', ['-c', options.hook], { cwd, stdio: 'ignore' });
const run = spawnSync(entrypoint, argv.slice(i + 1), { cwd, env, stdio: 'inherit' });
process.exit(run.status ?? 98);
`;

function gitleaksShim(scannerMarker: string, diffFile: string, fixture: string, scannerHook: string): string {
  return `#!/bin/sh
printf '%s\\n' "$*" > '${scannerMarker}'
if [ -f '${scannerHook}' ]; then . '${scannerHook}'; fi
err=$(git diff --cached 2>&1 >'${diffFile}'); ec=$?
if [ "$ec" -ne 0 ] || [ -n "$err" ]; then
  printf '%s\\n' "$err" | sed 's/^/6:00AM ERR [git] /' >&2
  echo '6:00AM ERR error="stderr is not empty"' >&2
  echo '6:00AM INF scanned ~0 bytes (0)' >&2
  echo '6:00AM INF no leaks found' >&2
  exit 0
fi
if grep -qF '${fixture}' '${diffFile}'; then echo '6:00AM WRN leaks found: 1' >&2; exit 1; fi
echo '6:00AM INF no leaks found' >&2
exit 0
`;
}

interface Sandbox {
  root: string;
  repo: string;
  preAddIndex: string;
  fixture: string;
  containerMarker: string;
  scannerMarker: string;
  scannerHook: string;
  dockerBin: string;
  containerBin: string;
  containerPath: string;
}

interface CellOptions {
  /** Extra host environment, as the hook inherited it. */
  hostEnv?: Record<string, string>;
  /** Runs between the host step and the in-container body. */
  hook?: string;
  /** Rendered `-e` names withheld from the body (cell (e) only). */
  dropEnv?: string[];
  /** Sourced by the `gitleaks` shim before its `git diff`. */
  scannerHook?: string;
  /** Overrides SCRIPT_TIMEOUT (the timeout cell only). */
  timeout?: number;
}

interface Outcome {
  status: number;
  stderr: string;
  refusals: string[];
  containerRan: boolean;
  scannerRan: boolean;
  leaksFound: boolean;
}

let stagedScript = '';
let gitDirectory = '';
const sandboxes: string[] = [];

beforeAll(async () => {
  const rendered = await renderTemplate(
    path.resolve(import.meta.dirname, '../templates/root/package.json.eta'),
    fixtureContext,
  );
  stagedScript = (JSON.parse(rendered) as { scripts: Record<string, string> }).scripts['scan:secrets:staged'] ?? '';
  expect(stagedScript).toContain('docker run');
  gitDirectory = path.dirname(execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim());
});

afterEach(async () => {
  // A cell vitest timed out leaves its run going.
  for (const pid of liveProcessGroupPids()) {
    killProcessGroup(pid);
    await groupGone(pid);
    untrackProcessGroup(pid);
  }
  for (const root of sandboxes.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * Wait until signal 0 to `target` fails, for at most 5 s, and say whether it
 * did. A killed process still answers signal 0 until it is reaped. On macOS a
 * group can stop answering while a killed member still does, so each process
 * is waited out on its own as well. The same bound as `groupGone` in
 * `cli.e2e.test.ts`.
 */
async function signalFails(target: number): Promise<boolean> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      process.kill(target, 0);
    } catch {
      return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise((done) => setTimeout(done, 20));
  }
}

/** Wait until the group `pid` leads has no member left (see `signalFails`). */
async function groupGone(pid: number): Promise<void> {
  await signalFails(-pid);
}

/** Wait until process `pid` is gone, reaped included (see `signalFails`). */
const pidGone = (pid: number): Promise<boolean> => signalFails(pid);

function hostEnvironment(root: string): Record<string, string> {
  // Nothing git-shaped leaks in from the process running the suite (a hook's
  // GIT_DIR or GIT_INDEX_FILE would retarget every command below).
  return { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1' };
}

// `maintenance.auto=false`: from git 2.54 a commit starts a detached `git maintenance run --auto` whose repack writes
// into `.git/objects` after the commit has returned, racing `afterEach`'s deletion of the sandbox.
function git(sandbox: Sandbox, args: string[], cwd = sandbox.repo): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'maintenance.auto=false', ...args], {
    cwd,
    env: hostEnvironment(sandbox.root),
    encoding: 'utf8',
  });
}

/**
 * A repository with one committed file (unless `unborn`), the index saved as it
 * was before the fixture was staged, and the fixture staged.
 */
function makeSandbox({ unborn = false, stageFixture = true } = {}): Sandbox {
  const root = mkdtempSync(path.join(tmpdir(), 'gco-staged-scan-'));
  sandboxes.push(root);
  const repo = path.join(root, 'repo');
  const dockerBin = path.join(root, 'host-bin');
  const containerBin = path.join(root, 'container-bin');
  for (const dir of [repo, dockerBin, containerBin]) mkdirSync(dir);
  const sandbox: Sandbox = {
    root,
    repo,
    preAddIndex: path.join(root, 'pre-add-index'),
    fixture: `FIXTURE-${randomUUID()}`,
    containerMarker: path.join(root, 'container-ran'),
    scannerMarker: path.join(root, 'scanner-ran'),
    scannerHook: path.join(root, 'scanner-hook'),
    dockerBin,
    containerBin,
    containerPath: [containerBin, gitDirectory, '/usr/bin', '/bin'].join(':'),
  };

  writeFileSync(path.join(dockerBin, 'docker-shim.mjs'), DOCKER_SHIM);
  writeFileSync(
    path.join(dockerBin, 'docker'),
    `#!/bin/sh\nexec '${process.execPath}' '${path.join(dockerBin, 'docker-shim.mjs')}' "$@"\n`,
  );
  chmodSync(path.join(dockerBin, 'docker'), 0o755);
  writeFileSync(
    path.join(containerBin, 'gitleaks'),
    gitleaksShim(sandbox.scannerMarker, path.join(root, 'diff'), sandbox.fixture, sandbox.scannerHook),
  );
  chmodSync(path.join(containerBin, 'gitleaks'), 0o755);

  git(sandbox, ['init', '-q', '-b', BRANCH]);
  if (!unborn) {
    writeFileSync(path.join(repo, 'README.md'), 'committed\n');
    git(sandbox, ['add', 'README.md']);
    git(sandbox, ['commit', '-q', '-m', 'init']);
  }
  writeFileSync(path.join(repo, 'probe.txt'), 'clean\n');
  git(sandbox, ['add', 'probe.txt']);
  copyFileSync(path.join(repo, '.git/index'), sandbox.preAddIndex);
  writeFileSync(path.join(repo, 'secret.txt'), stageFixture ? `token = "${sandbox.fixture}"\n` : 'still clean\n');
  git(sandbox, ['add', 'secret.txt']);
  return sandbox;
}

async function runStaged(sandbox: Sandbox, options: CellOptions = {}): Promise<Outcome> {
  if (options.scannerHook !== undefined) writeFileSync(sandbox.scannerHook, options.scannerHook);
  const shimOptions = {
    containerPath: sandbox.containerPath,
    containerMarker: sandbox.containerMarker,
    hook: options.hook,
    dropEnv: options.dropEnv,
  };
  const timeout = options.timeout ?? SCRIPT_TIMEOUT;
  const started = performance.now();
  // A process group of its own, killed whole on timeout: killing only
  // `/bin/sh` would leave the docker shim and the body's retry loop running
  // in the sandbox `afterEach` removes. `detached` also takes the run out of
  // reach of a terminal Ctrl-C, so the group is enrolled with the reapers
  // `exec.ts` installs for SIGINT, SIGTERM and exit. The pattern of `runTree`
  // in `cli.e2e.test.ts`.
  const child = spawn('/bin/sh', ['-c', stagedScript], {
    cwd: sandbox.repo,
    env: {
      ...hostEnvironment(sandbox.root),
      PATH: `${sandbox.dockerBin}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
      GCO_DOCKER_SHIM_OPTIONS: JSON.stringify(shimOptions),
      // At job end, cancelled jobs included, the Actions runner kills every
      // process that carries the job's RUNNER_TRACKING_ID.
      ...(process.env['RUNNER_TRACKING_ID'] === undefined ? {} : { RUNNER_TRACKING_ID: process.env['RUNNER_TRACKING_ID'] }),
      ...options.hostEnv,
    },
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const { pid } = child;
  if (pid !== undefined) trackProcessGroup(pid);
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (pid === undefined) child.kill('SIGKILL');
    else killProcessGroup(pid);
  }, timeout);
  const { code, signal } = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.on('error', reject);
      child.on('close', (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal }));
    },
  ).finally(() => clearTimeout(timer));
  const elapsed = Math.round(performance.now() - started);
  if (pid !== undefined) {
    // Anything of the run still going once `/bin/sh` closed.
    killProcessGroup(pid);
    await groupGone(pid);
    untrackProcessGroup(pid);
  }
  // A killed run has no exit status, so it would read as a run that never
  // printed its refusal (gco-devkit#673). Say what happened instead.
  if (timedOut) {
    throw new Error(
      `scan:secrets:staged was killed by the harness timeout of ${timeout} ms after ${elapsed} ms; stderr so far:\n${stderr}`,
    );
  }
  if (code === null) {
    throw new Error(
      `scan:secrets:staged was killed by ${signal ?? 'an unknown signal'} after ${elapsed} ms; stderr so far:\n${stderr}`,
    );
  }
  return {
    status: code,
    stderr,
    refusals: [...stderr.matchAll(REFUSAL)].map((match) => match[1] ?? ''),
    containerRan: existsSync(sandbox.containerMarker),
    scannerRan: existsSync(sandbox.scannerMarker),
    leaksFound: /\bleaks found: 1$/m.test(stderr),
  };
}

const q = (value: string): string => `'${value}'`;

/**
 * A host `git` that stalls the script at its first command, with a child of
 * its own. Its command-substitution subshell holds stderr open, so a kill that
 * missed the tree would leave the run open until the child's 60 s sleep ends.
 * `>` creates the pids file empty before `echo` writes it, so a reader that
 * polls it waits for both pids (`writtenPids`).
 */
function makeStall(sandbox: Sandbox): { hostEnv: Record<string, string>; pids: string } {
  const stallBin = path.join(sandbox.root, 'stall-bin');
  const pids = path.join(sandbox.root, 'stall-pids');
  mkdirSync(stallBin);
  writeFileSync(path.join(stallBin, 'git'), `#!/bin/sh\nsleep 60 &\necho "$$ $!" > ${q(pids)}\nwait\n`);
  chmodSync(path.join(stallBin, 'git'), 0o755);
  return { hostEnv: { PATH: `${stallBin}:${process.env['PATH'] ?? '/usr/bin:/bin'}` }, pids };
}

/** The pids the stall's pids file holds so far, in full. */
function writtenPids(pids: string): number[] {
  if (!existsSync(pids)) return [];
  const stalled = readFileSync(pids, 'utf8').trim().split(' ').map(Number);
  return stalled.length === 2 && stalled.every((pid) => pid > 0) ? stalled : [];
}

/** The stall's two pids, the stalled `git` and its child, read after the run ended. */
function stalledPids(pids: string): number[] {
  expect(
    existsSync(pids),
    'the stall never started before the run ended, so this cell proves nothing',
  ).toBe(true);
  const written = readFileSync(pids, 'utf8');
  const stalled = written.trim().split(' ').map(Number);
  expect(
    stalled.length === 2 && stalled.every((pid) => pid > 0),
    `the stall's pids file was read incomplete (${JSON.stringify(written)})`,
  ).toBe(true);
  return stalled;
}


/** Swap the index under the forwarded path for the pre-add copy: the stale view. */
function staleIndexHook(sandbox: Sandbox): string {
  const index = path.join(sandbox.repo, '.git/index');
  return `cp ${q(index)} ${q(path.join(sandbox.root, 'real-index'))} && cp ${q(sandbox.preAddIndex)} ${q(index)}`;
}

function expectScanned(outcome: Outcome, { leaks }: { leaks: boolean }): void {
  expect(outcome.refusals, outcome.stderr).toEqual([]);
  expect(outcome.scannerRan, outcome.stderr).toBe(true);
  expect(outcome.leaksFound, outcome.stderr).toBe(leaks);
  expect(outcome.status, outcome.stderr).toBe(leaks ? 1 : 0);
}

function expectRefused(outcome: Outcome, message: string, { scannerRan = false } = {}): void {
  expect(outcome.status, outcome.stderr).not.toBe(0);
  expect(outcome.refusals, outcome.stderr).toEqual([message]);
  expect(outcome.scannerRan, outcome.stderr).toBe(scannerRan);
}

describe('scan:secrets:staged, run against the staged state git handed the hook', { timeout: CELL_TIMEOUT }, () => {
  it('positive control: a matching index scans, and the scanner sees the staged fixture', async () => {
    const sandbox = makeSandbox();

    expectScanned(await runStaged(sandbox), { leaks: true });
  });

  it('positive control, clean: a matching clean index scans and passes', async () => {
    const sandbox = makeSandbox({ stageFixture: false });

    expectScanned(await runStaged(sandbox), { leaks: false });
  });

  it(
    '(a) a stale index that never heals is refused, and the scanner never runs',
    async () => {
      const sandbox = makeSandbox();

      expectRefused(await runStaged(sandbox, { hook: staleIndexHook(sandbox) }), MESSAGE.index);
    },
  );

  it(
    '(b) a stale index that heals within the budget is scanned once it heals',
    async () => {
      const sandbox = makeSandbox();
      const index = path.join(sandbox.repo, '.git/index');
      const healed = `${index}.heal`;
      const calls = path.join(sandbox.root, 'sleep-calls');
      const healDone = path.join(sandbox.root, 'heal-done');
      // A counting `sleep` on the container's PATH heals the index in the
      // foreground of its third call, so the heal lands inside the budget however
      // slow the host is, and nothing of it outlives the run.
      writeFileSync(
        path.join(sandbox.containerBin, 'sleep'),
        `#!/bin/sh
n=$(($(cat ${q(calls)} 2>/dev/null || echo 0) + 1))
echo "$n" > ${q(calls)}
if [ "$n" -eq 3 ]; then cp ${q(path.join(sandbox.root, 'real-index'))} ${q(healed)} && mv ${q(healed)} ${q(index)} && : > ${q(healDone)} || exit 1; fi
exec /bin/sleep "$@"
`,
      );
      chmodSync(path.join(sandbox.containerBin, 'sleep'), 0o755);

      const outcome = await runStaged(sandbox, { hook: staleIndexHook(sandbox) });
      const called = existsSync(calls) ? Number(readFileSync(calls, 'utf8')) : 0;
      expect(
        called >= 3 || outcome.refusals.length === 0,
        `the body refused after calling the counting sleep ${called} times, so this cell's heal never ran`,
      ).toBe(true);
      expect(
        called < 3 || existsSync(healDone),
        `the counting sleep was called ${called} times but this cell's heal did not complete`,
      ).toBe(true);
      expectScanned(outcome, { leaks: true });
      // The heal runs on the third call, so a scan with the leak after fewer
      // calls means the index healed some other way. More calls are accepted: a
      // body that keeps retrying after the index matched costs time, not
      // correctness, and is not caught here.
      expect(called, 'the body called the counting sleep fewer than three times before the scan').toBeGreaterThanOrEqual(3);
    },
  );

  it(
    '(c) a stale branch ref (HEAD unborn in the container) is refused, never scanned against the empty tree',
    async () => {
      const sandbox = makeSandbox();
      const reference = path.join(sandbox.repo, '.git/refs/heads', BRANCH);
      expect(existsSync(reference)).toBe(true);

      expectRefused(await runStaged(sandbox, { hook: `rm ${q(reference)}` }), MESSAGE.index);
    },
  );

  it('(d) a git read error after the identity matches is refused, whatever the scanner exits', async () => {
    const sandbox = makeSandbox();
    const blob = git(sandbox, ['rev-parse', ':secret.txt']).trim();
    const object = path.join(sandbox.repo, '.git/objects', blob.slice(0, 2), blob.slice(2));
    expect(existsSync(object)).toBe(true);
    rmSync(object);
    // git diff reuses a work-tree file whose stat matches the index entry instead
    // of reading the blob, so the staged copy is the only one left to read. The
    // Docker leg (run-lefthook Leg D) cannot remove the file under lefthook, so it
    // removes HEAD's blob instead, which no work-tree file can stand in for.
    rmSync(path.join(sandbox.repo, 'secret.txt'));

    expectRefused(await runStaged(sandbox), MESSAGE.gitRead, { scannerRan: true });
  });

  it('(e) no staged-state identity in the container is refused at once', async () => {
    const sandbox = makeSandbox();

    expectRefused(await runStaged(sandbox, { dropEnv: ['GL_STATE_ID'] }), MESSAGE.emptyIdentity);
  });

  it('(f) an index the host cannot read is refused before any container runs', async () => {
    const sandbox = makeSandbox();
    const outcome = await runStaged(sandbox, {
      hostEnv: { GIT_INDEX_FILE: path.join(sandbox.repo, '.git/missing-index') },
    });

    expectRefused(outcome, MESSAGE.host);
    expect(outcome.containerRan, outcome.stderr).toBe(false);
  });

  it(
    '(g) an inherited empty GIT_INDEX_FILE is treated as unset on the host too',
    async () => {
      const sandbox = makeSandbox();

      expectScanned(await runStaged(sandbox, { hostEnv: { GIT_INDEX_FILE: '' } }), { leaks: true });
    },
  );

  it.each([
    ['swaps the pre-add index in', (sandbox: Sandbox) => `cp ${q(sandbox.preAddIndex)} ${q(path.join(sandbox.repo, '.git/index'))}`],
    // What Docker Desktop's stale view hands git after a rename: ENOENT, which
    // git reads as an empty index without an error.
    ['removes the index', (sandbox: Sandbox) => `rm ${q(path.join(sandbox.repo, '.git/index'))}`],
  ])(
    '(i) an index writer that %s after the identity matched still leaves the staged fixture scanned',
    async (_name, writer) => {
      const sandbox = makeSandbox();

      expectScanned(await runStaged(sandbox, { scannerHook: `${writer(sandbox)}\n` }), { leaks: true });
    },
  );

  it('(j) a scanner that exits 2 blocks the commit with its own status', async () => {
    const sandbox = makeSandbox({ stageFixture: false });
    const outcome = await runStaged(sandbox, { scannerHook: "echo '6:00AM WRN unexpected' >&2; exit 2\n" });

    expect(outcome.refusals, outcome.stderr).toEqual([]);
    expect(outcome.scannerRan, outcome.stderr).toBe(true);
    expect(outcome.status, outcome.stderr).toBe(2);
  });

  it('(k) a bare git `fatal:` line in the scanner output is refused, whatever the scanner exits', async () => {
    const sandbox = makeSandbox({ stageFixture: false });
    const outcome = await runStaged(sandbox, {
      scannerHook: "echo 'fatal: unable to read tree' >&2; echo '6:00AM INF no leaks found' >&2; exit 0\n",
    });

    expectRefused(outcome, MESSAGE.gitRead, { scannerRan: true });
  });

  it('(l) no private copy of the index is refused before the scanner runs', async () => {
    const sandbox = makeSandbox();
    const mktemp = path.join(sandbox.containerBin, 'mktemp');
    writeFileSync(mktemp, "#!/bin/sh\necho 'mktemp: No space left on device' >&2\nexit 1\n");
    chmodSync(mktemp, 0o755);

    expectRefused(await runStaged(sandbox), MESSAGE.snapshot);
  });

  it('harness: a run past its timeout fails as a timeout, never as a missing refusal, and leaves no process behind', async () => {
    const sandbox = makeSandbox();
    const stall = makeStall(sandbox);

    // The stall's pids file lands within 1.3 s at p99 and 1.6 s at most
    // (gco-devkit#1262, 150 runs on macOS); 3 s leaves it margin, and
    // stalledPids names a lost race.
    const failure = await runStaged(sandbox, { hostEnv: stall.hostEnv, timeout: 3_000 }).then(
      () => '',
      (error: unknown) => String(error),
    );

    const killed = /^Error: scan:secrets:staged was killed by the harness timeout of 3000 ms after (\d+) ms/.exec(failure);
    expect(killed, failure || 'the run finished instead of failing as a timeout').not.toBeNull();
    expect(Number(killed?.[1]), 'the run stayed open after the timeout fired').toBeLessThan(30_000);
    for (const pid of stalledPids(stall.pids)) expect(await pidGone(pid), `process ${pid} outlived the timeout`).toBe(true);
  });

  it('harness: a run in flight is enrolled with the reapers exec.ts runs on SIGINT, SIGTERM and exit', async () => {
    const sandbox = makeSandbox();
    const stall = makeStall(sandbox);
    const run = runStaged(sandbox, { hostEnv: stall.hostEnv }).then(
      () => '',
      (error: unknown) => String(error),
    );
    // 60 s leaves room for the slow whole-cell runs seen on a loaded macOS host
    // (gco-devkit#1262); the poll ends as soon as both pids are written.
    const deadline = Date.now() + 60_000;
    let stalled = writtenPids(stall.pids);
    while (stalled.length === 0 && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 20));
      stalled = writtenPids(stall.pids);
    }
    expect(
      stalled,
      existsSync(stall.pids)
        ? `the stall's pids file still held ${JSON.stringify(readFileSync(stall.pids, 'utf8'))}, not 2 pids, after 60 s`
        : 'the stall wrote no pids file within 60 s',
    ).toHaveLength(2);
    const group = Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(stalled[0])], { encoding: 'utf8' }).trim());

    expect(liveProcessGroupPids(), 'the run was not enrolled with the reapers').toContain(group);
    // What the SIGINT, SIGTERM and exit handlers call.
    reapChildProcessGroups();

    expect(await run).toMatch(/^Error: scan:secrets:staged was killed by SIGKILL after \d+ ms/);
    for (const pid of stalled) expect(await pidGone(pid), `process ${pid} outlived the reaper`).toBe(true);
  });

  it('harness: a run that exits leaves no process of its tree behind', async () => {
    const sandbox = makeSandbox();
    const straggler = path.join(sandbox.root, 'straggler-pid');

    expectScanned(
      await runStaged(sandbox, { hook: `sleep 60 >/dev/null 2>&1 & echo $! > ${q(straggler)}` }),
      { leaks: true },
    );
    const pid = Number(readFileSync(straggler, 'utf8'));
    expect(pid).toBeGreaterThan(0);
    expect(await pidGone(pid), `process ${pid} of the run outlived it`).toBe(true);
  });

  it("harness: a run carries the runner's RUNNER_TRACKING_ID, so the runner's job-end cleanup finds what it leaves", async () => {
    const sandbox = makeSandbox();
    const seen = path.join(sandbox.root, 'tracking-id');
    vi.stubEnv('RUNNER_TRACKING_ID', 'github_harness-check');
    try {
      expectScanned(await runStaged(sandbox, { hook: `printf %s "$RUNNER_TRACKING_ID" > ${q(seen)}` }), { leaks: true });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(readFileSync(seen, 'utf8'), 'the run did not carry RUNNER_TRACKING_ID').toBe('github_harness-check');
  });

  it(
    '(h) a root commit (HEAD unborn on both sides) scans the staged fixture',
    async () => {
      const sandbox = makeSandbox({ unborn: true });

      expectScanned(await runStaged(sandbox), { leaks: true });
    },
  );
});
