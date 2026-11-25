/**
 * The `changes` rule devkit CI's planner runs: which changes run the acceptance suite (`run`, `visual`) and which skip
 * `acceptance-parity` (`parity`).
 *
 * The file lists come from temporary repositories whose merge commit is built as GitHub builds a pull request's merge
 * ref (the base tip first parent, the head second), listed with the step's own `git diff --no-renames HEAD^1 HEAD`.
 * The workspace is devkit's real one, from `pnpm ls`, so "outside the closure" means what it means in CI.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { DEVKIT_ROOT } from '../acceptance/harness/devkit-root.js';
import { CATALOG_PATH, catalogPins, CROSS_CUTTING_FILES, SCAFFOLD_LIST_PATH } from '../acceptance/selection.js';
import { fleetFiles, HERMES_FILE, suiteFiles, VISUAL_FILE } from './acceptance-shards.mjs';
import {
  CGA_RELEASE_BRANCH,
  nonReleaseFiles,
  RELEASE_FILES,
  scaffoldListAt,
  checkClosure,
  classify,
  decide,
  devkitPackageNames,
  fullRunArtifactName,
  NIGHTLY_WORKFLOW,
  githubApi,
  linkedPackageDirs,
  readWorkspace,
  stepLog,
  summary,
  templatePackageNames,
  type Deps,
  type Workspace,
} from './acceptance-changes.mjs';

const scratch = mkdtempSync(path.join(tmpdir(), 'cga-acceptance-changes-unit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * Recording shims, first on `PATH` while the suite makes its real `readWorkspace` and `linkedPackageDirs` calls: `pnpm`
 * records its arguments and forwards to the real binary; every other package manager or alias records and exits 1.
 */
const SHIMMED_TOOLS = ['pnpx', 'npm', 'npx', 'yarn', 'yarnpkg', 'corepack', 'bun', 'bunx'];
const shims = mkdtempSync(path.join(tmpdir(), 'cga-acceptance-changes-shims-'));
const callLog = path.join(shims, 'calls.log');
afterAll(() => rmSync(shims, { recursive: true, force: true }));

/** A POSIX-shell single-quoted word. */
const shQuote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;

/** Writes the shims; `pnpm` forwards to `realPnpm`. */
function writeShims(realPnpm: string): void {
  const record = (tool: string) =>
    `printf '%s' ${shQuote(tool)} >> ${shQuote(callLog)}\nfor a in "$@"; do printf '\\037%s' "$a" >> ${shQuote(callLog)}; done\nprintf '\\n' >> ${shQuote(callLog)}\n`;
  writeFileSync(path.join(shims, 'pnpm'), `#!/bin/sh\n${record('pnpm')}exec ${shQuote(realPnpm)} "$@"\n`, { mode: 0o755 });
  for (const tool of SHIMMED_TOOLS) writeFileSync(path.join(shims, tool), `#!/bin/sh\n${record(tool)}exit 1\n`, { mode: 0o755 });
}

/** A recorded call: the tool and its arguments. */
interface SpawnedCall {
  readonly tool: string;
  readonly args: readonly string[];
}

/** pnpm's flags that take the next word as their value. */
const PNPM_VALUE_FLAGS = ['--filter', '--filter-prod', '-F', '-C', '--dir', '--test-pattern', '--changed-files-ignore-pattern'];
/** pnpm's subcommand in `args`: the first word that is neither a flag nor a flag's value (`PNPM_VALUE_FLAGS`). */
function pnpmSubcommand(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (PNPM_VALUE_FLAGS.includes(arg)) i++;
    else if (!arg.startsWith('-')) return arg;
  }
  return undefined;
}

let workspace: Workspace;
let linked: string[];
let devkitPackages: string[];
let spawned: SpawnedCall[];
beforeAll(async () => {
  const savedPath = process.env['PATH'] ?? '';
  const realPnpm = savedPath
    .split(path.delimiter)
    .map((dir) => path.join(dir, 'pnpm'))
    .find((file) => existsSync(file));
  if (realPnpm === undefined) throw new Error('no pnpm on PATH');
  writeShims(realPnpm);
  writeFileSync(callLog, '');
  process.env['PATH'] = `${shims}${path.delimiter}${savedPath}`;
  try {
    workspace = readWorkspace(DEVKIT_ROOT);
    linked = linkedPackageDirs(DEVKIT_ROOT);
  } finally {
    process.env['PATH'] = savedPath;
  }
  spawned = readFileSync(callLog, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [tool, ...args] = line.split('\x1f');
      return { tool: tool!, args };
    });
  devkitPackages = await devkitPackageNames(DEVKIT_ROOT);
});

describe('the planner scripts spawn only pnpm ls', () => {
  it('during the real readWorkspace and linkedPackageDirs calls, every spawned package manager is pnpm running ls', () => {
    expect(spawned.length).toBeGreaterThan(0);
    expect(spawned.filter((call) => call.tool !== 'pnpm')).toEqual([]);
    expect(spawned.filter((call) => pnpmSubcommand(call.args) !== 'ls')).toEqual([]);
  });

  it('reads the subcommand past flags and their values', () => {
    expect(pnpmSubcommand(['-r', 'ls', '--depth', '-1', '--json'])).toBe('ls');
    expect(pnpmSubcommand(['--filter', 'ls', 'install'])).toBe('install');
    expect(pnpmSubcommand(['--filter-prod', 'a...', '--filter-prod', 'b...', 'ls', '--json'])).toBe('ls');
    expect(pnpmSubcommand(['-C', 'tools/create-gco-app', 'install', '--frozen-lockfile'])).toBe('install');
    expect(pnpmSubcommand(['--frozen-lockfile'])).toBeUndefined();
  });
});

/** The real workspace and linked set, never pnpm or the network inside `decide`. */
function deps(extra: Partial<Deps> = {}): Deps {
  return { readWorkspace: () => workspace, linkedPackageDirs: () => linked, devkitPackages, ...extra };
}

function sh(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  }).trim();
}

function write(repo: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), text);
}

interface PullRequest {
  /** Files on the base before the branch point. */
  readonly base?: Record<string, string>;
  /** Files the branch writes. */
  readonly write?: Record<string, string>;
  /** Renames the branch makes, from → to. */
  readonly move?: Record<string, string>;
  /** Files the branch deletes. */
  readonly remove?: string[];
  /** Files `main` writes after the branch point. */
  readonly mainMoves?: Record<string, string>;
}

