/**
 * The two branch guards — `prevent-commit-to-main` and `prevent-push-to-main` —
 * driven through REAL `git commit` / `git push` against a throwaway local bare
 * remote, with the lefthook binary this workspace locks. galanov-and-co/gco-portfolio#82.
 *
 * WHY IT EXISTS. Each guard's body tests only the checked-out branch, but
 * lefthook decides whether to RUN a command from a file set. A `run:` that
 * substitutes no file template is skipped — `(skip) no matching push files` /
 * `no matching staged files` — whenever that set is empty
 * (lefthook v2.1.10 `internal/run/controller/command/build_command.go` 51–80).
 * The push set is `git diff --name-only HEAD @{push}` (falling back to
 * `HEAD <origin HEAD branch>`), filtered to files that exist: it depends on HEAD
 * against its upstream, never on what is pushed. So from a `main` checkout an
 * empty commit, a deletion-only commit, a branch deletion, a branch creation and
 * a push with no upstream all went through unguarded, as did
 * `git commit --allow-empty`.
 *
 * THE BINDING. Each guard carries `files: echo lefthook.yml` and substitutes
 * `{files}` in its `run:`. A non-empty substitution takes lefthook's early
 * return (`if b.opts.Force || len(replacedFiles) != 0`, line 47) before either
 * skip branch. Both lines are load-bearing: without `files:` the substitution is
 * empty and the command is skipped with `no files for inspection` in EVERY cell,
 * including the ones that fired before the fix. `check:guards` therefore asserts
 * both lines in every repository; the last block here proves it does.
 *
 * WHAT IS ASSERTED, AND AGAINST WHAT.
 *  - Both guard commands are read from the parsed `lefthook.yml` of devkit's own
 *    root AND of the scaffolder's template, never restated, and the two must be
 *    equal — a template that drifted from the root would otherwise be tested by
 *    nothing here.
 *  - Every cell asserts the whole verdict: whether the guard's own banner was
 *    emitted, git's exit code, and the resulting refs, labelled. A refused cell
 *    must leave the remote (or local `main`) exactly as it was.
 *
 * HERMETIC ON PURPOSE. Which cells skip before the fix depends on the machine's
 * git config (measured: C7 skips under `push.default=simple` and fires under
 * `current`), and the installed hook silently exits 0 when it cannot find
 * lefthook. So every spawn runs with `GIT_CONFIG_GLOBAL` naming a file that
 * holds only `maintenance.auto = false`, `GIT_CONFIG_NOSYSTEM=1`, every inherited `GIT_*` and `LEFTHOOK*` variable
 * removed, `push.default` pinned per repository, and `LEFTHOOK_BIN` set to the
 * platform binary resolved exactly as the `lefthook` package's own `get-exe.js`
 * resolves it — whose version must equal the lockfile's.
 */

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';
import { parseProjectLockfile } from '../harness/pnpm-lockfile-document.js';

const ROOT_LEFTHOOK = path.join(DEVKIT_ROOT, 'lefthook.yml');
const TEMPLATE_LEFTHOOK = path.join(PACKAGE_ROOT, 'templates/root/lefthook.yml.eta');
const ROOT_PACKAGE_JSON = path.join(DEVKIT_ROOT, 'package.json');
const TEMPLATE_PACKAGE_JSON = path.join(PACKAGE_ROOT, 'templates/root/package.json.eta');

const PUSH_BANNER = 'prevent-push-to-main: refusing to push while on main';
const COMMIT_BANNER = 'prevent-commit-to-main: refusing to commit directly on main';

const CELL_TIMEOUT = 120_000;

// ─── the lefthook binary, resolved as the package resolves it ────────────────

function resolveLefthookBinary(): string {
  // Realpath first: `node_modules/lefthook` is a pnpm symlink, and the platform package
  // is a sibling only of its real location — where `get-exe.js` itself resolves from.
  const requireFromLefthook = createRequire(
    realpathSync(path.join(DEVKIT_ROOT, 'node_modules/lefthook/package.json')),
  );
  const os = ['win32', 'cygwin'].includes(process.platform) ? 'windows' : process.platform;
  const ext = os === 'windows' ? '.exe' : '';
  return requireFromLefthook.resolve(`lefthook-${os}-${process.arch}/bin/lefthook${ext}`);
}

