/**
 * E2E tests for the create-gco-app CLI entrypoint.
 *
 * These tests invoke the real TypeScript entrypoint via tsx and assert
 * on the resulting file tree and config file contents — mimicking `npx create-gco-app`.
 */

import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, rm, readFile, realpath, stat, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { describe, it, expect, beforeEach, afterEach, onTestFinished } from 'vitest';
import {
  killProcessGroup,
  liveProcessGroupPids,
  reapChildProcessGroups,
  trackProcessGroup,
  untrackProcessGroup,
} from '../acceptance/harness/exec.js';
import {
  cliE2eInstallMode,
  INSTALL_MODE_VARIABLE,
  REGISTRY_MARKER_VARIABLE,
} from '../acceptance/harness/cli-e2e-install-mode.js';
import {
  applyRunEnvironment,
  INHERITED_GIT_VARIABLES,
  outsideAnyRepository,
} from './scaffold/outside-any-repository.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const ENTRYPOINT_PATH = path.join(import.meta.dirname, 'index.ts');
const TSX_BIN = path.join(import.meta.dirname, '../node_modules/.bin/tsx');
/** The gco-devkit checkout this file runs in, whose first-party packages the linked install takes. */
const DEVKIT_CHECKOUT = path.join(import.meta.dirname, '../../..');

/**
 * The budget of the one install, in either mode of the install-and-tsc proof: the `create` that installs from the
 * registry ("create — inside another repository"), or the linked install after a `--no-install` create. Measured from the fleet's Build & Test jobs 2026-10-24/25 (48 jobs that reached
 * this file, 8 runner slots on 3 boxes; vitest's test duration, hooks included), when the install was a `--no-git`
 * create of its own: it passed 41 times, median 78.7 s, max 185.2 s (run 40118543865 attempt 3), and was killed at the
 * previous 180 s budget 7 times, so those creates took at least 180 s. Budget: 2 x 185.2 s, rounded up to the next
 * 30 s. The merged create also runs `git init`, the initial commit and `lefthook install`, which take seconds, so the
 * budget still holds.
 */
const CREATE_INSTALL_TIMEOUT = 390_000;
/**
 * The budget of `tsc --noEmit` across the generated workspaces, unchanged from runPnpm's default. The logs time the
 * typecheck test whole, not its tsc: in the CREATE_INSTALL_TIMEOUT sample, when it was a create and tsc of its own, it
 * passed all 48 times, max 208.9 s for create, tsc and teardown together, and tsc never failed it.
 */
const TSC_TIMEOUT = 180_000;
/**
 * A test's own budget above the commands it awaits: what runs between them (stat, readdir, `git init`) takes
 * milliseconds. The registry-install test ("create — inside another repository") sets its budget to the sum of its
 * command budgets (create, then tsc) plus this, so a slow create or tsc fails first, with `killedLine`; so do the
 * 6.2 all-components test (one create) and the 6.8 accumulate test (create, then two adds). Elsewhere a
 * command fails first only where its budget plus the kill and settle fits well inside the test's: the `runCLI` and
 * `runPnpm` timeout rows and the two 8 s `runTree` timeout rows. Every other test either sets no budget and keeps
 * vitest's 60 s `testTimeout`, which fires before `runCLI`'s own 60 s default, started later, or gives its commands a
 * budget at or above its own; there a slow command ends in "Test timed out" and `afterEach`'s `settleChildren` kills
 * its tree.
 */
const TEST_SLACK = 30_000;

// ─── Test harness ─────────────────────────────────────────────────────────────

interface CliResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface RunCliOptions {
  /** Working directory for the CLI process */
  cwd?: string;
  /** Timeout in milliseconds */
  timeout?: number;
  /**
   * Environment entries to set on the child ON TOP of the sanitized copy:
   * `GCO_WIKI_PATH`, pointed at a temp corpus the test owns, and
   * `GCO_GO_MOD_TIDY_LOG`, a file in the test's temp dir where the suite's `go`
   * stand-in logs each `go mod tidy`. Never anything outside that temp dir.
   */
  env?: Record<string, string>;
}

/**
 * The line a result's stderr opens with when the timeout killed the child. A killed child leaves no exit code and
 * may leave no output, so `runTree` reads the kill from its own timer, never from the code, and says it here.
 */
function killedLine(command: string, signal: string, elapsedMs: number, timeout: number): string {
  return `${command} was killed (${signal}) after ${elapsedMs} ms: it outlived the ${timeout} ms timeout.\n`;
}

/**
 * Run the create-gco-app CLI entrypoint with the given arguments.
 * Returns stdout, stderr, and exit code.
 * Never throws on non-zero exit — callers assert on exitCode. A CLI the timeout killed (its own `pnpm install`
 * included) is a failure whose stderr opens with `killedLine`.
 */
async function runCLI(args: string[], opts: RunCliOptions = {}): Promise<CliResult> {
  const { cwd = tmpdir(), timeout = 60_000, env } = opts;

  // Isolation: the spawned `create` inherits our env; strip GCO_WIKI_PATH so its
  // wiki-seed step can never write into the developer's real corpus. A test that
  // needs the variable sets it back through `opts.env`, always to a corpus it
  // created under its own temp dir.
  const childEnv = { ...process.env, ...(env ?? {}) };
  if (env?.['GCO_WIKI_PATH'] === undefined) delete childEnv['GCO_WIKI_PATH'];

  return runTree(TSX_BIN, [ENTRYPOINT_PATH, ...args], {
    display: `create-gco-app ${args.join(' ')}`,
    cwd,
    timeout,
    env: childEnv,
  });
}

interface RunTreeOptions {
  /** The command as `killedLine` and the other added lines name it. */
  display: string;
  cwd: string;
  timeout: number;
  env?: NodeJS.ProcessEnv;
}

/** Runs not yet settled, so `settleChildren` can wait for them. */
const inFlight = new Set<Promise<CliResult>>();

/**
 * Run `file` as the leader of a process group of its own and resolve once nothing of that group is left. Never
 * throws; callers assert on exitCode.
 *
 * The group is what makes tmpDir safe to remove (gco-devkit#961). `create` runs `pnpm install` as a child of its own,
 * so the old `execFile` timeout, which signals the direct child only, killed `tsx` and left the install writing into
 * tmpDir, and `afterEach` then removed tmpDir under it: ENOTEMPTY under `node_modules/.pnpm`. Here the timeout kills
 * the whole group, and once the leader has closed, whatever of the group is still running is killed and waited for,
 * whether the run timed out or ended. The groups are enrolled with the acceptance harness's reapers, which also kill
 * them on a SIGINT, a SIGTERM or the worker's exit, since a group of its own no longer gets the terminal's Ctrl-C.
 */