/**
 * A repository checked out at a GitHub-shaped merge commit: `HEAD^1` the base tip, `HEAD^2` the head. Returns the repo
 * and the head sha.
 */
function mergeRepo(pr: PullRequest): { repo: string; head: string } {
  const repo = mkdtempSync(path.join(scratch, 'repo-'));
  sh(repo, ['init', '-q', '-b', 'main']);
  for (const [file, text] of Object.entries({ 'README.md': 'root\n', ...pr.base })) write(repo, file, text);
  sh(repo, ['add', '-A']);
  sh(repo, ['commit', '-q', '-m', 'base']);
  sh(repo, ['checkout', '-q', '-b', 'feature']);
  for (const [file, text] of Object.entries(pr.write ?? {})) write(repo, file, text);
  for (const [from, to] of Object.entries(pr.move ?? {})) {
    mkdirSync(path.dirname(path.join(repo, to)), { recursive: true });
    sh(repo, ['mv', from, to]);
  }
  for (const file of pr.remove ?? []) sh(repo, ['rm', '-q', file]);
  sh(repo, ['add', '-A']);
  sh(repo, ['commit', '-q', '--allow-empty', '-m', 'head']);
  const head = sh(repo, ['rev-parse', 'HEAD']);
  sh(repo, ['checkout', '-q', 'main']);
  if (pr.mainMoves) {
    for (const [file, text] of Object.entries(pr.mainMoves)) write(repo, file, text);
    sh(repo, ['add', '-A']);
    sh(repo, ['commit', '-q', '-m', 'main moves']);
  }
  sh(repo, ['merge', '-q', '--no-ff', '--no-edit', 'feature']);
  return { repo, head };
}

function prEnv(head: string, extra: Record<string, string> = {}): Record<string, string> {
  return { GITHUB_EVENT_NAME: 'pull_request', PR_HEAD_SHA: head, GITHUB_REPOSITORY: 'o/r', ...extra };
}

/** The decision for a pull request writing `files`. */
function decideFiles(files: string[]) {
  const { repo, head } = mergeRepo({ write: Object.fromEntries(files.map((f) => [f, `${f}\n`])) });
  return decide(repo, prEnv(head), deps());
}

/** A scaffold list's text: `lines` in each of two scenarios. */
function scaffoldList(lines: string[]): string {
  return `${JSON.stringify({ 'root-only': lines, 'full-multi-stack': lines }, null, 2)}\n`;
}
const entry = (emitted: string, c = 'a') => `${emitted} 100644 ${c.repeat(64)}`;
const LIST_BASE = [entry('compose.yaml'), entry('osv-scanner.toml'), entry('package.json')];

/**
 * The decision for a pull request writing `files` and rewriting the scaffold list from `base` to `head`; `null` leaves
 * that side without a list (the base never had one, or the branch deletes it).
 */
function decideWithLists(files: string[], head: string[] | null, base: string[] | null = LIST_BASE) {
  const { repo, head: sha } = mergeRepo({
    base: base === null ? {} : { [SCAFFOLD_LIST_PATH]: scaffoldList(base) },
    write: {
      ...Object.fromEntries(files.map((f) => [f, `${f}\n`])),
      ...(head === null ? {} : { [SCAFFOLD_LIST_PATH]: scaffoldList(head) }),
    },
    remove: head === null && base !== null ? [SCAFFOLD_LIST_PATH] : [],
  });
  return decide(repo, prEnv(sha), deps());
}

/** The scaffold-list head of a change that emits a new `package.json`: a path outside the leaf set. */
const PACKAGE_JSON_CHANGE = [entry('compose.yaml'), entry('osv-scanner.toml'), entry('package.json', 'b')];

const flags = (d: { run: boolean; visual: boolean; parity: boolean }) => ({
  run: d.run,
  visual: d.visual,
  parity: d.parity,
});

describe('the workspace the rule reads', () => {
  it('holds create-gco-app, the i18n CLI and start-stack in the closure, and postgres-migrate outside it', () => {
    expect(workspace.closure).toEqual(expect.arrayContaining(['tools/create-gco-app', 'tools/i18n-cli', 'tools/start-stack']));
    expect(workspace.packages).toContain('tools/postgres-migrate');
    expect(workspace.closure).not.toContain('tools/postgres-migrate');
    expect(workspace.closure).toContain('packages/agent-codex');
  });

  it('links what a scaffold installs, wherever it lives, and nothing else', () => {
    expect(linked).toEqual(expect.arrayContaining(['configs/eslint', 'packages/i18n', 'packages/agent']));
    expect(linked).toEqual(expect.arrayContaining(['tools/i18n-cli', 'tools/gco-doctor', 'tools/start-stack']));
    expect(linked).not.toContain('tools/media-lab');
    expect(linked).not.toContain('tools/create-gco-app');
  });

  it('does not link agent-pi, which no template or catalog names', () => {
    expect(linked).not.toContain('packages/agent-pi');
  });
});

describe('a release of a package the templates do not link', () => {
  // gco-devkit#1179's files: agent-pi's release.
  const agentPiRelease = [
    '.release-please-manifest.json',
    'packages/agent-pi/CHANGELOG.md',
    'packages/agent-pi/package.json',
  ];

  it("skips the suite on agent-pi's release, #1179", () => {
    const { repo, head } = mergeRepo({ write: Object.fromEntries(agentPiRelease.map((f) => [f, `${f}\n`])) });
    const d = decide(
      repo,
      prEnv(head, { PR_HEAD_REF: 'release-please--branches--main--components--agent-pi' }),
      deps({ ghApi: () => { throw new Error('no lookup'); } }),
    );
    expect(flags(d)).toEqual({ run: false, visual: false, parity: false });
  });

  it('still runs the suite on a release of a package the templates link: agent, config-eslint', () => {
    expect(decideFiles(['.release-please-manifest.json', 'packages/agent/CHANGELOG.md', 'packages/agent/package.json']).run).toBe(true);
    expect(decideFiles(['configs/eslint/package.json']).run).toBe(true);
  });

  it('runs the suite on an i18n-cli source change, which a scaffold installs', () => {
    expect(decideFiles(['tools/i18n-cli/src/index.ts']).run).toBe(true);
  });

  it('skips the suite on media-lab, a tools app no scaffold installs', () => {
    expect(decideFiles(['tools/media-lab/src/index.ts']).run).toBe(false);
  });

  it("keeps vrt-runner's release, #1315: no run, and parity on its version.txt", () => {
    expect(
      flags(decideFiles(['.release-please-manifest.json', 'packages/vrt-runner/CHANGELOG.md', 'packages/vrt-runner/version.txt'])),
    ).toEqual({ run: false, visual: false, parity: true });
  });
});