function lockedLefthookVersion(): string {
  const lock = parseProjectLockfile<{
    importers?: Record<string, { devDependencies?: Record<string, { version?: string }> }>;
  }>(readFileSync(path.join(DEVKIT_ROOT, 'pnpm-lock.yaml'), 'utf-8'));
  const version = lock.importers?.['.']?.devDependencies?.['lefthook']?.version;
  if (!version) throw new Error('pnpm-lock.yaml locks no root devDependency `lefthook`');
  return version;
}

const LEFTHOOK_BIN = resolveLefthookBinary();

/** The inherited environment, with every git and lefthook control removed. */
function hermeticEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('GIT_') || key.startsWith('LEFTHOOK')) continue;
    env[key] = value;
  }
  return {
    ...env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'guard-test',
    GIT_AUTHOR_EMAIL: 'guard-test@example.invalid',
    GIT_COMMITTER_NAME: 'guard-test',
    GIT_COMMITTER_EMAIL: 'guard-test@example.invalid',
    LEFTHOOK_BIN,
    NO_COLOR: '1',
    ...extra,
  };
}

function run(
  cmd: string,
  args: readonly string[],
  cwd: string,
  extra: Record<string, string> = {},
): SpawnSyncReturns<string> {
  return spawnSync(cmd, args, { cwd, encoding: 'utf-8', env: hermeticEnv(extra) });
}