function runTree(file: string, args: string[], { display, cwd, timeout, env }: RunTreeOptions): Promise<CliResult> {
  const run = new Promise<CliResult>((resolve) => {
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(file, args, { cwd, env, detached: true });
    const { pid } = child;
    if (pid !== undefined) trackProcessGroup(pid);
    const timer = setTimeout(() => {
      timedOut = true;
      if (pid === undefined) child.kill('SIGKILL');
      else killProcessGroup(pid);
    }, timeout);
    child.stdout.setEncoding('utf-8').on('data', (text: string) => (stdout += text));
    child.stderr.setEncoding('utf-8').on('data', (text: string) => (stderr += text));

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (pid !== undefined) untrackProcessGroup(pid);
      resolve({ exitCode: 1, stdout, stderr: `${display} did not start: ${error.message}\n${stderr}` });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const elapsedMs = Date.now() - startedAt;
      void (async () => {
        // A process of the tree that outlived its leader, such as an install whose parent was killed, writes into
        // cwd until it is stopped.
        const lingered = pid !== undefined && killProcessGroup(pid);
        if (pid !== undefined) {
          await groupGone(pid);
          untrackProcessGroup(pid);
        }
        if (timedOut) {
          // A SIGKILL leaves no exit code; a 0 here would be a leader that ended as the timeout fired.
          const exitCode = code === null || code === 0 ? 1 : code;
          resolve({ exitCode, stdout, stderr: killedLine(display, 'SIGKILL', elapsedMs, timeout) + stderr });
          return;
        }
        const leftover = lingered ? `${display} exited and left processes of its tree running; they were killed.\n` : '';
        resolve({ exitCode: code ?? 1, stdout, stderr: leftover + stderr });
      })();
    });
  });
  inFlight.add(run);
  void run.finally(() => inFlight.delete(run));
  return run;
}

/**
 * Wait until the process group `pid` leads has no member left, for at most 5 s. A SIGKILLed process is gone within
 * milliseconds; the bound is for a zombie, which writes nothing but keeps the group alive until its new parent reaps
 * it, and a container whose init reaps nothing never does.
 */
async function groupGone(pid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      process.kill(-pid, 0);
    } catch {
      return; // ESRCH: the group is gone.
    }
    await new Promise((done) => setTimeout(done, 20));
  }
}

/**
 * Kill every run still in flight and wait for each to settle. `afterEach` runs this before it removes tmpDir: a test
 * vitest timed out, or one that failed before it awaited a run, leaves that run's tree writing into tmpDir.
 *
 * It loops until the set is empty. A test vitest timed out is not stopped: once the kill settles the run it awaited,
 * the test resumes before the wait below resolves, and a run it starts then is one this round never saw.
 */
async function settleChildren(): Promise<void> {
  while (inFlight.size > 0) {
    reapChildProcessGroups();
    await Promise.all(inFlight);
  }
}

// ─── File helpers ─────────────────────────────────────────────────────────────

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function dirExists(dirPath: string): Promise<boolean> {
  try {
    const s = await stat(dirPath);
    return s.isDirectory();
  } catch {
    return false;
  }
}

async function readJson(filePath: string): Promise<unknown> {
  const content = await readFile(filePath, 'utf-8');
  return JSON.parse(content);
}

async function readText(filePath: string): Promise<string> {
  return readFile(filePath, 'utf-8');
}

async function isDirEmpty(dirPath: string): Promise<boolean> {
  try {
    const entries = await readdir(dirPath);
    return entries.length === 0;
  } catch {
    return true;
  }
}

// ─── Temp dir management ──────────────────────────────────────────────────────

let tmpDir: string;

function makeTmpDir(): string {
  return path.join(
    tmpdir(),
    `cga-e2e-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
}

beforeEach(async () => {
  tmpDir = makeTmpDir();
  await mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await settleChildren();
  await rm(tmpDir, { recursive: true, force: true });
});

// ─── 6.2 create smoke test (all component types) ─────────────────────────────

describe('6.2 create — all component types smoke test', () => {
  // At runCLI's 60 s default under vitest's 60 s the test timed out at 60.3 s on a loaded fleet runner
  // (gco-devkit#1800). The create passed in 36 create-gco-app-cli-e2e shard jobs 2026-12-07..08, max 44.4 s
  // (job 146373297477); budget: 2 x the 60.3 s failure, rounded up to the next 30 s. The test's budget is the
  // create's plus the slack, so a slow create fails first, with `killedLine`.
  const createTimeout = 150_000;

  it('creates the full project file tree with all components', async () => {
    // The suite's `go` stands in for `go mod tidy` (vitest.config.ts, gco-devkit#919) and logs where it ran.
    const tidyLog = path.join(tmpDir, 'go-mod-tidy.log');
    const result = await runCLI(
      [
        'create', 'my-test',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--website', 'main',
        '--worker', 'api', '--area', 'api=user',
        '--go', 'svc', '--internal', 'svc',
        '--d1', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir, timeout: createTimeout, env: { GCO_GO_MOD_TIDY_LOG: tidyLog } },
    );

    expect(result.exitCode, `stderr: ${result.stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'my-test');
    // The CLI runs `go mod tidy` once, in the one Go service.
    expect(await readText(tidyLog)).toBe(`${await realpath(path.join(projectDir, 'server', 'svc'))}\n`);

    // Root project files
    expect(await fileExists(path.join(projectDir, 'package.json')), 'package.json').toBe(true);
    expect(await fileExists(path.join(projectDir, '.npmrc')), '.npmrc').toBe(true);
    expect(await fileExists(path.join(projectDir, 'pnpm-workspace.yaml')), 'pnpm-workspace.yaml').toBe(true);
    expect(await fileExists(path.join(projectDir, '.github', 'workflows', 'release.yml')), 'release.yml').toBe(true);

    // Component directories
    expect(await fileExists(path.join(projectDir, 'website', 'main', 'package.json')), 'website/main/package.json').toBe(true);
    expect(await fileExists(path.join(projectDir, 'edge', 'workers', 'api', 'package.json')), 'edge/workers/api/package.json').toBe(true);
    expect(await fileExists(path.join(projectDir, 'server', 'svc', 'go.mod')), 'server/svc/go.mod').toBe(true);
    expect(await fileExists(path.join(projectDir, 'edge', 'd1', 'main', 'package.json')), 'edge/d1/main/package.json').toBe(true);
    expect(await fileExists(path.join(projectDir, 'e2e', 'package.json')), 'e2e/package.json').toBe(true);
    expect(await fileExists(path.join(projectDir, 'e2e', 'smoke.e2e.test.ts')), 'e2e/smoke.e2e.test.ts').toBe(true);

    // .gco.spec.json holds the manifest; package.json should be clean
    const pkg = await readJson(path.join(projectDir, 'package.json')) as Record<string, unknown>;
    expect(pkg['gco-scaffold']).toBeUndefined();

    expect(await fileExists(path.join(projectDir, '.gco.spec.json')), '.gco.spec.json').toBe(true);
    const spec = await readJson(path.join(projectDir, '.gco.spec.json')) as Record<string, unknown>;
    expect(spec['org']).toBe('test-org');
    expect(spec['domain']).toBe('test.dev');
    expect(spec['components']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'worker', name: 'api', area: 'user' }),
        expect.objectContaining({ type: 'go', name: 'svc', internal: true }),
      ]),
    );
  }, createTimeout + TEST_SLACK);
});

// ─── 6.3 create minimal (website only) ──────────────────────────────────────