describe('the linked set reads the templates', () => {
  /** A pnpm workspace under the scratch dir: `packages` maps a directory to its package name. */
  function fixtureRoot(templates: Record<string, string>, packages: Record<string, string> = {}): string {
    const root = mkdtempSync(path.join(scratch, 'ws-'));
    write(root, 'package.json', JSON.stringify({ name: 'fixture-root', private: true }));
    write(root, 'pnpm-workspace.yaml', 'packages:\n  - "pkgs/*"\n');
    for (const [dir, name] of Object.entries(packages)) {
      write(root, `${dir}/package.json`, JSON.stringify({ name, version: '0.0.0' }));
    }
    for (const [file, text] of Object.entries(templates)) write(root, file, text);
    return root;
  }

  const catalog = 'tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml';

  it('throws when neither the catalog nor any template manifest names an internal package', () => {
    const root = fixtureRoot({
      [catalog]: 'catalog:\n  vitest: 4.0.0\n',
      'tools/create-gco-app/templates/root/package.json.eta': JSON.stringify({ dependencies: { zod: '4.0.0' } }, null, 2),
    });
    expect(() => templatePackageNames(root)).toThrow(
      'no @galanov-and-co/* dependency in tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml or the templates\' manifests',
    );
  });

  it('reads the names from the catalog and from nested template manifests', () => {
    const root = fixtureRoot({
      [catalog]: "catalog:\n  '@galanov-and-co/config-eslint': 1.0.0\n",
      'tools/create-gco-app/templates/worker/package.json.eta': JSON.stringify({
        devDependencies: { '@galanov-and-co/start-stack': 'catalog:' },
      }, null, 2),
    });
    expect(templatePackageNames(root)).toEqual(['@galanov-and-co/config-eslint', '@galanov-and-co/start-stack']);
  });

  it('throws when the templates name no package the workspace holds', () => {
    const root = fixtureRoot(
      { [catalog]: "catalog:\n  '@galanov-and-co/not-in-this-workspace': 1.0.0\n", 'tools/create-gco-app/templates/.keep': '' },
      { 'pkgs/other': '@galanov-and-co/other' },
    );
    expect(() => linkedPackageDirs(root)).toThrow('the templates install no workspace package: the template read is wrong');
  });

  it('links the workspace package the templates name, in the same fixture shape', () => {
    const root = fixtureRoot(
      { [catalog]: "catalog:\n  '@galanov-and-co/other': 1.0.0\n", 'tools/create-gco-app/templates/.keep': '' },
      { 'pkgs/other': '@galanov-and-co/other' },
    );
    expect(linkedPackageDirs(root)).toEqual(['pkgs/other']);
  });
});

describe('the step log', () => {
  it('prints the closure and the linked set, start-stack included, beside the flags', () => {
    const d = decideFiles(['tools/start-stack/src/compose-bake-workaround.ts']);
    const log = stepLog(d);
    const closureLine = log.split('\n').find((line) => line.startsWith("create-gco-app's closure: "));
    const linkedLine = log.split('\n').find((line) => line.startsWith('linked packages: '));
    expect(closureLine?.split(': ')[1]?.split(', ')).toContain('tools/start-stack');
    expect(linkedLine?.split(': ')[1]?.split(', ')).toContain('tools/start-stack');
    expect(log).toContain('run: true, visual: true, hermes: true, parity: true');
    expect(log).toContain('tools/start-stack/src/compose-bake-workaround.ts: run (a package the templates link), parity');
    // The selection, as the summary shows it: the count, and each file's rule.
    expect(log).toMatch(/^selected \(\d+\): \S/m);
    expect(log).toMatch(/^tools\/start-stack\/src\/compose-bake-workaround\.ts: selection .*, selects \S+$/m);
  });
});

describe('the parity skip set and the run rule', () => {
  it("skips #1185's list: a release of a package outside the closure", () => {
    const d = decideFiles([
      'tools/postgres-migrate/CHANGELOG.md',
      'tools/postgres-migrate/package.json',
      '.release-please-manifest.json',
    ]);
    // A postgres scaffold installs postgres-migrate, so its release runs the suite; parity still skips it.
    expect(flags(d)).toEqual({ run: true, visual: true, parity: false });
  });

  it('skips Markdown outside create-gco-app', () => {
    expect(flags(decideFiles(['docs/notes.md', 'tools/media-lab/README.md']))).toEqual({
      run: false,
      visual: false,
      parity: false,
    });
  });

  it("runs #1181's list: agent-codex is in the closure", () => {
    expect(decideFiles(['packages/agent-codex/src/index.ts']).parity).toBe(true);
  });

  it('runs on a non-ASCII create-gco-app path, matched as written', () => {
    const file = 'tools/create-gco-app/templates/root/ünïcode-名前.txt';
    const d = decideWithLists([file], [...LIST_BASE, entry('ünïcode-名前.txt')]);
    expect(d.files.map((f) => f.file)).toEqual([SCAFFOLD_LIST_PATH, file]);
    expect(flags(d)).toEqual({ run: true, visual: true, parity: true });
    expect(d.selection?.output?.emitted).toEqual([{ path: 'ünïcode-名前.txt', leaf: false }]);
  });

  it.each([
    ['a create-gco-app test', 'tools/create-gco-app/acceptance/tests/run-root-checks.acceptance.test.ts', true],
    ['a closure package the templates link', 'packages/i18n/src/index.ts', true],
    ['start-stack', 'tools/start-stack/src/compose-bake-workaround.ts', true],
    ['a reusable workflow', '.github/workflows/gco-frontend-ci.yml', true],
    ['a composite action', '.github/actions/setup-node-pnpm/action.yml', true],
    ['the root lockfile', 'pnpm-lock.yaml', true],
    ['an unlisted root file', 'ci-install.mjs', false],
  ])('runs the parity guard on %s', (_label, file, run) => {
    const d = decideFiles([file]);
    expect(d.parity).toBe(true);
    expect(d.run).toBe(run);
  });

  it('runs the parity guard and the suite on a root template that emits a path outside the leaf set', () => {
    const d = decideWithLists(['tools/create-gco-app/templates/root/package.json.eta'], PACKAGE_JSON_CHANGE);
    expect(flags(d)).toEqual({ run: true, visual: true, parity: true });
    expect(d.selection?.all).toBe(true);
    expect(stepLog(d)).toContain('emitted package.json: everything');
  });

  it('runs the suite on a root-lockfile-only change, as Renovate lockfile maintenance makes', () => {
    // The harness links devkit packages (`useLocalDeps`) whose production dependencies resolve from this lockfile, so
    // a transitive bump can break a scaffold.
    const d = decideFiles(['pnpm-lock.yaml']);
    expect(flags(d)).toEqual({ run: true, visual: true, parity: true });
    expect(d.files[0]?.runReason).toBe('the root lockfile');
  });

  it('skips the suite on Markdown-only edits to the linked tools apps and packages', () => {
    const d = decideFiles([
      'tools/i18n-cli/README.md',
      'tools/start-stack/CHANGELOG.md',
      'tools/gco-doctor/docs/usage.md',
      'packages/i18n/README.md',
    ]);
    expect(flags(d)).toEqual({ run: false, visual: false, parity: false });
  });

  it("runs the suite on Markdown under a linked package's src/, which it reads at runtime", () => {
    // packages/agent-claude/src/options.ts reads `./prompt.md` at import.
    const d = decideFiles(['packages/agent-claude/src/prompt.md']);
    expect(d.run).toBe(true);
    expect(d.files[0]?.runReason).toBe('a package the templates link');
  });

  it('never classes a root file as outside the closure', () => {
    expect(classify('vitest.workspace.ts', { ...workspace, linked }).skip).toBe(false);
  });
});