/** A setup step: must succeed, with lefthook switched off so it cannot interfere. */
function setup(cwd: string, ...args: string[]): string {
  const result = run('git', args, cwd, { LEFTHOOK: '0' });
  if (result.status !== 0) {
    throw new Error(
      `setup \`git ${args.join(' ')}\` failed in ${cwd}:\n${result.stdout}${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

// ─── the guard commands, read from the two documents ─────────────────────────

type Command = Record<string, unknown>;

async function guardCommands(file: string): Promise<{ commit: Command; push: Command }> {
  const doc = parseYaml(await readFile(file, 'utf-8')) as {
    'pre-commit'?: { commands?: Record<string, Command> };
    'pre-push'?: { commands?: Record<string, Command> };
  };
  const commit = doc['pre-commit']?.commands?.['prevent-commit-to-main'];
  const push = doc['pre-push']?.commands?.['prevent-push-to-main'];
  if (!commit || !push) throw new Error(`${file} does not declare both branch guards`);
  return { commit, push };
}

/** A `lefthook.yml` carrying exactly the two guards, as the source declares them. */
function guardsOnlyConfig(guards: { commit: Command; push: Command }): string {
  return stringifyYaml({
    'pre-commit': { commands: { 'prevent-commit-to-main': guards.commit } },
    'pre-push': { commands: { 'prevent-push-to-main': guards.push } },
  });
}

// ─── fixture: a bare remote, a seeded main + feat/x, and a clone ─────────────

const created: string[] = [];

// From git 2.54 a commit, or the receive-pack behind a local push, starts a detached `git maintenance run --auto`
// whose repack writes into `.git/objects` after the command has returned, racing `afterAll`'s deletion. The global
// config file turns it off; config passed by `-c` would not reach the remote's receive-pack.
let globalConfig = '';
beforeAll(async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'gco-branch-guards-config-'));
  created.push(dir);
  globalConfig = path.join(dir, 'gitconfig');
  await writeFile(globalConfig, '[maintenance]\n\tauto = false\n');
});

afterAll(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

interface Fixture {
  readonly root: string;
  readonly remote: string;
  readonly clone: string;
  readonly seed: string;
  readonly seedSha: string;
}

async function makeFixture(config: string): Promise<Fixture> {
  const root = await mkdtemp(path.join(tmpdir(), 'gco-branch-guards-'));
  created.push(root);
  const remote = path.join(root, 'remote.git');
  const seed = path.join(root, 'seed');
  const clone = path.join(root, 'clone');

  setup(root, 'init', '-q', '--bare', '-b', 'main', remote);
  setup(root, 'init', '-q', '-b', 'main', seed);
  await writeFile(path.join(seed, 'a.txt'), 'a\n');
  await writeFile(path.join(seed, 'b.txt'), 'b\n');
  await writeFile(path.join(seed, 'lefthook.yml'), config);
  setup(seed, 'add', 'a.txt', 'b.txt', 'lefthook.yml');
  setup(seed, 'commit', '-q', '-m', 'seed');
  setup(seed, 'push', '-q', remote, 'main', 'main:refs/heads/feat/x');
  const seedSha = setup(seed, 'rev-parse', 'HEAD');

  setup(root, 'clone', '-q', remote, clone);
  // Pinned, not inherited: which pre-fix cells skip depends on it.
  setup(clone, 'config', 'push.default', 'simple');
  const install = run(LEFTHOOK_BIN, ['install'], clone);
  if (install.status !== 0) {
    throw new Error(`lefthook install failed:\n${install.stdout}${install.stderr}`);
  }
  return { root, remote, clone, seed, seedSha };
}

function refs(gitDir: string, pattern: string): Record<string, string> {
  const out = setup(gitDir, 'for-each-ref', '--format=%(refname:short) %(objectname)', pattern);
  const map: Record<string, string> = {};
  for (const line of out.split('\n').filter(Boolean)) {
    const [name, sha] = line.split(' ');
    map[name!] = sha!;
  }
  return map;
}

/** Name each sha by the fixture commit it is, so expectations need no raw shas. */
function labelled(
  map: Record<string, string>,
  labels: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, sha] of Object.entries(map)) {
    out[name] = Object.entries(labels).find(([, s]) => s === sha)?.[0] ?? `unlabelled:${sha}`;
  }
  return out;
}

/** Read `guard`'s summary line: `✓ guard (0.01 seconds)`, `guard (skip) …` up to lefthook 2.2; `✓ guard  · 3ms`, `○ guard  · …` from 2.3. */
function lefthookReport(output: string, guard: string): LefthookReport {
  const lines = output.split('\n').map((line) => line.replace(/^[\s│┃]+/, '').trimEnd());
  const starts = (...heads: string[]): boolean =>
    lines.some((line) => heads.some((head) => line.startsWith(head)));
  if (starts(`${guard} (skip)`, `○ ${guard}  · `)) return 'skipped';
  if (starts(`✓ ${guard} (`, `✓ ${guard}  · `)) return 'passed';
  if (starts(`✗ ${guard} (`, `✗ ${guard}  · `)) return 'failed';
  return 'absent';
}

function bannerEmitted(output: string, banner: string): boolean {
  return output.split('\n').some((line) => line.trim() === banner);
}

// ─── the cells ───────────────────────────────────────────────────────────────

/**
 * What lefthook's own summary reports for the guard: `✓ <guard>` (ran, passed),
 * `✗ <guard>` (ran, failed), `<guard> (skip) …` (never ran), or no line at all.
 * `fired` alone cannot tell a feature-branch guard that ran and passed from one
 * lefthook skipped — both print no banner and exit 0.
 */
type LefthookReport = 'passed' | 'failed' | 'skipped' | 'absent';

interface Verdict {
  readonly fired: boolean;
  readonly lefthook: LefthookReport;
  readonly exitCode: number | null;
  readonly refsAfter: Record<string, string>;
}

interface Cell {
  readonly id: string;
  readonly title: string;
  /** Arrange the clone (lefthook off). Returns extra sha labels, e.g. `up`. */
  readonly arrange: (fx: Fixture) => Record<string, string> | Promise<Record<string, string>>;
  /** The operation under test, run with lefthook live. */
  readonly act: readonly string[];
  /** `push` cells read the remote's refs; `commit` cells read the clone's `main`. */
  readonly kind: 'push' | 'commit';
  readonly expected: Verdict;
}

const commitFile = async (fx: Fixture, name = 'n.txt'): Promise<void> => {
  await writeFile(path.join(fx.clone, name), `${name}\n`);
  setup(fx.clone, 'add', name);
  setup(fx.clone, 'commit', '-q', '-m', `add ${name}`);
};

const SEEDED = { 'feat/x': 'seed', main: 'seed' } as const;

const refused = (refsAfter: Record<string, string>): Verdict => ({
  fired: true,
  lefthook: 'failed',
  exitCode: 1,
  refsAfter,
});

const CELLS: readonly Cell[] = [
  {
    id: 'C1',
    title: 'main, upstream set, a commit adding a file',
    kind: 'push',
    arrange: async (fx) => (await commitFile(fx), {}),
    act: ['push', 'origin', 'main'],
    expected: refused(SEEDED),
  },
  {
    id: 'C2',
    title: 'main, upstream set, an --allow-empty commit',
    kind: 'push',
    arrange: (fx) => (setup(fx.clone, 'commit', '-q', '--allow-empty', '-m', 'empty'), {}),
    act: ['push', 'origin', 'main'],
    expected: refused(SEEDED),
  },
  {
    id: 'C3',
    title: 'main, upstream set, a commit that only deletes a file',
    kind: 'push',
    arrange: (fx) => (
      setup(fx.clone, 'rm', '-q', 'b.txt'),
      setup(fx.clone, 'commit', '-q', '-m', 'del'),
      {}
    ),
    act: ['push', 'origin', 'main'],
    expected: refused(SEEDED),
  },
  {
    id: 'C4',
    title: 'main in sync with origin, deleting a remote branch',
    kind: 'push',
    arrange: () => ({}),
    act: ['push', 'origin', '--delete', 'feat/x'],
    expected: refused(SEEDED),
  },
  {
    id: 'C5',
    title: 'main ahead by a file commit, deleting a remote branch',
    kind: 'push',
    arrange: async (fx) => (await commitFile(fx), {}),
    act: ['push', 'origin', '--delete', 'feat/x'],
    expected: refused(SEEDED),
  },
  {
    id: 'C6',
    title: 'main in sync, creating a remote branch from HEAD',
    kind: 'push',
    arrange: () => ({}),
    act: ['push', 'origin', 'HEAD:refs/heads/feat/new'],
    expected: refused(SEEDED),
  },
  {
    id: 'C7',
    title: 'main, no upstream, origin/HEAD present, a file commit',
    kind: 'push',
    arrange: async (fx) => (
      setup(fx.clone, 'branch', '-q', '--unset-upstream', 'main'),
      await commitFile(fx),
      {}
    ),
    act: ['push', 'origin', 'main'],
    expected: refused(SEEDED),
  },
  {
    id: 'C8',
    title: 'main, no upstream, origin/HEAD removed, a file commit',
    kind: 'push',
    arrange: async (fx) => (
      setup(fx.clone, 'branch', '-q', '--unset-upstream', 'main'),
      setup(fx.clone, 'remote', 'set-head', 'origin', '-d'),
      await commitFile(fx),
      {}
    ),
    act: ['push', 'origin', 'main'],
    expected: refused(SEEDED),
  },
  {
    id: 'C9',
    title: 'main behind origin (a tracked file changed upstream), deleting a remote branch',
    kind: 'push',
    arrange: async (fx) => {
      await writeFile(path.join(fx.seed, 'a.txt'), 'a2\n');
      setup(fx.seed, 'commit', '-q', '-am', 'upstream change');
      setup(fx.seed, 'push', '-q', fx.remote, 'main');
      setup(fx.clone, 'fetch', '-q');
      return { up: setup(fx.seed, 'rev-parse', 'HEAD') };
    },
    act: ['push', 'origin', '--delete', 'feat/x'],
    expected: refused({ 'feat/x': 'seed', main: 'up' }),
  },
  {
    id: 'C10',
    title: 'a feature branch with a file commit, pushed',
    kind: 'push',
    arrange: async (fx) => (
      setup(fx.clone, 'switch', '-q', '-c', 'feat/y'),
      await commitFile(fx),
      {}
    ),
    act: ['push', '-u', 'origin', 'feat/y'],
    expected: {
      fired: false,
      lefthook: 'passed',
      exitCode: 0,
      refsAfter: { 'feat/x': 'seed', 'feat/y': 'head', main: 'seed' },
    },
  },
  {
    id: 'C11',
    title: 'a feature branch, deleting a remote branch',
    kind: 'push',
    arrange: (fx) => (setup(fx.clone, 'switch', '-q', '-c', 'feat/y'), {}),
    act: ['push', 'origin', '--delete', 'feat/x'],
    expected: { fired: false, lefthook: 'passed', exitCode: 0, refsAfter: { main: 'seed' } },
  },
  {
    id: 'C12',
    title:
      'a feature branch pushed to main by refspec (galanov-and-co/gco-portfolio#48, not this guard)',
    kind: 'push',
    arrange: async (fx) => (
      setup(fx.clone, 'switch', '-q', '-c', 'feat/y'),
      await commitFile(fx),
      {}
    ),
    act: ['push', 'origin', 'HEAD:main'],
    expected: {
      fired: false,
      lefthook: 'passed',
      exitCode: 0,
      refsAfter: { 'feat/x': 'seed', main: 'head' },
    },
  },
  {
    id: 'D1',
    title: 'a detached HEAD with a file commit, pushed to a new branch',
    kind: 'push',
    arrange: async (fx) => (setup(fx.clone, 'switch', '-q', '--detach'), await commitFile(fx), {}),
    act: ['push', 'origin', 'HEAD:refs/heads/feat/d'],
    expected: {
      fired: false,
      lefthook: 'passed',
      exitCode: 0,
      refsAfter: { 'feat/d': 'head', 'feat/x': 'seed', main: 'seed' },
    },
  },
  {
    id: 'P1',
    title: 'main, nothing staged, git commit --allow-empty',
    kind: 'commit',
    arrange: () => ({}),
    act: ['commit', '--allow-empty', '-m', 'empty on main'],
    expected: refused({ main: 'seed' }),
  },
  {
    id: 'P2',
    title: 'main, a file staged, git commit',
    kind: 'commit',
    arrange: async (fx) => {
      await writeFile(path.join(fx.clone, 'z.txt'), 'z\n');
      setup(fx.clone, 'add', 'z.txt');
      return {};
    },
    act: ['commit', '-m', 'file on main'],
    expected: refused({ main: 'seed' }),
  },
];

async function runCell(config: string, cell: Cell): Promise<Verdict> {
  const fx = await makeFixture(config);
  const extraLabels = await cell.arrange(fx);
  const head = setup(fx.clone, 'rev-parse', 'HEAD');
  const labels = { seed: fx.seedSha, ...extraLabels, head };

  const result = run('git', cell.act, fx.clone);
  const output = `${result.stdout}${result.stderr}`;
  const banner = cell.kind === 'push' ? PUSH_BANNER : COMMIT_BANNER;
  const after =
    cell.kind === 'push' ? refs(fx.remote, 'refs/heads') : refs(fx.clone, 'refs/heads/main');
  const verdict: Verdict = {
    fired: bannerEmitted(output, banner),
    lefthook: lefthookReport(
      output,
      cell.kind === 'push' ? 'prevent-push-to-main' : 'prevent-commit-to-main',
    ),
    exitCode: result.status,
    refsAfter: labelled(after, labels),
  };
  // The output is what a reader needs when the whole-value assertion fails.
  if (JSON.stringify(verdict) !== JSON.stringify(cell.expected)) {
    console.error(`[${cell.id}] git ${cell.act.join(' ')}\n${output}`);
  }
  return verdict;
}

// ─── the tests ───────────────────────────────────────────────────────────────

describe('branch guards run whatever lefthook computes as the file set (gco-portfolio#82)', () => {
  it('uses the lefthook the lockfile pins', () => {
    const version = run(LEFTHOOK_BIN, ['version'], DEVKIT_ROOT);
    expect(version.status).toBe(0);
    // lefthook 2.3 prints `› ` before the version.
    expect(version.stdout.trim().replace(/^› /, '')).toBe(lockedLefthookVersion());
  });

  it('the template declares the same two guard commands as the root', async () => {
    expect(await guardCommands(TEMPLATE_LEFTHOOK)).toEqual(await guardCommands(ROOT_LEFTHOOK));
  });

  for (const [source, file] of [
    ['root lefthook.yml', ROOT_LEFTHOOK],
    ['template lefthook.yml.eta', TEMPLATE_LEFTHOOK],
  ] as const) {
    describe(source, () => {
      for (const cell of CELLS) {
        it(
          `${cell.id}: ${cell.title}`,
          async () => {
            const config = guardsOnlyConfig(await guardCommands(file));
            expect(await runCell(config, cell)).toEqual(cell.expected);
          },
          CELL_TIMEOUT,
        );
      }
    });
  }
});

// ─── check:guards: the binding lines are asserted, and removing any one fails ──

const BINDING_LINES = ['files: echo lefthook.yml', ': {files}'] as const;
const GUARD_KEYS = ['prevent-commit-to-main', 'prevent-push-to-main'] as const;

async function rootCheckGuards(): Promise<string> {
  const pkg = JSON.parse(await readFile(ROOT_PACKAGE_JSON, 'utf-8')) as {
    scripts?: Record<string, string>;
  };
  const script = pkg.scripts?.['check:guards'];
  if (!script) throw new Error('gco-devkit/package.json declares no check:guards');
  const repositoryOnly = ' && node check-gh-repo-config-manifest.mjs';
  if (!script.endsWith(repositoryOnly)) {
    throw new Error(
      'gco-devkit check:guards must finish with the repository-only manifest assertion',
    );
  }
  return script.slice(0, -repositoryOnly.length);
}

/** The template is `.eta`, not JSON: read its one `check:guards` line and decode the string. */
async function templateCheckGuards(): Promise<string> {
  const lines = (await readFile(TEMPLATE_PACKAGE_JSON, 'utf-8'))
    .split('\n')
    .filter((line) => /^\s*"check:guards":/.test(line));
  if (lines.length !== 1) {
    throw new Error(
      `templates/root/package.json.eta carries ${lines.length} check:guards lines, not 1`,
    );
  }
  return JSON.parse(lines[0]!.replace(/^\s*"check:guards":\s*/, '').replace(/,\s*$/, '')) as string;
}

async function runCheckGuards(
  script: string,
  lefthookYml: string,
): Promise<{ status: number | null; stderr: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gco-check-guards-'));
  created.push(dir);
  await writeFile(path.join(dir, 'lefthook.yml'), lefthookYml);
  const result = spawnSync('sh', ['-c', script], {
    cwd: dir,
    encoding: 'utf-8',
    env: hermeticEnv(),
  });
  return { status: result.status, stderr: result.stderr };
}

/** Each binding line in the file, with the guard whose block it sits in. */
function bindingLineSites(text: string): { index: number; guard: string; line: string }[] {
  const lines = text.split('\n');
  const sites: { index: number; guard: string; line: string }[] = [];
  let guard: string | undefined;
  lines.forEach((raw, index) => {
    const key = /^\s*([a-z0-9-]+):\s*$/.exec(raw)?.[1];
    if (key) guard = key;
    const trimmed = raw.trim();
    if ((BINDING_LINES as readonly string[]).includes(trimmed) && guard) {
      sites.push({ index, guard, line: trimmed });
    }
  });
  return sites;
}

describe('check:guards asserts the binding (gco-portfolio#82)', () => {
  it('the template ships the same check:guards as devkit', async () => {
    expect(await templateCheckGuards()).toBe(await rootCheckGuards());
  });

  it("passes on devkit's own lefthook.yml and on the template's", async () => {
    const script = await rootCheckGuards();
    expect(await runCheckGuards(script, await readFile(ROOT_LEFTHOOK, 'utf-8'))).toEqual({
      status: 0,
      stderr: '',
    });
    expect(await runCheckGuards(script, await readFile(TEMPLATE_LEFTHOOK, 'utf-8'))).toEqual({
      status: 0,
      stderr: '',
    });
  });

  it('fails, naming the guard and the line, when any one binding line is removed', async () => {
    const script = await rootCheckGuards();
    const text = await readFile(ROOT_LEFTHOOK, 'utf-8');
    const sites = bindingLineSites(text);
    // Pinned members, so a mutation that emptied the set cannot pass vacuously.
    expect(sites.map(({ guard, line }) => `${guard} ${line}`)).toEqual(
      GUARD_KEYS.flatMap((guard) => BINDING_LINES.map((line) => `${guard} ${line}`)),
    );
    for (const site of sites) {
      const lines = text.split('\n');
      lines.splice(site.index, 1);
      expect(await runCheckGuards(script, lines.join('\n'))).toEqual({
        status: 1,
        stderr:
          `check:guards: ${site.guard} in lefthook.yml lacks '${site.line}' - lefthook skips it whenever ` +
          'the push or staged file set is empty (gco-portfolio#82)\n',
      });
    }
  });
});
