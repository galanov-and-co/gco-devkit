import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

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
 * `ERR [git] <stderr>` and exits 0 (measured, plan review-1 M-1); on the fixture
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
 * `sleep`; the image's busybox is exercised only by the Docker legs in
 * `run-lefthook.acceptance.test.ts`.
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
 * at the old 25 s; in the CI runner image on 0.25 of a CPU shared with eight
 * busy loops they took 62-100 s.
 */
const SCRIPT_TIMEOUT = 120_000;
/**
 * One script run plus its sandbox. Vitest fails a synchronous test that
 * overran its timeout only after it returns, so this stays above
 * SCRIPT_TIMEOUT: a slow run then fails with runStaged's message, not vitest's.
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
}

interface Outcome {
  status: number | null;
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

afterEach(() => {
  for (const root of sandboxes.splice(0)) rmSync(root, { recursive: true, force: true });
});

function hostEnvironment(root: string): Record<string, string> {
  // Nothing git-shaped leaks in from the process running the suite (a hook's
  // GIT_DIR or GIT_INDEX_FILE would retarget every command below).
  return { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1' };
}

function git(sandbox: Sandbox, args: string[], cwd = sandbox.repo): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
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

function runStaged(sandbox: Sandbox, options: CellOptions = {}): Outcome {
  if (options.scannerHook !== undefined) writeFileSync(sandbox.scannerHook, options.scannerHook);
  const shimOptions = {
    containerPath: sandbox.containerPath,
    containerMarker: sandbox.containerMarker,
    hook: options.hook,
    dropEnv: options.dropEnv,
  };
  const started = performance.now();
  const run = spawnSync('/bin/sh', ['-c', stagedScript], {
    cwd: sandbox.repo,
    env: {
      ...hostEnvironment(sandbox.root),
      PATH: `${sandbox.dockerBin}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
      GCO_DOCKER_SHIM_OPTIONS: JSON.stringify(shimOptions),
      ...options.hostEnv,
    },
    encoding: 'utf8',
    timeout: SCRIPT_TIMEOUT,
  });
  const elapsed = Math.round(performance.now() - started);
  // A run the timeout killed exits with no status, so it would read as a run
  // that never printed its refusal (gco-devkit#673). Say what happened instead.
  if (run.error !== undefined || run.signal !== null) {
    const timedOut = run.error !== undefined && 'code' in run.error && run.error.code === 'ETIMEDOUT';
    const why = timedOut
      ? `was killed by the harness timeout of ${SCRIPT_TIMEOUT} ms after ${elapsed} ms`
      : `did not finish normally after ${elapsed} ms (signal ${run.signal ?? 'none'}, ${String(run.error ?? 'no error')})`;
    throw new Error(`scan:secrets:staged ${why}; stderr so far:\n${run.stderr ?? ''}`);
  }
  const stderr = run.stderr;
  return {
    status: run.status,
    stderr,
    refusals: [...stderr.matchAll(REFUSAL)].map((match) => match[1] ?? ''),
    containerRan: existsSync(sandbox.containerMarker),
    scannerRan: existsSync(sandbox.scannerMarker),
    leaksFound: /\bleaks found: 1$/m.test(stderr),
  };
}

const q = (value: string): string => `'${value}'`;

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
  it('positive control: a matching index scans, and the scanner sees the staged fixture', () => {
    const sandbox = makeSandbox();

    expectScanned(runStaged(sandbox), { leaks: true });
  });

  it('positive control, clean: a matching clean index scans and passes', () => {
    const sandbox = makeSandbox({ stageFixture: false });

    expectScanned(runStaged(sandbox), { leaks: false });
  });

  it(
    '(a) a stale index that never heals is refused, and the scanner never runs',
    () => {
      const sandbox = makeSandbox();

      expectRefused(runStaged(sandbox, { hook: staleIndexHook(sandbox) }), MESSAGE.index);
    },
  );

  it(
    '(b) a stale index that heals within the budget is scanned once it heals',
    () => {
      const sandbox = makeSandbox();
      const index = path.join(sandbox.repo, '.git/index');
      const healed = `${index}.heal`;
      // Heals after 1.5 s: well inside the 5 s budget, and after the unfixed body
      // has already scanned (it reached the scanner about 0.5 s after the hook,
      // measured on a loaded host, so the plan's 0.3 s healed before it looked).
      const heal = `(sleep 1.5; cp ${q(path.join(sandbox.root, 'real-index'))} ${q(healed)} && mv ${q(healed)} ${q(index)}) &`;

      expectScanned(runStaged(sandbox, { hook: `${staleIndexHook(sandbox)} && ${heal}` }), { leaks: true });
    },
  );

  it(
    '(c) a stale branch ref (HEAD unborn in the container) is refused, never scanned against the empty tree',
    () => {
      const sandbox = makeSandbox();
      const reference = path.join(sandbox.repo, '.git/refs/heads', BRANCH);
      expect(existsSync(reference)).toBe(true);

      expectRefused(runStaged(sandbox, { hook: `rm ${q(reference)}` }), MESSAGE.index);
    },
  );

  it('(d) a git read error after the identity matches is refused, whatever the scanner exits', () => {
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

    expectRefused(runStaged(sandbox), MESSAGE.gitRead, { scannerRan: true });
  });

  it('(e) no staged-state identity in the container is refused at once', () => {
    const sandbox = makeSandbox();

    expectRefused(runStaged(sandbox, { dropEnv: ['GL_STATE_ID'] }), MESSAGE.emptyIdentity);
  });

  it('(f) an index the host cannot read is refused before any container runs', () => {
    const sandbox = makeSandbox();
    const outcome = runStaged(sandbox, {
      hostEnv: { GIT_INDEX_FILE: path.join(sandbox.repo, '.git/missing-index') },
    });

    expectRefused(outcome, MESSAGE.host);
    expect(outcome.containerRan, outcome.stderr).toBe(false);
  });

  it(
    '(g) an inherited empty GIT_INDEX_FILE is treated as unset on the host too',
    () => {
      const sandbox = makeSandbox();

      expectScanned(runStaged(sandbox, { hostEnv: { GIT_INDEX_FILE: '' } }), { leaks: true });
    },
  );

  it.each([
    ['swaps the pre-add index in', (sandbox: Sandbox) => `cp ${q(sandbox.preAddIndex)} ${q(path.join(sandbox.repo, '.git/index'))}`],
    // What Docker Desktop's stale view hands git after a rename: ENOENT, which
    // git reads as an empty index without an error.
    ['removes the index', (sandbox: Sandbox) => `rm ${q(path.join(sandbox.repo, '.git/index'))}`],
  ])(
    '(i) an index writer that %s after the identity matched still leaves the staged fixture scanned',
    (_name, writer) => {
      const sandbox = makeSandbox();

      expectScanned(runStaged(sandbox, { scannerHook: `${writer(sandbox)}\n` }), { leaks: true });
    },
  );

  it('(j) a scanner that exits 2 blocks the commit with its own status', () => {
    const sandbox = makeSandbox({ stageFixture: false });
    const outcome = runStaged(sandbox, { scannerHook: "echo '6:00AM WRN unexpected' >&2; exit 2\n" });

    expect(outcome.refusals, outcome.stderr).toEqual([]);
    expect(outcome.scannerRan, outcome.stderr).toBe(true);
    expect(outcome.status, outcome.stderr).toBe(2);
  });

  it('(k) a bare git `fatal:` line in the scanner output is refused, whatever the scanner exits', () => {
    const sandbox = makeSandbox({ stageFixture: false });
    const outcome = runStaged(sandbox, {
      scannerHook: "echo 'fatal: unable to read tree' >&2; echo '6:00AM INF no leaks found' >&2; exit 0\n",
    });

    expectRefused(outcome, MESSAGE.gitRead, { scannerRan: true });
  });

  it('(l) no private copy of the index is refused before the scanner runs', () => {
    const sandbox = makeSandbox();
    const mktemp = path.join(sandbox.containerBin, 'mktemp');
    writeFileSync(mktemp, "#!/bin/sh\necho 'mktemp: No space left on device' >&2\nexit 1\n");
    chmodSync(mktemp, 0o755);

    expectRefused(runStaged(sandbox), MESSAGE.snapshot);
  });

  it(
    '(h) a root commit (HEAD unborn on both sides) scans the staged fixture',
    () => {
      const sandbox = makeSandbox({ unborn: true });

      expectScanned(runStaged(sandbox), { leaks: true });
    },
  );
});