describe('the merge-commit list', () => {
  it('runs when a guarded Markdown file moves out of create-gco-app to docs/', () => {
    const { repo, head } = mergeRepo({
      base: { 'tools/create-gco-app/NOTES.md': 'n\n' },
      move: { 'tools/create-gco-app/NOTES.md': 'docs/NOTES.md' },
    });
    const d = decide(repo, prEnv(head), deps());
    expect(d.files.map((f) => f.file).sort()).toEqual(['docs/NOTES.md', 'tools/create-gco-app/NOTES.md']);
    expect(flags(d)).toEqual({ run: true, visual: true, parity: true });
  });

  it('runs when an acceptance file moves into a package outside the closure', () => {
    const from = 'tools/create-gco-app/acceptance/tests/run-x.acceptance.test.ts';
    const { repo, head } = mergeRepo({
      base: { [from]: 'x\n' },
      move: { [from]: 'tools/postgres-migrate/run-x.acceptance.test.ts' },
    });
    expect(flags(decide(repo, prEnv(head), deps()))).toEqual({ run: true, visual: true, parity: true });
  });

  it('runs a 31-file list whose one guarded file sorts last', () => {
    const files = [
      ...Array.from({ length: 30 }, (_, i) => `docs/page-${String(i).padStart(2, '0')}.md`),
      'zz-root-file.txt',
    ];
    const d = decideFiles(files);
    expect(d.files).toHaveLength(31);
    expect(d.files.at(-1)?.file).toBe('zz-root-file.txt');
    expect(d.parity).toBe(true);
  });

  it("skips a skip-set-only PR after main changed create-gco-app past its branch point", () => {
    const { repo, head } = mergeRepo({
      write: { 'docs/only.md': 'o\n' },
      mainMoves: { 'tools/create-gco-app/src/later.ts': 'export {};\n' },
    });
    const d = decide(repo, prEnv(head), deps());
    expect(d.files.map((f) => f.file)).toEqual(['docs/only.md']);
    expect(flags(d)).toEqual({ run: false, visual: false, parity: false });
  });
});

describe('no fallback', () => {
  it('fails a checkout with no HEAD^2, as at depth 1', () => {
    const { repo } = mergeRepo({ write: { 'docs/a.md': 'a\n' } });
    const shallow = path.join(scratch, `shallow-${Date.now()}`);
    sh(scratch, ['clone', '-q', '--depth', '1', `file://${repo}`, shallow]);
    const head = sh(repo, ['rev-parse', 'HEAD^2']);
    expect(() => decide(shallow, prEnv(head), deps())).toThrow(/no HEAD\^2/);
  });

  it('fails when the second parent is not the head sha', () => {
    const { repo } = mergeRepo({ write: { 'docs/a.md': 'a\n' } });
    expect(() => decide(repo, prEnv('0'.repeat(40)), deps())).toThrow(/is not the pull request head/);
  });

  it('fails an empty list', () => {
    const { repo, head } = mergeRepo({});
    expect(() => decide(repo, prEnv(head), deps())).toThrow(/changes no file/);
  });

  it('fails an event other than push, pull_request or the nightly\'s', () => {
    expect(() => decide(scratch, { GITHUB_EVENT_NAME: 'merge_group' }, deps())).toThrow(/no rule/);
  });

  it.each([['tools/create-gco-app'], ['tools/i18n-cli']])('fails a closure lacking %s', (dir) => {
    expect(() => checkClosure(workspace.closure.filter((d) => d !== dir))).toThrow(dir);
    const { repo, head } = mergeRepo({ write: { 'docs/a.md': 'a\n' } });
    const broken = deps({ readWorkspace: () => ({ ...workspace, closure: workspace.closure.filter((d) => d !== dir) }) });
    expect(() => decide(repo, prEnv(head), broken)).toThrow(/closure lacks/);
  });
});