describe('6.3 create — website-only minimal project', () => {
  it('creates website and e2e, omits server and edge', async () => {
    const result = await runCLI(
      [
        'create', 'my-website',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--website', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    expect(result.exitCode, `stderr: ${result.stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'my-website');

    // Present
    expect(await dirExists(path.join(projectDir, 'website', 'main')), 'website/main').toBe(true);
    expect(await dirExists(path.join(projectDir, 'e2e')), 'e2e').toBe(true);

    // Absent
    expect(await dirExists(path.join(projectDir, 'server')), 'server should not exist').toBe(false);
    expect(await dirExists(path.join(projectDir, 'edge')), 'edge should not exist').toBe(false);
    expect(await fileExists(path.join(projectDir, 'compose.server.yaml')), 'compose.server.yaml should not exist').toBe(false);
    expect(
      await fileExists(path.join(projectDir, '.github', 'workflows', 'go-deploy.yml')),
      'go-deploy.yml should not exist',
    ).toBe(false);
  });

  it('does not create compose.edge.yaml for website-only', async () => {
    const { exitCode, stderr } = await runCLI(
      [
        'create', 'fe-only',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--website', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );
    expect(exitCode, `stderr: ${stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'fe-only');
    expect(await fileExists(path.join(projectDir, 'compose.edge.yaml'))).toBe(false);
  });
});

// ─── create — wiki seeding (gco-devkit#227) ──────────────────────────────────
// These are the CLI-level guards for the resolution order and the opt-out. They
// build every corpus they touch under the test's own temp dir; `runCLI` strips
// GCO_WIKI_PATH unless a test sets it, and the walk-up from a `/var/folders/...`
// temp dir reaches no real checkout.

describe('create — wiki seeding resolution and opt-out', () => {
  /** Create `<root>/gco-wiki/wiki` and return the checkout root. */
  async function makeCorpus(root: string): Promise<string> {
    const checkout = path.join(root, 'gco-wiki');
    await mkdir(path.join(checkout, 'wiki'), { recursive: true });
    return checkout;
  }

  const CREATE_ARGS = [
    '--org', 'test-org',
    '--domain', 'test.dev',
    '--website', 'main',
    '--no-install', '--no-git',
  ];

  it('seeds the walk-up checkout when GCO_WIKI_PATH is unset', async () => {
    const checkout = await makeCorpus(tmpDir);

    const { exitCode, stderr } = await runCLI(
      ['create', 'seeded-proj', ...CREATE_ARGS],
      { cwd: tmpDir },
    );
    expect(exitCode, `stderr: ${stderr}`).toBe(0);

    expect(await readText(path.join(checkout, 'wiki', 'seeded-proj', '_about.md'))).toBe(
      '---\ndescription: "Project scaffolded by create-gco-app: the seeded-proj section of the GCO wiki corpus."\n---\n',
    );
  });

  it('seeds the GCO_WIKI_PATH checkout and leaves the walk-up one untouched', async () => {
    const walkup = await makeCorpus(tmpDir);
    const envRoot = path.join(tmpDir, 'elsewhere');
    const envCheckout = await makeCorpus(envRoot);

    const { exitCode, stderr } = await runCLI(
      ['create', 'env-proj', ...CREATE_ARGS],
      { cwd: tmpDir, env: { GCO_WIKI_PATH: envCheckout } },
    );
    expect(exitCode, `stderr: ${stderr}`).toBe(0);

    expect(await dirExists(path.join(envCheckout, 'wiki', 'env-proj'))).toBe(true);
    expect(await dirExists(path.join(walkup, 'wiki', 'env-proj'))).toBe(false);
    expect(await readdir(path.join(walkup, 'wiki'))).toEqual([]);
  });

  it('writes nothing and says so under --no-seed-wiki', async () => {
    const checkout = await makeCorpus(tmpDir);

    const { exitCode, stdout, stderr } = await runCLI(
      ['create', 'unseeded-proj', ...CREATE_ARGS, '--no-seed-wiki'],
      { cwd: tmpDir },
    );
    expect(exitCode, `stderr: ${stderr}`).toBe(0);

    expect(await readdir(path.join(checkout, 'wiki'))).toEqual([]);
    expect(stdout).toContain(
      'Wiki seeding skipped (--no-seed-wiki): no gco-wiki checkout was written to.',
    );
  });

  it('refuses to seed anywhere when GCO_WIKI_PATH is set but unresolvable', async () => {
    const walkup = await makeCorpus(tmpDir);
    const bogus = path.join(tmpDir, 'not-a-corpus');

    const { exitCode, stdout, stderr } = await runCLI(
      ['create', 'rejected-proj', ...CREATE_ARGS],
      { cwd: tmpDir, env: { GCO_WIKI_PATH: bogus } },
    );
    expect(exitCode, `stderr: ${stderr}`).toBe(0);

    expect(await readdir(path.join(walkup, 'wiki'))).toEqual([]);
    expect(stdout).toContain(`GCO_WIKI_PATH is set to ${bogus}, which is not a gco-wiki checkout`);
  });
});

// ─── runPnpm ──────────────────────────────────────────────────────────────────
/**
 * Run `pnpm <args>` in `cwd`; never throws, callers assert on exitCode. A pnpm the timeout killed is a failure whose
 * stderr opens with `killedLine`.
 */
function runPnpm(cwd: string, args: string[], timeout = 180_000): Promise<CliResult> {
  return runTree('pnpm', args, { display: `pnpm ${args.join(' ')}`, cwd, timeout, env: process.env });
}

describe('runCLI', () => {
  it('reports a CLI the timeout killed as a failure that says it was killed and after how long', async () => {
    // No CLI start is this fast: the child is killed before it prints its help.
    const result = await runCLI(['--help'], { cwd: tmpDir, timeout: 50 });

    expect(result.exitCode).not.toBe(0);
    const line = /^create-gco-app --help was killed \((\w+)\) after (\d+) ms: it outlived the 50 ms timeout\.\n/.exec(
      result.stderr,
    );
    expect(line, `stderr: ${result.stderr}`).not.toBeNull();
    expect(Number(line?.[2])).toBeGreaterThanOrEqual(50);
  });

  it('adds no such line to a CLI that ran to its end', async () => {
    const result = await runCLI(['--help'], { cwd: tmpDir });
    expect(result.exitCode, `stderr: ${result.stderr}`).toBe(0);
    expect(result.stderr).not.toMatch(/was killed|were killed/);
  });
});

describe('runPnpm', () => {
  // `pnpm exec` refuses a directory with no manifest.
  beforeEach(async () => {
    await writeFile(path.join(tmpDir, 'package.json'), '{ "name": "run-pnpm-probe", "private": true }\n');
  });

  // With no terminal, pnpm 11.28.11 starts the exec'd node in a process group of its own, which the group kill
  // does not reach. pnpm then starts a watchdog that kills that group once pnpm dies. A kill that lands between those
  // two spawns leaves the node running with the pipes until its sleep ends: 6.5-6.6 s on loaded runners with a 5 s
  // sleep (gco-devkit#1417). That kill can land before the node has run any of its code, so a parent pid the node
  // reads at its start may already be its reaper's and never change. Nor is the reaper always pid 1: an orphan goes to
  // the nearest subreaper. So the node watches the group the timeout killed: the test writes that group's id to
  // `run-group` once the run has started, and the node exits once no process of that group is left. If a process of
  // the group outlives the kill, the node sleeps 20 s and holds the pipes, far past the bound below.
  const EXIT_WITH_RUN_GROUP = [
    "const fs = require('node:fs');",
    'setInterval(() => {',
    "  let group; try { group = Number(fs.readFileSync('run-group', 'utf8')); } catch { return; }",
    '  if (!(group > 0)) return;',
    "  try { process.kill(-group, 0); } catch (error) { if (error.code === 'ESRCH') process.exit(0); }",
    '}, 50);',
    'setTimeout(() => process.exit(0), 20_000);',
  ].join(' ');

  it('reports a pnpm the timeout killed as a failure that says it was killed and after how long', async () => {
    const before = new Set(liveProcessGroupPids());
    const running = runPnpm(tmpDir, ['exec', 'node', '-e', EXIT_WITH_RUN_GROUP], 1_500);
    // runTree enrols the group as it spawns, so it is listed by now.
    const [group] = liveProcessGroupPids().filter((pid) => !before.has(pid));
    expect(group, 'runTree enrolled no process group').toBeDefined();
    writeFileSync(path.join(tmpDir, 'run-group'), String(group));
    const result = await running;

    expect(result.exitCode).not.toBe(0);
    const line = /^pnpm exec node -e .* was killed \((\w+)\) after (\d+) ms: it outlived the 1500 ms timeout\.\n/.exec(
      result.stderr,
    );
    expect(line, `stderr: ${result.stderr}`).not.toBeNull();
    expect(Number(line?.[2])).toBeGreaterThanOrEqual(1_500);
    // Where `pnpm` is a chain of processes (a corepack or version-switching shim), a kill of the leader alone leaves
    // the real pnpm alive in the group, so the node sleeps its 20 s and holds the pipes. The group kill settles the run
    // inside the bound.
    expect(Number(line?.[2])).toBeLessThan(5_000);
  }, 30_000);

  it('reports the exit code of a pnpm that ran to its end, with no such line', async () => {
    const passed = await runPnpm(tmpDir, ['exec', 'node', '-e', 'process.exit(0)']);
    expect(passed.exitCode, `stderr: ${passed.stderr}`).toBe(0);
    expect(passed.stderr).not.toMatch(/was killed|were killed/);

    const failed = await runPnpm(tmpDir, ['exec', 'node', '-e', 'process.exit(3)']);
    expect(failed.exitCode, `stderr: ${failed.stderr}`).toBe(3);
    expect(failed.stderr).not.toMatch(/was killed|were killed/);
  }, 30_000);
});

describe('runTree', () => {
  // The shape of the ENOTEMPTY teardowns (gco-devkit#961): the timeout killed the direct child, the `pnpm install`
  // under it kept writing into tmpDir, and `afterEach` removed tmpDir under it. Here the leader is `node` itself, not
  // `pnpm exec`, because pnpm 11.28.11 and 12.19.0 run an exec'd command in a group of its own when there is no
  // terminal; a grandchild writes a tick file every 100 ms. With `stdio: 'inherit'` it holds the leader's pipes, as
  // `create`'s `pnpm install` does (`src/create.ts` `runPnpm`), so `close` fires only once the group kill has taken
  // it: the reported cell. With `stdio: 'ignore'` it holds nothing. Past the budget the timer's group kill stops it and
  // the post-close sweep is only the backup; in a run that ended, `close` fires when the leader ends and only the sweep
  // stops it.
  const WRITER = [
    "const fs = require('node:fs'), path = require('node:path');",
    'let n = 0;',
    "const tick = () => fs.writeFileSync(path.join(process.argv[1], 'tick-' + n++), '');",
    'tick();',
    'setInterval(tick, 100);',
    // Outlives `groupGone`'s 5 s bound after the 8 s kill below, and ends on its own if a row fails.
    'setTimeout(() => process.exit(0), 20_000);',
  ].join(' ');
  /** Start the writer with `stdio`, wait for its first tick, then `then` (a statement). */
  const parentOfWriter = (then: string, stdio: 'ignore' | 'inherit' = 'ignore'): string =>
    [
      "const { spawn } = require('node:child_process'), fs = require('node:fs');",
      `spawn(process.execPath, ['-e', ${JSON.stringify(WRITER)}, process.cwd()], { stdio: '${stdio}' });`,
      "const wait = setInterval(() => { if (fs.existsSync('tick-0')) { clearInterval(wait); " + then + ' } }, 20);',
    ].join(' ');
  const ticks = async (): Promise<number> => (await readdir(tmpDir)).filter((name) => name.startsWith('tick-')).length;
  const run = (script: string, timeout = 30_000): Promise<CliResult> =>
    runTree(process.execPath, ['-e', script], { display: `node -e ${script}`, cwd: tmpDir, timeout, env: process.env });
  /** Ticks written after the call, over a second: zero when nothing of the tree outlived it. */
  async function ticksAfter(): Promise<number> {
    const before = await ticks();
    await new Promise((done) => setTimeout(done, 1_000));
    return (await ticks()) - before;
  }

  it('kills the whole tree a timeout killed, a writer that holds no pipes included, so nothing of it writes afterwards', async () => {
    const result = await run(parentOfWriter('setTimeout(() => {}, 30_000);'), 8_000);

    expect(result.stderr).toMatch(/^node -e .* was killed \(\w+\) after \d+ ms: it outlived the 8000 ms timeout\.\n/);
    expect(await ticks(), 'the writer never ran, so this row proves nothing').toBeGreaterThan(0);
    expect(await ticksAfter()).toBe(0);
  }, 30_000);

  it('kills a tree whose writer holds the pipes, so the run settles at its budget, not when the writer ends', async () => {
    const startedAt = Date.now();
    const result = await run(parentOfWriter('setTimeout(() => {}, 30_000);', 'inherit'), 8_000);
    const settledAfter = Date.now() - startedAt;

    expect(result.stderr).toMatch(/^node -e .* was killed \(\w+\) after \d+ ms: it outlived the 8000 ms timeout\.\n/);
    expect(await ticks(), 'the writer never ran, so this row proves nothing').toBeGreaterThan(0);
    // A kill of the leader alone leaves the pipes open until the writer exits on its own, 20 s after it started.
    expect(settledAfter).toBeLessThan(12_000);
    expect(await ticksAfter()).toBe(0);
  }, 30_000);

  it('kills what a run that ended left running in its tree, and says so', async () => {
    const result = await run(parentOfWriter('process.exit(0);'));

    expect(result.exitCode, `stderr: ${result.stderr}`).toBe(0);
    expect(result.stderr).toMatch(/^node -e .* exited and left processes of its tree running; they were killed\.\n/);
    expect(await ticksAfter()).toBe(0);
  }, 30_000);

  it('settleChildren waits for the run it ends, not only reaps it', async () => {
    const running = run(parentOfWriter('setTimeout(() => {}, 30_000);'), 60_000);
    while ((await ticks()) === 0) await new Promise((done) => setTimeout(done, 50));
    let settledFirst = false;
    void running.then(() => (settledFirst = true));

    await settleChildren();

    // afterEach removes tmpDir as soon as settleChildren returns, so it must wait for the run, not only reap it.
    expect(settledFirst, 'settleChildren returned before the run settled').toBe(true);
    expect((await running).exitCode).not.toBe(0);
    expect(await ticksAfter()).toBe(0);
  }, 30_000);

  it('afterEach settles a run the test left in flight before it removes tmpDir', async () => {
    const dir = tmpDir;
    let settled = false;
    let dirAtSettle: boolean | undefined;
    void run(parentOfWriter('setTimeout(() => {}, 30_000);'), 60_000).then(() => {
      settled = true;
      dirAtSettle = existsSync(dir);
    });
    while ((await ticks()) === 0) await new Promise((done) => setTimeout(done, 50));

    // onTestFinished hooks run once the afterEach hooks have finished (@vitest/runner 4.1.12 `runTest`), and a failure
    // here fails this test. The run's own budget is 60 s, so only afterEach's settleChildren can have settled it. That
    // alone holds whatever the order of afterEach's two lines, so the run also records whether tmpDir still existed
    // when it settled: false means afterEach removed tmpDir first.
    onTestFinished(() => {
      expect(settled, 'afterEach never settled the run the test left in flight').toBe(true);
      expect(dirAtSettle, 'afterEach removed tmpDir before the run settled').toBe(true);
    });
  }, 30_000);

  it('afterEach also settles a run started by a test that resumes once afterEach killed the run it awaited', () => {
    // A test vitest timed out keeps running: once afterEach's kill settles the run it awaited, its next statement runs
    // before settleChildren's wait over the runs it saw resolves, and a `runCLI` there (6.7 and 6.8 await a `create`
    // they never assert on, then run `add`) starts a tree settleChildren never saw. The `.then` stands in for that
    // resumed test, registered on the run before settleChildren's own wait, as the test's `await` is.
    const dir = tmpDir;
    let secondSettled = false;
    let dirAtSecond: boolean | undefined;
    void run('setTimeout(() => {}, 30_000);', 60_000).then(() => {
      void run('setTimeout(() => {}, 30_000);', 60_000).then(() => {
        secondSettled = true;
        dirAtSecond = existsSync(dir);
      });
    });

    onTestFinished(() => {
      expect(secondSettled, 'afterEach never settled the run started after its kill').toBe(true);
      expect(dirAtSecond, 'afterEach removed tmpDir before the run started after its kill settled').toBe(true);
    });
  }, 30_000);
});

// ─── create — the install-and-tsc proof, in one of two modes ─────────────────────────────────────────────────────
// Every PR but create-gco-app's release PR proves the install and `tsc --noEmit` on this checkout: `create
// --no-install --no-git` in a temp directory outside any repository, `dev use-local-deps`, then the install line that
// create prints. The acceptance tiers install the checkout too. A catalog that moves a third-party major with a
// first-party package's peers (the FormatJS majors with i18n's) cannot install from the registry until that package's
// release is pinned, so a registry install here would be red on every PR in between.
//
// create-gco-app's release PR installs from the registry instead (`cliE2eInstallMode`, from its head ref), whose pins
// the release gate holds equal to the workspace: the single create a consumer runs, with its install, inside another
// repository. Its marker, written once that install and tsc pass, is the evidence the release gate reads through the
// shard's evidence step (`devkit-ci.yml`). A developer runs that mode with GCO_CLI_E2E_INSTALL=registry.
//
// The registry install authenticates from the `//npm.pkg.github.com/:_authToken` line in npm's userconfig. In CI
// that is the file NPM_CONFIG_USERCONFIG names, under $RUNNER_TEMP, written from GH__CI__PACKAGES_R_TOKEN
// (.github/workflows/devkit-ci.yml, "Authenticate to GitHub Packages (npm)"), never ~/.npmrc. Locally it is the
// developer's own ~/.npmrc.
//
// The registry create serves three proofs: the install produced `node_modules/`, `tsc --noEmit` passes across the
// generated workspaces, and a create inside another repository leaves that repository's hooks alone. It is the
// enclosing test's create, not `--no-git`: the scaffold's own `.git/hooks` must be lefthook's, so tsc runs on a
// git-initialised scaffold inside an enclosing repository. lefthook's npm postinstall runs `lefthook install` in the
// directory the install was started from (2.1.x passes `-f`; 2.2.x passes nothing and overwrites the hooks all the
// same), and returns early only when `CI` is set and `LEFTHOOK` is not; `LEFTHOOK=1` makes it run here in CI too, as
// it does on a developer machine. On every PR the hooks proof is `create-git-hooks.integration.test.ts` ("createProject
// — inside another repository"), under a stubbed install. Website-only for speed, which avoids Go dependency
// resolution; `--no-seed-wiki` loses nothing, since no proof reads the wiki seed.

const INSTALL_MODE = cliE2eInstallMode(process.env);

/** The git environment both modes run under: an identity, and no config of this machine's. */
async function isolatedGitEnv(): Promise<Record<string, string>> {
  // A `core.hooksPath` in this machine's config would move where any hook is written. `maintenance.auto` is off: from
  // git 2.54 the scaffold's commit starts a detached `git maintenance run --auto` whose repack writes into
  // `.git/objects` after the commit has returned, racing the deletion of the temp directory.
  const globalConfig = path.join(tmpDir, 'gitconfig');
  await writeFile(globalConfig, '[maintenance]\n\tauto = false\n');
  return {
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'create-gco-app tests',
    GIT_AUTHOR_EMAIL: 'tests@example.invalid',
    GIT_COMMITTER_NAME: 'create-gco-app tests',
    GIT_COMMITTER_EMAIL: 'tests@example.invalid',
    LEFTHOOK: '1',
  };
}

/** Where `name` in the project's root `node_modules` resolves, its symlinks followed. */
function installedAt(projectDir: string, name: string): Promise<string> {
  return realpath(path.join(projectDir, 'node_modules', name));
}

if (INSTALL_MODE === 'linked') {
  describe('create — linked to the checkout, outside any repository', () => {
    it(`installs this checkout's first-party packages and passes tsc --noEmit (off create-gco-app's release PR; ${INSTALL_MODE_VARIABLE}=registry installs from the registry)`, async () => {
      const env = await isolatedGitEnv();
      const create = await runCLI(
        [
          'create', 'nested-app',
          '--org', 'test-org',
          '--domain', 'test.dev',
          '--website', 'main',
          '--no-install', '--no-git', '--no-seed-wiki',
        ],
        { cwd: tmpDir, env },
      );
      expect(create.exitCode, `stderr: ${create.stderr}\nstdout: ${create.stdout}`).toBe(0);
      const projectDir = path.join(tmpDir, 'nested-app');

      const link = await runCLI(['dev', 'use-local-deps', '--devkit-path', DEVKIT_CHECKOUT], { cwd: projectDir, env });
      expect(link.exitCode, `stderr: ${link.stderr}\nstdout: ${link.stdout}`).toBe(0);

      // The install line `create --no-install --no-git` prints, run with no repository discoverable from the scaffold,
      // so lefthook's postinstall writes no hooks anywhere.
      const install = await runTree('pnpm', ['install'], {
        display: 'pnpm install',
        cwd: projectDir,
        timeout: CREATE_INSTALL_TIMEOUT,
        env: applyRunEnvironment(outsideAnyRepository(projectDir), { ...process.env, ...env }),
      });
      expect(install.exitCode, `stderr: ${install.stderr}\nstdout: ${install.stdout}`).toBe(0);

      // The install produced a populated node_modules/, and a first-party package in it is this checkout's.
      expect(await dirExists(path.join(projectDir, 'node_modules')), 'node_modules should exist').toBe(true);
      expect(await isDirEmpty(path.join(projectDir, 'node_modules'))).toBe(false);
      expect(await installedAt(projectDir, '@galanov-and-co/i18n-cli')).toBe(
        await realpath(path.join(DEVKIT_CHECKOUT, 'tools/i18n-cli')),
      );

      // tsc across all workspaces of the generated project.
      const tscResult = await runPnpm(projectDir, ['-r', 'exec', 'tsc', '--noEmit'], TSC_TIMEOUT);
      expect(tscResult.exitCode, `tsc failed:\nstdout: ${tscResult.stdout}\nstderr: ${tscResult.stderr}`).toBe(0);
    }, 60_000 + 60_000 + CREATE_INSTALL_TIMEOUT + TSC_TIMEOUT + TEST_SLACK);
  });
} else {
  describe('create — inside another repository, from the registry', () => {
    const HOOKS = ['pre-commit', 'commit-msg', 'pre-push'];

    /** Every file in `.git/hooks`, name to content. */
    async function hookFiles(repo: string): Promise<Record<string, string>> {
      const dir = path.join(repo, '.git', 'hooks');
      const files: Record<string, string> = {};
      for (const name of (await readdir(dir)).sort()) files[name] = await readText(path.join(dir, name));
      return files;
    }

    it("installs node_modules from the registry, passes tsc --noEmit, leaves the enclosing repository's hooks unchanged and installs the scaffold's own (create-gco-app's release PR)", async () => {
      const env = await isolatedGitEnv();
      const enclosing = path.join(tmpDir, 'enclosing');
      await mkdir(enclosing);
      // Without the git variables the guard handles (`INHERITED_GIT_VARIABLES`): an inherited `GIT_DIR` and its kin
      // would aim this `git init` elsewhere.
      const gitEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
      for (const name of INHERITED_GIT_VARIABLES) delete gitEnv[name];
      await promisify(execFile)('git', ['init', '-q'], { cwd: enclosing, env: gitEnv });
      // A lefthook config of its own, as gco-devkit and the umbrella have: `lefthook install` run here would
      // overwrite the hooks it names, and with none it writes a config of its own.
      const enclosingConfig = HOOKS.map((name) => `${name}:\n  jobs:\n    - run: 'true'\n`).join('');
      await writeFile(path.join(enclosing, 'lefthook.yml'), enclosingConfig);
      for (const name of HOOKS) {
        await writeFile(path.join(enclosing, '.git', 'hooks', name), `#!/bin/sh\n# sentinel ${name}\n`, {
          mode: 0o755,
        });
      }
      const before = await hookFiles(enclosing);

      const create = await runCLI(
        [
          'create', 'nested-app',
          '--org', 'test-org',
          '--domain', 'test.dev',
          '--website', 'main',
          '--no-seed-wiki',
        ],
        { cwd: enclosing, timeout: CREATE_INSTALL_TIMEOUT, env },
      );
      expect(create.exitCode, `stderr: ${create.stderr}\nstdout: ${create.stdout}`).toBe(0);
      const projectDir = path.join(enclosing, 'nested-app');

      // The install produced a populated node_modules/, and a first-party package in it came from the registry.
      expect(await dirExists(path.join(projectDir, 'node_modules')), 'node_modules should exist').toBe(true);
      expect(await isDirEmpty(path.join(projectDir, 'node_modules'))).toBe(false);
      const i18nCli = await installedAt(projectDir, '@galanov-and-co/i18n-cli');
      expect(i18nCli.startsWith(await realpath(path.join(projectDir, 'node_modules', '.pnpm')))).toBe(true);

      // The enclosing repository is as it was; the scaffold's own hooks are lefthook's.
      expect(await hookFiles(enclosing)).toEqual(before);
      expect((await readdir(enclosing)).sort()).toEqual(['.git', 'lefthook.yml', 'nested-app']);
      expect(await readText(path.join(enclosing, 'lefthook.yml'))).toBe(enclosingConfig);
      const own = await hookFiles(projectDir);
      for (const name of HOOKS) expect(own[name], `nested-app/.git/hooks/${name}`).toMatch(/lefthook/);
      // Step 10.2 pinned the released website from the lockfile this install wrote, before the initial commit.
      const { stdout: committed } = await promisify(execFile)('git', ['ls-tree', '-r', '--name-only', 'HEAD'], {
        cwd: projectDir,
        env: gitEnv,
      });
      expect(committed.split('\n')).toContain('website/main/release-deps.txt');

      // tsc across all workspaces of the generated project.
      const tscResult = await runPnpm(projectDir, ['-r', 'exec', 'tsc', '--noEmit'], TSC_TIMEOUT);
      expect(tscResult.exitCode, `tsc failed:\nstdout: ${tscResult.stdout}\nstderr: ${tscResult.stderr}`).toBe(0);

      // The evidence the release gate reads: written by this path alone, after every proof above has passed.
      const marker = process.env[REGISTRY_MARKER_VARIABLE];
      if (marker !== undefined && marker !== '') {
        await writeFile(marker, `${JSON.stringify({ install: 'registry', i18nCli })}\n`);
      }
    }, CREATE_INSTALL_TIMEOUT + TSC_TIMEOUT + TEST_SLACK);
  });
}

describe('create --no-install --no-git', () => {
  // The tree never becomes a repository, so the operator's first install there reaches any repository enclosing it.
  it('names an install that finds no repository above the project', async () => {
    const { exitCode, stdout, stderr } = await runCLI(
      [
        'create', 'later-install',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--website', 'main',
        '--no-install', '--no-git', '--no-seed-wiki',
      ],
      { cwd: tmpDir },
    );
    expect(exitCode, `stderr: ${stderr}`).toBe(0);

    const flat = stdout.replace(/\s+/g, ' ');
    expect(flat).toContain(
      'env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR -u GIT_INDEX_FILE -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT',
    );
    expect(flat).toMatch(/GIT_CEILING_DIRECTORIES=\S+ pnpm install/);
  });
});

// ─── 6.6 add test ─────────────────────────────────────────────────────────────

describe('6.6 add — worker to existing project', () => {
  it('adds worker component and updates config files', async () => {
    // Step 1: create minimal project
    const createResult = await runCLI(
      [
        'create', 'my-project',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--website', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );
    expect(createResult.exitCode, `create failed: ${createResult.stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'my-project');

    // Step 2: add worker
    const addResult = await runCLI(
      ['add', 'worker', 'notifications', '--area', 'notifications'],
      { cwd: projectDir },
    );

    expect(addResult.exitCode, `add failed: ${addResult.stderr}`).toBe(0);

    // Assertions
    expect(await dirExists(path.join(projectDir, 'edge', 'workers', 'notifications')), 'worker dir').toBe(true);

    const wsContent = await readText(path.join(projectDir, 'pnpm-workspace.yaml'));
    expect(wsContent).toContain('edge/workers/notifications');

    expect(
      await fileExists(path.join(projectDir, '.github', 'workflows', 'worker-notifications-ci.yml')),
      'worker-notifications-ci.yml',
    ).toBe(true);

    // release-please-config.json contains the worker component path
    expect(await fileExists(path.join(projectDir, '.github', 'release-please-config.json')), 'release-please-config.json').toBe(true);
    const releasePleaseConfig = await readJson(path.join(projectDir, '.github', 'release-please-config.json')) as Record<string, unknown>;
    const packages = releasePleaseConfig['packages'] as Record<string, unknown>;
    expect(packages['edge/workers/notifications'], 'notifications worker in release-please-config').toBeDefined();

    // Renovate root config exists; component additions do not need path-specific dependency config.
    expect(await fileExists(path.join(projectDir, 'renovate.json')), 'renovate.json').toBe(true);

    // lefthook.yml exists and contains worker hooks
    expect(await fileExists(path.join(projectDir, 'lefthook.yml')), 'lefthook.yml').toBe(true);
    const lefthookContent = await readText(path.join(projectDir, 'lefthook.yml'));
    expect(lefthookContent).toContain('notifications-format');
    // Two commands at runCLI's 60 s default: at vitest's 60 s the test timed out on a loaded fleet runner
    // (gco-devkit#1838), so its budget is their sum plus the slack, and a slow command fails first.
  }, 60_000 + 60_000 + TEST_SLACK);
});

describe('6.6 add — owner extra-label lacking bot', () => {
  it('keeps the value and prints the whole warning on stderr', async () => {
    const createResult = await runCLI(
      [
        'create', 'label-project',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--website', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );
    expect(createResult.exitCode, `create failed: ${createResult.stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'label-project');
    const configPath = path.join(projectDir, '.github', 'release-please-config.json');
    const config = await readJson(configPath) as Record<string, unknown>;
    config['extra-label'] = 'release';
    await writeFile(configPath, JSON.stringify(config, null, 2) + '\n', 'utf-8');

    const addResult = await runCLI(['add', 'worker', 'notifications', '--internal'], { cwd: projectDir });

    expect(addResult.exitCode, `add failed: ${addResult.stderr}`).toBe(0);
    expect(addResult.stderr.split('\n')).toContain(
      'release-please-config.json sets "extra-label": "release", which does not include "bot": ' +
        'every release pull request in this repository will fail the required Issue Reference ' +
        'check. Add "bot" to extra-label.',
    );
    expect(((await readJson(configPath)) as Record<string, unknown>)['extra-label']).toBe('release');
    // Two commands at runCLI's 60 s default: budgeted as their sum plus the slack (gco-devkit#1838).
  }, 60_000 + 60_000 + TEST_SLACK);
});

// ─── 6.7 add duplicate test ───────────────────────────────────────────────────

describe('6.7 add — duplicate component fails', () => {
  it('exits with non-zero code when adding same worker twice', async () => {
    // Create project
    await runCLI(
      [
        'create', 'dup-project',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--website', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    const projectDir = path.join(tmpDir, 'dup-project');

    // First add succeeds
    const firstAdd = await runCLI(['add', 'worker', 'api', '--area', 'user'], { cwd: projectDir });
    expect(firstAdd.exitCode, `first add failed: ${firstAdd.stderr}`).toBe(0);

    // Second add of same component fails
    const secondAdd = await runCLI(['add', 'worker', 'api', '--area', 'user'], { cwd: projectDir });
    expect(secondAdd.exitCode).not.toBe(0);
    expect(secondAdd.stderr.toLowerCase()).toMatch(/already exists/i);
    // Three commands at runCLI's 60 s default: budgeted as their sum plus the slack (gco-devkit#1838).
  }, 60_000 + 60_000 + 60_000 + TEST_SLACK);
});

// ─── project check ───────────────────────────────────────────────────────────

describe('project check', () => {
  const WORKER_FIX = 'Replace its "databases" with "bindings": [{"kind":"d1","to":"main"}].';

  async function scaffold(): Promise<string> {
    const created = await runCLI(
      ['create', 'checked', '--org', 'test-org', '--domain', 'test.dev', '--worker', 'api', '--area', 'api=user', '--d1', 'main', '--no-install', '--no-git'],
      { cwd: tmpDir },
    );
    expect(created.exitCode, created.stderr).toBe(0);
    return path.join(tmpDir, 'checked');
  }

  async function editSpec(dir: string, edit: (spec: { components: Record<string, unknown>[] }) => void): Promise<string> {
    const specPath = path.join(dir, '.gco.spec.json');
    const spec = JSON.parse(await readFile(specPath, 'utf-8')) as { components: Record<string, unknown>[] };
    edit(spec);
    const edited = JSON.stringify(spec, null, 2) + '\n';
    await writeFile(specPath, edited, 'utf-8');
    return edited;
  }

  const COMMANDS: [string, string[]][] = [
    ['add worker', ['add', 'worker', 'second', '--area', 'second']],
    ['add database', ['add', 'database', 'd1', 'audit']],
    ['add schema', ['add', 'schema', 'main', 'extra']],
    ['add binding', ['add', 'binding', 'api', 'd1', 'main']],
    ['dev use-local-deps', ['dev', 'use-local-deps', '--devkit-path', path.join(import.meta.dirname, '../../..'), '--dry-run']],
    ['dev use-published-deps', ['dev', 'use-published-deps', '--dry-run']],
  ];

  it('create writes a worker\'s D1 binding as a typed entry', async () => {
    const dir = await scaffold();
    const spec = JSON.parse(await readFile(path.join(dir, '.gco.spec.json'), 'utf-8')) as {
      components: Record<string, unknown>[];
    };
    const worker = spec.components.find((c) => c['name'] === 'api')!;
    expect(worker['bindings']).toEqual([{ kind: 'd1', to: 'main' }]);
    expect(worker).not.toHaveProperty('databases');
  }, 120_000);

  it('every command refuses a worker with databases and leaves the manifest as it was', async () => {
    const dir = await scaffold();
    const edited = await editSpec(dir, (spec) => {
      const worker = spec.components.find((c) => c['name'] === 'api')!;
      delete worker['bindings'];
      worker['databases'] = ['main'];
    });

    for (const [label, args] of COMMANDS) {
      const result = await runCLI(args, { cwd: dir });
      expect(result.exitCode, `${label}: ${result.stdout}`).not.toBe(0);
      expect(result.stderr, label).toContain(WORKER_FIX);
      expect(await readFile(path.join(dir, '.gco.spec.json'), 'utf-8'), label).toBe(edited);
    }
  }, 300_000);

  it('every command refuses a project whose recorded directory is gone, naming it', async () => {
    const dir = await scaffold();
    const specPath = path.join(dir, '.gco.spec.json');
    const intact = await readFile(specPath, 'utf-8');
    const moveApi = (spec: { components: Record<string, unknown>[] }): void => {
      spec.components.find((c) => c['name'] === 'api')!['path'] = 'edge/workers/moved';
    };
    const treeOf = async (): Promise<Record<string, string>> => {
      const entries = await readdir(dir, { recursive: true, withFileTypes: true });
      const files = entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
      return Object.fromEntries(await Promise.all(files.map(async (f): Promise<[string, string]> => [path.relative(dir, f), await readFile(f, 'base64')])));
    };
    const refuses = async (label: string, args: string[]): Promise<void> => {
      const before = await treeOf();
      const result = await runCLI(args, { cwd: dir });
      expect(result.exitCode, `${label}: ${result.stdout}`).not.toBe(0);
      expect(result.stderr, label).toContain('records path "edge/workers/moved", which is not a directory');
      expect(await treeOf(), label).toEqual(before);
    };

    await editSpec(dir, moveApi);
    for (const [label, args] of COMMANDS) {
      if (label !== 'dev use-published-deps') await refuses(label, args.filter((a) => a !== '--dry-run'));
    }

    // use-published-deps has something to remove only in a linked project.
    await writeFile(specPath, intact, 'utf-8');
    const linked = await runCLI(['dev', 'use-local-deps', '--devkit-path', path.join(import.meta.dirname, '../../..')], { cwd: dir });
    expect(linked.exitCode, linked.stderr).toBe(0);
    await editSpec(dir, moveApi);
    await refuses('dev use-published-deps', ['dev', 'use-published-deps']);
  }, 300_000);

  it("every command refuses a worker without its generated file or region, naming both, and writes nothing", async () => {
    const dir = await scaffold();
    await rm(path.join(dir, 'edge/workers/api/src/worker.generated.ts'));
    const wranglerPath = path.join(dir, 'edge/workers/api/wrangler.toml');
    const wrangler = await readFile(wranglerPath, 'utf-8');
    await writeFile(wranglerPath, wrangler.slice(0, wrangler.indexOf('# BEGIN generated: bindings')), 'utf-8');
    const treeOf = async (): Promise<Record<string, string>> => {
      const entries = await readdir(dir, { recursive: true, withFileTypes: true });
      const files = entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
      return Object.fromEntries(await Promise.all(files.map(async (f): Promise<[string, string]> => [path.relative(dir, f), await readFile(f, 'base64')])));
    };
    const before = await treeOf();

    for (const [label, args] of COMMANDS) {
      const result = await runCLI(args, { cwd: dir });
      expect(result.exitCode, `${label}: ${result.stdout}`).not.toBe(0);
      expect(result.stderr, label).toContain('edge/workers/api/src/worker.generated.ts is missing');
      expect(result.stderr, label).toContain('edge/workers/api/wrangler.toml holds no generated bindings region');
      expect(await treeOf(), label).toEqual(before);
    }
  }, 300_000);

  it('names each mismatch in one refusal', async () => {
    const dir = await scaffold();
    await editSpec(dir, (spec) => {
      const worker = spec.components.find((c) => c['name'] === 'api')!;
      delete worker['bindings'];
      worker['databases'] = ['main'];
      spec.components.push({ name: 'web', type: 'frontend', path: 'frontend/web' });
      spec.components.push({ name: 'api', type: 'go', path: 'server/api' });
    });
    await rm(path.join(dir, 'edge/d1/main'), { recursive: true });

    const result = await runCLI(['add', 'worker', 'second', '--area', 'second'], { cwd: dir });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(WORKER_FIX);
    expect(result.stderr).toContain('"type": "frontend"');
    expect(result.stderr).toContain('Component name "api" appears 2 times');
    expect(result.stderr).toContain('Database "d1/main" records path "edge/d1/main", which is not a directory');
  }, 120_000);

  it('help and completion still run in a project the check refuses', async () => {
    const dir = await scaffold();
    await editSpec(dir, (spec) => {
      spec.components.push({ name: 'web', type: 'frontend', path: 'frontend/web' });
    });

    expect((await runCLI(['help'], { cwd: dir })).exitCode).toBe(0);
    expect((await runCLI(['completion', 'zsh'], { cwd: dir })).exitCode).toBe(0);
  }, 120_000);
});

// ─── 6.8 add multi-component test ────────────────────────────────────────────

describe('6.8 add — multiple components accumulate in config', () => {
  it('adds website admin + go payments, both appear in workspace and manifest', async () => {
    // Create minimal project
    await runCLI(
      [
        'create', 'multi-project',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--website', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    const projectDir = path.join(tmpDir, 'multi-project');

    // Add website admin
    const addFe = await runCLI(['add', 'website', 'admin'], { cwd: projectDir });
    expect(addFe.exitCode, `add website admin failed: ${addFe.stderr}`).toBe(0);

    // Add go payments
    const addBe = await runCLI(['add', 'go', 'payments', '--area', 'payments'], { cwd: projectDir });
    expect(addBe.exitCode, `add go payments failed: ${addBe.stderr}`).toBe(0);

    // Both component directories exist
    expect(await dirExists(path.join(projectDir, 'website', 'admin')), 'website/admin').toBe(true);
    expect(await dirExists(path.join(projectDir, 'server', 'payments')), 'server/payments').toBe(true);

    // pnpm-workspace.yaml contains exact website paths
    const wsContent = await readText(path.join(projectDir, 'pnpm-workspace.yaml'));
    expect(wsContent).toContain('website/main');
    expect(wsContent).toContain('website/admin');

    // Manifest has all three website components + go
    const spec = await readJson(path.join(projectDir, '.gco.spec.json')) as Record<string, unknown>;
    const components = spec['components'] as { type: string; name: string }[];

    const websiteNames = components.filter((c) => c.type === 'website').map((c) => c.name);
    const backendNames = components.filter((c) => c.type === 'go').map((c) => c.name);
    expect(websiteNames).toContain('main');
    expect(websiteNames).toContain('admin');
    expect(backendNames).toContain('payments');
    // Three commands at runCLI's 60 s default: at vitest's 60 s the test timed out on a loaded fleet runner
    // (gco-devkit#1790), so its budget is their sum plus the slack, and a slow command fails first.
  }, 60_000 + 60_000 + 60_000 + TEST_SLACK);
});

// ─── 6.12 config validity test ────────────────────────────────────────────────

describe('6.12 config validity — all generated YAML/JSON files parse cleanly', () => {
  it('all config files in a full project are syntactically valid', async () => {
    const result = await runCLI(
      [
        'create', 'config-validity',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--website', 'main',
        '--worker', 'api', '--area', 'api=user',
        '--go', 'svc', '--internal', 'svc',
        '--d1', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    expect(result.exitCode, `create failed: ${result.stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'config-validity');

    // YAML files — must parse without throwing
    const yamlFiles = [
      'pnpm-workspace.yaml',
      'compose.yaml',
      'lefthook.yml',
      '.github/workflows/renovate.yml',
      // Root workflow files
      '.github/workflows/release.yml',
      '.github/workflows/go-deploy.yml',
      '.github/workflows/worker-deploy.yml',
      // Component workflow files (all component types present in 6.12)
      '.github/workflows/worker-api-ci.yml',
      '.github/workflows/go-svc-ci.yml',
      '.github/workflows/website-main-ci.yml',
    ];

    for (const yamlFile of yamlFiles) {
      const filePath = path.join(projectDir, yamlFile);
      const content = await readText(filePath);
      let parsed: unknown;
      expect(() => {
        parsed = parseYaml(content);
      }, `${yamlFile} is not valid YAML`).not.toThrow();
      expect(parsed, `${yamlFile} parsed to null/undefined`).not.toBeNull();
    }

    // JSON files — must parse without throwing
    const jsonFiles = [
      'package.json',
      'renovate.json',
      '.github/release-please-config.json',
      '.release-please-manifest.json',
    ];

    for (const jsonFile of jsonFiles) {
      const filePath = path.join(projectDir, jsonFile);
      const content = await readText(filePath);
      let parsed: unknown;
      expect(() => {
        parsed = JSON.parse(content);
      }, `${jsonFile} is not valid JSON`).not.toThrow();
      expect(parsed, `${jsonFile} parsed to null/undefined`).not.toBeNull();
    }
  });
});