describe('the selection behind the path rule', () => {
  const worker = 'tools/create-gco-app/templates/components/worker/http/src/index.ts.eta';

  it('a worker-only change selects the worker set: run, no visual, no Hermes', () => {
    const d = decideFiles([worker, 'tools/create-gco-app/acceptance/inventory/scaffold-list.json']);
    expect({ run: d.run, visual: d.visual, hermes: d.hermes }).toEqual({ run: true, visual: false, hermes: false });
    expect(d.selection?.all).toBe(false);
    expect(fleetFiles(d.selected)).toContain('acceptance/tests/run-worker-checks.acceptance.test.ts');
    expect(fleetFiles(d.selected)).not.toContain('acceptance/tests/run-go-checks.acceptance.test.ts');
    expect(summary(d)).toContain('the worker family');
  });

  it('a website change selects the visual file, a mobile change the Hermes file', () => {
    const website = decideFiles(['tools/create-gco-app/templates/components/website/astro.config.ts.eta']);
    expect(website.selected).toContain(VISUAL_FILE);
    expect({ visual: website.visual, hermes: website.hermes }).toEqual({ visual: true, hermes: false });
    const mobile = decideFiles(['tools/create-gco-app/templates/components/mobile/app.config.ts.eta']);
    expect(mobile.selected).toContain(HERMES_FILE);
    expect({ visual: mobile.visual, hermes: mobile.hermes }).toEqual({ visual: false, hermes: true });
  });

  it('a change whose selection holds no fleet file sets no flag: the scaffold list alone', () => {
    const d = decideFiles(['tools/create-gco-app/acceptance/inventory/scaffold-list.json']);
    expect({ run: d.run, visual: d.visual, hermes: d.hermes, selected: d.selected }).toEqual({
      run: false,
      visual: false,
      hermes: false,
      selected: [],
    });
    expect(d.parity).toBe(true);
  });

  it('a change the path rule skips is never selected: a root README', () => {
    const d = decideFiles(['README.md']);
    expect({ run: d.run, visual: d.visual, hermes: d.hermes, selected: d.selected, selection: d.selection }).toEqual({
      run: false,
      visual: false,
      hermes: false,
      selected: [],
      selection: undefined,
    });
  });

  it('a skip-set file beside a template change does not widen the selection: a root README', () => {
    const alone = decideFiles([worker]);
    const withReadme = decideFiles([worker, 'README.md']);
    expect(withReadme.selection?.all).toBe(false);
    expect(withReadme.selected).toEqual(alone.selected);
    expect(withReadme.selection?.matches.map((m) => m.path)).toEqual([worker]);
  });

  it('a file neither in the skip set nor setting run still reaches the map: ci-install.mjs beside a template change', () => {
    const d = decideFiles([worker, 'ci-install.mjs']);
    const install = d.files.find((f) => f.file === 'ci-install.mjs');
    expect({ run: install?.run, skip: install?.skip }).toEqual({ run: false, skip: false });
    expect(d.selection?.matches.map((m) => m.path)).toEqual(['ci-install.mjs', worker]);
    expect(d.selection?.all).toBe(true);
  });

  it('never selects an acceptance file the change deletes', () => {
    const gone = 'acceptance/tests/run-go-checks.acceptance.test.ts';
    const { repo, head } = mergeRepo({ write: { [`tools/create-gco-app/${gone}`]: 'x\n' } });
    const d = decide(repo, prEnv(head), deps({ suiteFiles: () => suiteFiles().filter((f) => f !== gone) }));
    expect(d.selected).toEqual([]);
  });
});

describe('the root templates select by the scaffold list', () => {
  const ROOT_TEMPLATE = 'tools/create-gco-app/templates/root/osv-scanner.toml.eta';
  const LEAF_CHANGE = [entry('compose.yaml'), entry('osv-scanner.toml', 'b'), entry('package.json')];

  it('a root leaf change selects the cross-cutting set: its fleet files, no visual, no Hermes', () => {
    const d = decideWithLists([ROOT_TEMPLATE], LEAF_CHANGE);
    expect({ run: d.run, visual: d.visual, hermes: d.hermes }).toEqual({ run: true, visual: false, hermes: false });
    expect(d.selection?.all).toBe(false);
    expect(d.selected).toEqual(CROSS_CUTTING_FILES);
    expect(fleetFiles(d.selected)).toEqual(fleetFiles(CROSS_CUTTING_FILES));
    const log = stepLog(d);
    expect(log).toContain(`${ROOT_TEMPLATE}: selection ${ROOT_TEMPLATE.replace(/osv-scanner\.toml\.eta$/, '')}: `);
    expect(log).toContain('selects by the scaffold output');
    expect(log).toMatch(/^scaffold output: .*the cross-cutting set$/m);
    expect(log).toContain('emitted osv-scanner.toml: root leaf file: the cross-cutting set');
    expect(summary(d)).toContain('| `osv-scanner.toml` | root leaf file: the cross-cutting set |');
  });

  it.each([
    ['missing at HEAD^1', null, LEAF_CHANGE, /the scaffold list is missing at HEAD\^1: everything/],
    ['missing at HEAD', LIST_BASE, null, /the scaffold list is missing at HEAD: everything/],
  ])('a list %s selects everything, and the log says why', (_label, base, head, why) => {
    const d = decideWithLists([ROOT_TEMPLATE], head, base);
    expect(d.selection?.all).toBe(true);
    expect({ run: d.run, visual: d.visual, hermes: d.hermes }).toEqual({ run: true, visual: true, hermes: true });
    expect(stepLog(d)).toMatch(why);
  });

  it('an unparsable list selects everything, and the log says why', () => {
    const { repo, head } = mergeRepo({
      base: { [SCAFFOLD_LIST_PATH]: scaffoldList(LIST_BASE) },
      write: { [ROOT_TEMPLATE]: 'x\n', [SCAFFOLD_LIST_PATH]: '{ not json' },
    });
    const d = decide(repo, prEnv(head), deps());
    expect(d.selection?.all).toBe(true);
    expect(stepLog(d)).toMatch(/^scaffold output: the scaffold list at HEAD cannot be parsed \(.*\): everything$/m);
  });

  it("the planner's reader parses the committed list at HEAD, whatever its size", () => {
    expect(Object.keys(scaffoldListAt(DEVKIT_ROOT, 'HEAD')).length).toBeGreaterThan(0);
  });

  it('a pull request with no root-template path never reads the lists', () => {
    const d = decideFiles(['tools/create-gco-app/templates/components/worker/http/src/index.ts.eta']);
    expect(d.selection?.output).toBeUndefined();
    expect(stepLog(d)).not.toContain('scaffold output');
  });
});

describe('the catalog selects by the keys it changes', () => {
  const TEXT = readFileSync(path.join(DEVKIT_ROOT, CATALOG_PATH), 'utf8');
  const I18N_CLI = "'@galanov-and-co/i18n-cli'";
  /** `TEXT` with the value of the default-catalog key written `written` set to `to`, whatever it held. */
  function atValue(written: string, to: string): string {
    const pattern = new RegExp(`^(  ${written}): .*$`, 'm');
    if (!pattern.test(TEXT)) throw new Error(`the catalog has no ${written} line`);
    return TEXT.replace(pattern, `$1: ${to}`);
  }
  const i18nCliAt = (to: string) => atValue(I18N_CLI, to);
  /**
   * The real hunks, each side built from its literal line whatever the catalog holds today, so a routine bump of either
   * key leaves them as they were: gco-devkit#1577's i18n-cli 7.1.0 to 7.1.1, and gco-devkit#1501's msw 2.15.0 to 3.0.6.
   */
  const before1577 = i18nCliAt('7.1.0');
  const after1577 = i18nCliAt('7.1.1');
  const before1501 = atValue('msw', '2.15.0');
  const after1501 = atValue('msw', '3.0.6');
  const LIST = scaffoldList(LIST_BASE);

  /** A pull request that rewrites the catalog to `head` (`null` deletes it) beside the scaffold list and `extra`. */
  function catalogPr(head: string | null, extra: Record<string, string> = {}, base: string | null = TEXT, more: Partial<Deps> = {}) {
    const { repo, head: sha } = mergeRepo({
      base: { [SCAFFOLD_LIST_PATH]: LIST, ...(base === null ? {} : { [CATALOG_PATH]: base }) },
      write: { [SCAFFOLD_LIST_PATH]: scaffoldList(LEAF), ...(head === null ? {} : { [CATALOG_PATH]: head }), ...extra },
      remove: head === null ? [CATALOG_PATH] : [],
    });
    return decide(repo, prEnv(sha), deps(more));
  }
  const LEAF = [entry('compose.yaml'), entry('osv-scanner.toml', 'b'), entry('package.json')];

  it('reads the linked set from the checkout: every first-party catalog key is in it', () => {
    const catalog = (parseYaml(TEXT) as { catalog: Record<string, unknown> }).catalog;
    const keys = Object.keys(catalog).filter((key) => key.startsWith('@galanov-and-co/')).sort();
    expect(keys.length).toBeGreaterThan(0);
    expect(catalogPins(TEXT).filter((pin) => pin.catalog === 'default').map((pin) => pin.key).sort()).toEqual(keys);
    expect(keys.filter((key) => !devkitPackages.includes(key))).toEqual([]);
  });

  it("gco-devkit#1577's first-party pin selects no file: run false, parity true, and the log names the key", () => {
    const d = catalogPr(after1577, {}, before1577);
    expect({ run: d.run, visual: d.visual, hermes: d.hermes, parity: d.parity, selected: d.selected }).toEqual({
      run: false,
      visual: false,
      hermes: false,
      parity: true,
      selected: [],
    });
    const log = stepLog(d);
    expect(log).toContain(`${CATALOG_PATH}: selection ${CATALOG_PATH}: `);
    expect(log).toMatch(/^catalog: every changed key is a first-party package the harness links: nothing of its own$/m);
    expect(log).toContain('catalog key @galanov-and-co/i18n-cli (default): first-party linked\n');
    expect(summary(d)).toContain('| `@galanov-and-co/i18n-cli` | default | first-party linked |');
  });

  it.each([
    ['moved to a range', '^7.1.1'],
    ['given a trailing comment', '7.1.1 # held'],
  ])('a first-party linked pin %s selects everything, and the log names it other', (_label, to) => {
    const d = catalogPr(i18nCliAt(to));
    expect(d.selection?.all).toBe(true);
    expect(d.run).toBe(true);
    expect(stepLog(d)).toContain('catalog key @galanov-and-co/i18n-cli (default): other\n');
  });

  it("gco-devkit#1501's msw diff selects everything, and the log names msw other", () => {
    const d = catalogPr(after1501, {}, before1501);
    expect(d.selection?.all).toBe(true);
    expect({ run: d.run, visual: d.visual, hermes: d.hermes }).toEqual({ run: true, visual: true, hermes: true });
    expect(stepLog(d)).toContain('catalog key msw (default): other\n');
  });

  it("gco-devkit#1577's diff beside the root pnpm-lock.yaml selects everything", () => {
    const d = catalogPr(after1577, { 'pnpm-lock.yaml': 'lockfileVersion: 9.0\n' }, before1577);
    expect(d.selection?.all).toBe(true);
    expect(d.run).toBe(true);
  });

  it.each([
    ['at HEAD^1', TEXT, null, /^catalog: the catalog is missing at base: everything$/m],
    ['at HEAD', null, before1577, /^catalog: the catalog is missing at head: everything$/m],
  ])('a catalog missing %s selects everything, and the log says so', (_label, head, base, why) => {
    const d = catalogPr(head, {}, base);
    expect(d.selection?.all).toBe(true);
    expect(stepLog(d)).toMatch(why);
  });

  it("reads the linked set from a leaf module of Node built-ins, the one useLocalDeps reads", () => {
    const leaf = path.join(CGA, 'src', 'dev', 'devkit-packages.ts');
    expect(importSpecifiers(leaf).filter((spec) => !spec.startsWith('node:'))).toEqual([]);
    expect(importSpecifiers(path.join(CGA, 'src', 'dev', 'deps.ts'))).toContain('./devkit-packages.js');
    expect(importSpecifiers(path.join(CGA, 'scripts', 'acceptance-changes.mjs'))).toContain('../src/dev/devkit-packages.ts');
  });

  it('with no linked set read, a first-party pin selects everything', () => {
    const d = catalogPr(after1577, {}, before1577, { devkitPackages: undefined });
    expect(d.selection?.all).toBe(true);
    expect(stepLog(d)).toMatch(/^catalog: no linked set was read: everything$/m);
  });
});

describe('push', () => {
  it('sets parity and nothing else, and diffs nothing', () => {
    // `scratch` is no repository, so any git call would throw.
    const d = decide(scratch, { GITHUB_EVENT_NAME: 'push' }, deps({ readWorkspace: () => { throw new Error('read'); } }));
    expect(flags(d)).toEqual({ run: false, visual: false, parity: true });
    expect(d.files).toEqual([]);
  });
});

describe('the nightly', () => {
  const main = () => {
    const { repo } = mergeRepo({ write: { 'tools/create-gco-app/a.ts': 'a\n' } });
    return { repo, sha: sh(repo, ['rev-parse', 'HEAD']), tree: sh(repo, ['rev-parse', 'HEAD^{tree}']) };
  };
  /** An API holding one green-or-not run, `run`, behind the tree's full-run artifact. */
  const api = (tree: string, run: Record<string, unknown>) => (p: string): unknown =>
    p.includes('/artifacts?')
      ? { artifacts: [{ name: fullRunArtifactName(tree), expired: false, workflow_run: { id: 9 } }] }
      : { html_url: 'https://example.invalid/9', ...run };
  const env = (event: string) => ({ GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: 'o/r' });

  it.each([['schedule'], ['workflow_dispatch']])('skips on %s when a green nightly of the sha exists', (event) => {
    const { repo, sha, tree } = main();
    const ghApi = api(tree, { conclusion: 'success', path: NIGHTLY_WORKFLOW, head_sha: sha });
    const d = decide(repo, env(event), deps({ ghApi }));
    expect(flags(d)).toEqual({ run: false, visual: false, parity: false });
    expect(d.reason).toContain('run 9 already ran the suite green');
  });

  it('runs when main moved: the only green nightly of the tree tested another sha', () => {
    const { repo, tree } = main();
    const ghApi = api(tree, { conclusion: 'success', path: NIGHTLY_WORKFLOW, head_sha: '1'.repeat(40) });
    const d = decide(repo, env('schedule'), deps({ ghApi }));
    expect(flags(d)).toEqual({ run: true, visual: true, parity: false });
    expect({ hermes: d.hermes, selected: d.selected }).toEqual({ hermes: true, selected: suiteFiles() });
  });

  it("runs when the tree's green full run is a pull request's, not a nightly", () => {
    const { repo, sha, tree } = main();
    const ghApi = api(tree, { conclusion: 'success', path: '.github/workflows/devkit-ci.yml', head_sha: sha });
    expect(decide(repo, env('schedule'), deps({ ghApi })).run).toBe(true);
  });

  it('runs when the last nightly of the sha failed', () => {
    const { repo, sha, tree } = main();
    const ghApi = api(tree, { conclusion: 'failure', path: NIGHTLY_WORKFLOW, head_sha: sha });
    expect(decide(repo, env('schedule'), deps({ ghApi })).run).toBe(true);
  });

  it('fails on an API error instead of running or skipping', () => {
    const { repo } = main();
    const ghApi = (): unknown => {
      throw new Error('HTTP 401');
    };
    expect(() => decide(repo, env('schedule'), deps({ ghApi }))).toThrow('HTTP 401');
  });
});

describe("create-gco-app's release pull request", () => {
  const release = () => {
    const { repo, head } = mergeRepo({
      base: { 'tools/create-gco-app/package.json': '{"version":"1.0.0"}\n' },
      write: {
        'tools/create-gco-app/package.json': '{"version":"1.1.0"}\n',
        'tools/create-gco-app/CHANGELOG.md': '# 1.1.0\n',
        '.release-please-manifest.json': '{}\n',
      },
    });
    return { repo, head, tree: sh(repo, ['rev-parse', 'HEAD^1^{tree}']) };
  };

  it('skips the suite when a green full run tested the base tree', () => {
    const { repo, head, tree } = release();
    const calls: string[] = [];
    const ghApi = (p: string): unknown => {
      calls.push(p);
      if (p.includes('/artifacts?'))
        return { artifacts: [{ name: fullRunArtifactName(tree), expired: false, workflow_run: { id: 7 } }] };
      return { conclusion: 'success', html_url: 'https://example.invalid/7' };
    };
    const d = decide(repo, prEnv(head, { PR_HEAD_REF: CGA_RELEASE_BRANCH }), deps({ ghApi }));
    expect(flags(d)).toEqual({ run: false, visual: false, parity: true });
    expect({ hermes: d.hermes, selected: d.selected }).toEqual({ hermes: false, selected: [] });
    expect(calls[0]).toContain(encodeURIComponent(fullRunArtifactName(tree)));
    expect(summary(d)).toContain('run 7 already ran the suite green');
  });

  it('runs the suite when the only run for the tree failed or its artifact expired', () => {
    const { repo, head, tree } = release();
    const ghApi = (p: string): unknown =>
      p.includes('/artifacts?')
        ? {
            artifacts: [
              { name: fullRunArtifactName(tree), expired: true, workflow_run: { id: 1 } },
              { name: fullRunArtifactName(tree), expired: false, workflow_run: { id: 2 } },
            ],
          }
        : { conclusion: 'failure' };
    const d = decide(repo, prEnv(head, { PR_HEAD_REF: CGA_RELEASE_BRANCH }), deps({ ghApi }));
    expect(d.run).toBe(true);
    // Its changelog and package.json select everything; the manifest alone would select nothing.
    expect(d.selection?.all).toBe(true);
    expect(d.selected).toEqual(suiteFiles());
    expect({ visual: d.visual, hermes: d.hermes }).toEqual({ visual: true, hermes: true });
  });

  it('fails on an API error instead of reading it as no run', () => {
    const { repo, head } = release();
    const ghApi = (): unknown => {
      throw new Error('HTTP 502');
    };
    expect(() => decide(repo, prEnv(head, { PR_HEAD_REF: CGA_RELEASE_BRANCH }), deps({ ghApi }))).toThrow('HTTP 502');
  });

  const noLookup = () => deps({ ghApi: () => { throw new Error('no lookup'); } });

  it('runs the suite when the release branch also carries a hand edit to a template', () => {
    const { repo, head } = mergeRepo({
      base: { 'tools/create-gco-app/package.json': '{"version":"1.0.0"}\n' },
      write: {
        'tools/create-gco-app/package.json': '{"version":"1.1.0"}\n',
        'tools/create-gco-app/CHANGELOG.md': '# 1.1.0\n',
        '.release-please-manifest.json': '{}\n',
        'tools/create-gco-app/templates/base/README.md.eta': 'hand edit\n',
      },
    });
    const d = decide(repo, prEnv(head, { PR_HEAD_REF: CGA_RELEASE_BRANCH }), noLookup());
    expect(flags(d)).toEqual({ run: true, visual: true, parity: true });
    expect(d.reason).toContain('changes more than a release (tools/create-gco-app/templates/base/README.md.eta)');
  });

  it('runs the suite when its package.json changes more than the version', () => {
    const { repo, head } = mergeRepo({
      base: { 'tools/create-gco-app/package.json': '{"version":"1.0.0","dependencies":{"a":"1.0.0"}}\n' },
      write: {
        'tools/create-gco-app/package.json': '{"version":"1.1.0","dependencies":{"a":"2.0.0"}}\n',
        'tools/create-gco-app/CHANGELOG.md': '# 1.1.0\n',
      },
    });
    const d = decide(repo, prEnv(head, { PR_HEAD_REF: CGA_RELEASE_BRANCH }), noLookup());
    expect(d.run).toBe(true);
    expect(d.reason).toContain('changes more than a release (tools/create-gco-app/package.json)');
  });

  it('reads a version-only package.json change and the release files as a release', () => {
    const { repo } = release();
    expect(nonReleaseFiles(repo, ['tools/create-gco-app/package.json', ...RELEASE_FILES])).toEqual([]);
    expect(nonReleaseFiles(repo, ['README.md'])).toEqual(['README.md']);
  });

  it("follows the path rule for another component's release", () => {
    const { repo, head } = release();
    const d = decide(
      repo,
      prEnv(head, { PR_HEAD_REF: 'release-please--branches--main--components--i18n' }),
      deps({ ghApi: () => { throw new Error('no lookup'); } }),
    );
    expect(d.run).toBe(true);
  });
});

describe('the API call the release lookup makes', () => {
  // A stand-in API in its own process: the call is synchronous and would block a server in this one.
  const server = `
    const http = require('node:http');
    const s = http.createServer((req, res) => {
      if (req.headers.authorization !== 'Bearer good') { res.writeHead(401); res.end('{"message":"Bad credentials"}'); return; }
      if (req.url === '/repos/o/r/actions/runs/7') { res.writeHead(200); res.end('{"conclusion":"success"}'); return; }
      res.writeHead(502); res.end('bad gateway');
    });
    s.listen(0, '127.0.0.1', () => console.log(s.address().port));`;
  let child: ChildProcess;
  let base: string;
  beforeAll(async () => {
    child = spawn(process.execPath, ['-e', server], { stdio: ['ignore', 'pipe', 'inherit'] });
    const port = await new Promise<string>((resolve) => child.stdout!.once('data', (d: Buffer) => resolve(d.toString().trim())));
    base = `http://127.0.0.1:${port}`;
  });
  afterAll(() => child.kill());
  const env = (token?: string) => ({ PATH: process.env['PATH'], GITHUB_API_URL: base, GH_TOKEN: token });

  it('returns the parsed body of a 2xx response', () => {
    expect(githubApi('repos/o/r/actions/runs/7', env('good'))).toEqual({ conclusion: 'success' });
  });

  it('throws on a rejected token, never returning an empty listing', () => {
    expect(() => githubApi('repos/o/r/actions/runs/7', env('bad'))).toThrow(/HTTP 401/);
  });

  it('throws on a server error', () => {
    expect(() => githubApi('repos/o/r/actions/artifacts?name=x', env('good'))).toThrow(/HTTP 502/);
  });

  it('throws with no token, before any request', () => {
    expect(() => githubApi('repos/o/r/actions/runs/7', env())).toThrow(/GH_TOKEN is not set/);
  });

  it('throws when the API cannot be reached', () => {
    expect(() => githubApi('x', { PATH: process.env['PATH'], GITHUB_API_URL: 'http://127.0.0.1:1', GH_TOKEN: 'good' })).toThrow(/failed/);
  });
});

// ── The closure holds what the guard loads ───────────────────────────────────

const CGA = path.join(DEVKIT_ROOT, 'tools', 'create-gco-app');

/** Every file the parity guard loads: `acceptance/` and `scripts/`, non-test `src/`, and the root `*.config.*`. */
function guardLoadedFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string, keep: (f: string) => boolean): void => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.out') continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full, keep);
      else if (/\.(?:[cm]?[jt]s)$/.test(name) && !name.endsWith('.d.ts') && keep(full)) out.push(full);
    }
  };
  walk(path.join(CGA, 'acceptance'), () => true);
  walk(path.join(CGA, 'scripts'), () => true);
  walk(path.join(CGA, 'src'), (f) => !/\.test\.[jt]s$/.test(f));
  for (const name of readdirSync(CGA)) if (/\.config\.[cm]?[jt]s$/.test(name)) out.push(path.join(CGA, name));
  return out.sort();
}

/** Import and export declarations and `import()` with a literal, read with the TypeScript parser. */
function importSpecifiers(file: string, text = readFileSync(file, 'utf8')): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const specs: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specs.push(node.moduleSpecifier.text);
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specs;
}

/** Each relative import in `files` that leaves create-gco-app and lands in a workspace package outside the closure. */
function importsOutsideClosure(files: { file: string; text?: string }[]): string[] {
  const problems: string[] = [];
  for (const { file, text } of files) {
    for (const spec of importSpecifiers(file, text)) {
      if (!spec.startsWith('.')) continue;
      const target = path.relative(DEVKIT_ROOT, path.resolve(path.dirname(file), spec)).split(path.sep).join('/');
      if (target.startsWith('tools/create-gco-app/')) continue;
      const owner = workspace.packages
        .filter((d) => d !== '.' && target.startsWith(`${d}/`))
        .sort((a, b) => b.length - a.length)[0];
      if (owner !== undefined && !workspace.closure.includes(owner)) {
        problems.push(`${path.relative(DEVKIT_ROOT, file)} imports ${spec} (${owner}, outside the closure)`);
      }
    }
  }
  return problems;
}

describe('the closure holds what the guard loads', () => {
  it('finds every relative import leaving create-gco-app inside a closure package or no workspace package', () => {
    const files = guardLoadedFiles();
    // No-op guard: the scan really reads the harness and sees its one import into start-stack.
    expect(files).toContain(path.join(CGA, 'acceptance', 'harness', 'compose-build-env.ts'));
    expect(importSpecifiers(path.join(CGA, 'acceptance', 'harness', 'compose-build-env.ts'))).toContain(
      '../../../start-stack/src/compose-bake-workaround.js',
    );
    expect(importsOutsideClosure(files.map((file) => ({ file })))).toEqual([]);
  });

  it('flags a planted import into gco-doctor, and not one written inside a string or a vi.mock', () => {
    const file = path.join(CGA, 'acceptance', 'harness', 'planted.ts');
    const planted = "import { x } from '../../../gco-doctor/src/index.js';\nexport const y = x;\n";
    expect(importsOutsideClosure([{ file, text: planted }])).toEqual([
      "tools/create-gco-app/acceptance/harness/planted.ts imports ../../../gco-doctor/src/index.js (tools/gco-doctor, outside the closure)",
    ]);
    const inert = "const s = \"import '../../../gco-doctor/src/index.js'\";\nvi.mock('../../../gco-doctor/src/index.js');\n";
    expect(importsOutsideClosure([{ file, text: inert }])).toEqual([]);
  });
});
