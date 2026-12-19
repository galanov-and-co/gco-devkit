/**
 * The release gate: `release-gate.mjs decide`, and the two workflows that post its status.
 *
 * `decide` runs as CI runs it, `node release-gate.mjs decide`, with `gh` and `git` replaced on `PATH` by stubs that
 * log every call and serve a scenario: the open pull requests, and the files of `origin/main`, of the release PR's head
 * and of the tree merging the two would produce. One block runs it against real git, with only `gh` stubbed, to prove
 * that `git merge-tree` gives the reads the stubs assume. The CI job's `run` step runs under bash as Actions runs it,
 * with `curl` and `gh` stubbed the same way.
 */

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { DEVKIT_ROOT } from '../acceptance/harness/devkit-root.js';
import { REGISTRY_MARKER_VARIABLE } from '../acceptance/harness/cli-e2e-install-mode.js';
import {
  CANARY_JOB,
  CATALOG_PATH,
  CI_WORKFLOW_FILE,
  CLI_E2E_JOB,
  CONTEXT,
  DESCRIPTION_LIMIT,
  EVIDENCE_STEP,
  firstPartyCatalog,
  LINK_STEP,
  RELEASE_BRANCH,
  RELEASE_CONFIG_PATH,
  RELEASE_PREFIX,
  RUNS_PAGE,
  SCAFFOLDER_DIR,
} from './release-gate.mjs';

const SCRIPT = path.join(DEVKIT_ROOT, 'tools/create-gco-app/scripts/release-gate.mjs');
const WORKFLOWS = path.join(DEVKIT_ROOT, '.github/workflows');
const MAIN = 'refs/remotes/origin/main';
const HEAD_SHA = '1111111111111111111111111111111111111111';
const OTHER_SHA = '2222222222222222222222222222222222222222';
const LIBRARY_SHA = '3333333333333333333333333333333333333333';
const MERGED_TREE = '4444444444444444444444444444444444444444';
/** `origin/main`'s commit when the release PR's latest `CI` run started: the first parent of the merge it checked out. */
const RUN_BASE_SHA = '5555555555555555555555555555555555555555';
/** The merge commit that run checked out, as its checkout step's `HEAD is now at` line abbreviates it. */
const RUN_MERGE_SHORT = 'abcdef0';
const SCAFFOLDER_TREE = '6666666666666666666666666666666666666666';
const OTHER_TREE = '7777777777777777777777777777777777777777';
const RUN_ID = 77;
const REPOSITORY = 'galanov-and-co/gco-devkit';
const FORK = 'someone/gco-devkit';
const TOOLKIT = '@galanov-and-co/openapi-toolkit';
const I18N = '@galanov-and-co/i18n';

const scratch = mkdtempSync(path.join(tmpdir(), 'cga-release-gate-unit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A logging stub: every call appends `{cmd, args, stdin}` to `$FAKE_LOG`, then the body answers from `$FAKE_SCENARIO`. */
function stub(name: string, body: string, dir = 'bin'): void {
  const file = path.join(scratch, dir, name);
  writeFileSync(
    file,
    `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const stdin = args.includes('@-') ? readFileSync(0, 'utf8') : '';
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cmd: ${JSON.stringify(name)}, args, stdin }) + '\\n');
const sc = JSON.parse(readFileSync(process.env.FAKE_SCENARIO, 'utf8'));
// Written synchronously: process.exit right after an async write truncates output past the pipe's buffer.
const out = (text) => {
  let rest = Buffer.from(text);
  while (rest.length > 0) {
    try { rest = rest.subarray(require('node:fs').writeSync(1, rest)); } catch (e) { if (e.code !== 'EAGAIN') throw e; }
  }
  process.exit(0);
};
const die = (code, text) => { process.stderr.write(text + '\\n'); process.exit(code); };
${body}
die(1, 'unexpected ${name} call: ' + args.join(' '));
`,
  );
  chmodSync(file, 0o755);
}

mkdirSync(path.join(scratch, 'bin'));
mkdirSync(path.join(scratch, 'bin-gh'));
const GH = `if (args[0] === 'pr' && args[1] === 'list') {
  if (sc.listFails) die(1, 'HTTP 502');
  const at = args.indexOf('--limit');
  out(JSON.stringify(sc.open.slice(0, at === -1 ? 30 : Number(args[at + 1]))));
}
if (args[0] === 'api') {
  const url = args.find((a) => a.startsWith('repos/')) ?? '';
  if (url.includes('/statuses/')) { if (sc.postFails) die(1, 'HTTP 422'); out('{}'); }
  if (url.includes('/actions/workflows/')) {
    if (sc.runFails) die(1, 'HTTP 502: runs');
    // The runs API: the head_sha filter (unless the scenario's API ignores it), then one page of per_page unless gh
    // pages through all of them.
    const query = new URLSearchParams(url.split('?')[1] ?? '');
    const sha = query.get('head_sha');
    const listed = sha === null || sc.unfiltered ? sc.runs : sc.runs.filter((r) => r == null || r.head_sha === sha);
    const page = args.includes('--paginate') ? listed : listed.slice(0, Number(query.get('per_page') ?? 30));
    if (args.includes('--jq')) out(page.map((r) => JSON.stringify(r) + '\\n').join(''));
    out(JSON.stringify({ total_count: listed.length, workflow_runs: page }));
  }
  if (url.endsWith('/logs')) {
    if (sc.logFails) die(1, 'HTTP 410: logs');
    out(sc.log);
  }
  if (url.includes('/actions/runs/')) {
    if (sc.jobsFails) die(1, 'HTTP 502: jobs');
    out(sc.jobs.map((job) => JSON.stringify(job) + '\\n').join(''));
  }
  if (url.includes('/commits/')) {
    const parents = sc.parents?.[url.split('/commits/')[1]];
    if (parents === undefined) die(1, 'HTTP 422: No commit found');
    out(JSON.stringify({ parents: parents.map((sha) => ({ sha })) }));
  }
}`;
stub('gh', GH);
// The real-git block puts this directory before the system PATH, so gh alone is stubbed there.
stub('gh', GH, 'bin-gh');
stub(
  'git',
  `if (sc.gitFails === args[0]) die(128, 'fatal: unable to access the remote');
// The merge result is the scenario's \`merged\` files, or main's with the head's laid over them.
const merged = () => sc.merged ?? { ...sc.main, ...sc.head };
const tree = (ref) =>
  ref === ${JSON.stringify(MAIN)} ? sc.main : ref === sc.headSha ? sc.head : ref === ${JSON.stringify(MERGED_TREE)} ? merged() : undefined;
if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') out(sc.shallow ? 'true\\n' : 'false\\n');
if (args[0] === 'fetch') out('');
if (args[0] === 'rev-parse' && args[1].endsWith(':${SCAFFOLDER_DIR}')) {
  const tree = sc.trees?.[args[1].slice(0, args[1].indexOf(':'))];
  if (tree === undefined) die(128, 'fatal: invalid object name');
  out(tree + '\\n');
}
if (args[0] === 'merge-tree') {
  if (sc.conflict) { process.stdout.write(${JSON.stringify(MERGED_TREE)} + '\\n' + sc.conflict + '\\n'); process.exit(1); }
  out(${JSON.stringify(MERGED_TREE)} + '\\n');
}
if (args[0] === 'show') {
  const at = args[1].indexOf(':');
  const files = tree(args[1].slice(0, at));
  const file = files?.[args[1].slice(at + 1)];
  if (file === undefined) die(128, "fatal: path '" + args[1] + "' does not exist");
  out(file);
}
if (args[0] === 'ls-tree') {
  const files = tree(args[3]);
  if (files === undefined) die(128, 'fatal: not a tree object');
  const roots = args.slice(args.indexOf('--') + 1);
  out(Object.keys(files).filter((f) => roots.some((r) => f.startsWith(r + '/'))).join('\\n') + '\\n');
}`,
);
stub(
  'curl',
  `const url = args[args.length - 1];
if (url.includes('/pulls?')) { if (sc.pullsFails) die(22, 'curl: (22) The requested URL returned error: 502'); out(JSON.stringify(sc.pulls)); }
if (url.includes('/statuses/')) out('{}');`,
);

interface Call {
  readonly cmd: string;
  readonly args: string[];
  readonly stdin: string;
}
interface Scenario {
  open?: { number: number; headRefName: string; headRefOid: string; isCrossRepository?: boolean }[];
  listFails?: boolean;
  postFails?: boolean;
  gitFails?: string;
  shallow?: boolean;
  headSha?: string;
  main?: Record<string, string>;
  head?: Record<string, string>;
  /** The tree `git merge-tree` writes; by default main's files with the head's laid over them. */
  merged?: Record<string, string>;
  /** `git merge-tree` exits 1, printing these conflicted paths after the tree. */
  conflict?: string;
  pulls?: unknown;
  pullsFails?: boolean;
  /** The release branch's `CI` runs on `pull_request`, newest first, as the runs API lists them. */
  runs?: {
    id: number;
    head_sha: string;
    status: string;
    conclusion: string | null;
    repository?: { full_name: string };
    head_repository?: { full_name: string };
  }[];
  runFails?: boolean;
  /** The runs API ignores the head_sha filter and lists every run. */
  unfiltered?: boolean;
  /** The jobs of the newest run. */
  jobs?: RunJob[];
  jobsFails?: boolean;
  /** The log of the job whose checkout the gate reads. */
  log?: string;
  logFails?: boolean;
  /** Commit SHA (as the log abbreviates it) to its parents. */
  parents?: Record<string, string[]>;
  /** `<commit>:tools/create-gco-app` to the tree's id. */
  trees?: Record<string, string>;
}
interface RunJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  steps: { name: string; conclusion: string | null }[];
}

const pkg = (name: string, version: string): string => JSON.stringify({ name, version });
/** A catalog file: `lines` in the default block, `mobile` in the named `mobile` catalog. */
const catalogFile = (lines: string[], mobile: string[] = [`'${I18N}': 3.5.0`]): string =>
  [
    'catalog:',
    "  '@astrojs/check': ^0.9.9",
    ...lines.map((l) => `  ${l}`),
    '  zod: ^4.0.0',
    '',
    'catalogs:',
    '  expo:',
    "    react-native: '0.81.0'",
    '  mobile:',
    ...mobile.map((l) => `    ${l}`),
    '',
  ].join('\n');

/** The release PR's latest `CI` run, green: its canary graded the registry install and its cli.e2e took the registry path. */
function greenRun(): Required<Pick<Scenario, 'runs' | 'jobs' | 'log' | 'parents' | 'trees'>> {
  return {
    runs: [
      {
        id: RUN_ID,
        head_sha: HEAD_SHA,
        status: 'completed',
        conclusion: 'success',
        repository: { full_name: REPOSITORY },
        head_repository: { full_name: REPOSITORY },
      },
    ],
    jobs: [
      { id: 100, name: 'Build & Test', status: 'completed', conclusion: 'success', steps: [] },
      {
        id: 101,
        name: CLI_E2E_JOB,
        status: 'completed',
        conclusion: 'success',
        steps: [
          { name: 'Checkout', conclusion: 'success' },
          { name: 'Run tests (if test scripts exist)', conclusion: 'success' },
          { name: EVIDENCE_STEP, conclusion: 'success' },
        ],
      },
      {
        id: 102,
        name: CANARY_JOB,
        status: 'completed',
        conclusion: 'success',
        steps: [
          { name: 'Checkout', conclusion: 'success' },
          { name: 'Scaffold a mobile-only project', conclusion: 'success' },
          { name: LINK_STEP, conclusion: 'skipped' },
          { name: 'Run the expo-doctor semantics canary', conclusion: 'success' },
        ],
      },
    ],
    log: [
      '2026-11-26T21:27:44.9445000Z [command]/usr/bin/git log -1 --format=%H',
      `2026-11-26T21:27:44.9446020Z HEAD is now at ${RUN_MERGE_SHORT} Merge ${HEAD_SHA} into ${RUN_BASE_SHA}`,
      '',
    ].join('\n'),
    parents: { [RUN_MERGE_SHORT]: [RUN_BASE_SHA, HEAD_SHA] },
    trees: { [RUN_BASE_SHA]: SCAFFOLDER_TREE, [MAIN]: SCAFFOLDER_TREE },
  };
}

/** Every pin exact and equal to main, one library release PR open for a package the catalog does not name. */
function green(): Scenario &
  Required<Pick<Scenario, 'open' | 'headSha' | 'main' | 'head' | 'runs' | 'jobs' | 'log' | 'parents' | 'trees'>> {
  return {
    ...greenRun(),
    open: [
      { number: 5, headRefName: 'renovate/zod', headRefOid: OTHER_SHA, isCrossRepository: false },
      { number: 7, headRefName: RELEASE_BRANCH, headRefOid: HEAD_SHA, isCrossRepository: false },
      {
        number: 9,
        headRefName: `${RELEASE_PREFIX}vrt-runner`,
        headRefOid: LIBRARY_SHA,
        isCrossRepository: false,
      },
    ],
    headSha: HEAD_SHA,
    main: {
      'packages/openapi-toolkit/package.json': pkg(TOOLKIT, '3.0.0'),
      'packages/i18n/package.json': pkg(I18N, '3.5.0'),
      'packages/vrt-runner/package.json': pkg('@galanov-and-co/vrt-runner', '2.1.1'),
      'packages/unscoped/package.json': pkg('unscoped', '1.0.0'),
      'tools/create-gco-app/package.json': pkg('@galanov-and-co/create-gco-app', '9.0.0'),
      'tools/create-gco-app/templates/package.json': pkg(
        '@galanov-and-co/not-a-workspace-package',
        '1.0.0',
      ),
      [RELEASE_CONFIG_PATH]: JSON.stringify({
        'separate-pull-requests': true,
        packages: {
          'packages/openapi-toolkit': { component: 'openapi-toolkit' },
          'packages/i18n': { component: 'i18n' },
          'packages/vrt-runner': { component: 'vrt-runner' },
          'tools/create-gco-app': { component: 'create-gco-app' },
        },
      }),
    },
    head: { [CATALOG_PATH]: catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 3.0.0`]) },
  };
}

let runs = 0;
function decide(
  scenario: Scenario,
  flags: string[] = [],
  env: Record<string, string> = { GH_TOKEN: 'token' },
): { code: number | null; out: string; calls: Call[] } {
  const dir = path.join(scratch, `run-${String(++runs)}`);
  mkdirSync(dir);
  const log = path.join(dir, 'calls.jsonl');
  writeFileSync(log, '');
  writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify(scenario));
  const result = spawnSync(process.execPath, [SCRIPT, 'decide', ...flags], {
    encoding: 'utf8',
    env: {
      PATH: `${path.join(scratch, 'bin')}:${process.env['PATH'] ?? ''}`,
      FAKE_LOG: log,
      FAKE_SCENARIO: path.join(dir, 'scenario.json'),
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_RUN_ID: '42',
      ...env,
    },
  });
  const calls = readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Call);
  return { code: result.status, out: `${result.stdout}${result.stderr}`, calls };
}

const ghCalls = (calls: Call[]): Call[] => calls.filter((c) => c.cmd === 'gh');
interface Posted {
  sha: string;
  state?: string;
  context?: string;
  description?: string;
  target_url?: string;
}
/** The statuses posted, one per `gh api` call to the statuses API. */
function posts(calls: Call[]): Posted[] {
  return ghCalls(calls)
    .filter((c) => c.args[0] === 'api' && c.args.some((a) => a.includes('/statuses/')))
    .map((c) => {
      const fields: Posted & Record<string, string | undefined> = {
        sha: c.args.find((a) => a.includes('/statuses/'))?.split('/statuses/')[1] ?? '',
      };
      c.args.forEach((arg, i) => {
        if (c.args[i - 1] === '-f')
          fields[arg.slice(0, arg.indexOf('='))] = arg.slice(arg.indexOf('=') + 1);
      });
      return fields;
    });
}

describe('release-gate.mjs decide', () => {
  it('posts success on the release head when every pin equals main and no named library is pending', () => {
    const { code, calls } = decide(green());
    expect(code).toBe(0);
    expect(posts(calls)).toEqual([
      {
        sha: HEAD_SHA,
        state: 'success',
        context: CONTEXT,
        description:
          "every first-party pin equals main's version, no library release is pending, and the latest CI run installed them",
        target_url: 'https://github.com/galanov-and-co/gco-devkit/actions/runs/42',
      },
    ]);
  });

  it('makes six gh calls at most: the list, the four run reads and the post; lists every open PR live with no --label, and never watches a run', () => {
    for (const flags of [[], ['--before-merge']]) {
      expect(ghCalls(decide(green(), flags).calls), flags.join(' ')).toHaveLength(6);
    }
    const { calls } = decide(green());
    const gh = ghCalls(calls);
    expect(gh[0]?.args.slice(0, 2)).toEqual(['pr', 'list']);
    expect(gh[0]?.args).not.toContain('--label');
    expect(gh[0]?.args).not.toContain('--search');
    expect(gh.some((c) => c.args.includes('watch'))).toBe(false);
  });

  it('reads the catalog in the tree merging the head into origin/main, the workspace at origin/main, and posts on the head', () => {
    const { calls } = decide(green());
    const git = calls.filter((c) => c.cmd === 'git');
    expect(git.filter((c) => c.args[0] === 'merge-tree').map((c) => c.args)).toEqual([
      ['merge-tree', '--write-tree', '--name-only', '--no-messages', MAIN, HEAD_SHA],
    ]);
    const shows = git.filter((c) => c.args[0] === 'show').map((c) => c.args[1] ?? '');
    expect(shows.filter((s) => !s.startsWith(`${MAIN}:`))).toEqual([
      `${MERGED_TREE}:${CATALOG_PATH}`,
    ]);
    expect(posts(calls).map((p) => p.sha)).toEqual([HEAD_SHA]);
  });

  it('fetches main and the head in one call, with full history in a shallow checkout, since a merge needs the base', () => {
    const fetches = (scenario: Scenario): string[][] =>
      decide(scenario)
        .calls.filter((c) => c.cmd === 'git' && c.args[0] === 'fetch')
        .map((c) => c.args);
    const refs = ['origin', `+refs/heads/main:${MAIN}`, HEAD_SHA];
    expect(fetches({ ...green(), shallow: true })).toEqual([
      ['fetch', '--no-tags', '--unshallow', ...refs],
    ]);
    expect(fetches(green())).toEqual([['fetch', '--no-tags', ...refs]]);
  });

  it("posts success on a stale head whose merge result carries main's pins", () => {
    const s = green();
    // main moved the toolkit to 3.0.0 after the head was cut; the head never touched the catalog.
    s.head[CATALOG_PATH] = catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 2.2.0`]);
    s.merged = {
      ...s.main,
      [CATALOG_PATH]: catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 3.0.0`]),
    };
    const { code, calls } = decide(s);
    expect(code).toBe(0);
    expect(posts(calls).map((p) => [p.sha, p.state])).toEqual([[HEAD_SHA, 'success']]);
  });

  it('fails a pin that differs in the merge result', () => {
    const s = green();
    s.merged = {
      ...s.main,
      [CATALOG_PATH]: catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 2.2.0`]),
    };
    expect(failure(s).description).toBe(`${TOOLKIT} is pinned at 2.2.0; main has 3.0.0`);
  });

  it('posts error naming the paths when the head does not merge cleanly into origin/main', () => {
    const { code, calls, out } = decide({ ...green(), conflict: CATALOG_PATH });
    expect(code).toBe(1);
    const posted = posts(calls);
    expect(posted.map((p) => [p.sha, p.state])).toEqual([[HEAD_SHA, 'error']]);
    expect(posted[0]?.description).toContain(`conflicts with origin/main in ${CATALOG_PATH}`);
    expect(out).toContain(`conflicts with origin/main in ${CATALOG_PATH}`);
    expect(
      calls.some(
        (c) => c.cmd === 'git' && c.args[0] === 'show' && c.args[1]?.startsWith(MERGED_TREE),
      ),
    ).toBe(false);
  });

  const failure = (
    scenario: Scenario,
  ): { description: string; out: string; code: number | null } => {
    const { code, out, calls } = decide(scenario);
    const posted = posts(calls);
    expect(posted.map((p) => [p.sha, p.state])).toEqual([[HEAD_SHA, 'failure']]);
    return { description: posted[0]?.description ?? '', out, code };
  };

  it('fails a caret pin: a range never equals a version', () => {
    const s = green();
    s.head[CATALOG_PATH] = catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': ^3.0.0`]);
    const { description, code } = failure(s);
    expect(code).toBe(0);
    expect(description).toBe(`${TOOLKIT} is pinned at ^3.0.0; main has 3.0.0`);
  });

  it('compares a quoted pin of any shape, a union included, rather than skipping it', () => {
    const s = green();
    s.head[CATALOG_PATH] = catalogFile([
      `'${I18N}': 3.5.0`,
      `'${TOOLKIT}': '^3.0.0 || ^4.0.0' # moving`,
    ]);
    expect(failure(s).description).toBe(`${TOOLKIT} is pinned at ^3.0.0 || ^4.0.0; main has 3.0.0`);
  });

  it('reads the default block under a header with a comment or an anchor', () => {
    for (const header of ['catalog: # pins', 'catalog: &base', "'catalog':"]) {
      const s = green();
      s.head[CATALOG_PATH] = catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 2.2.0`]).replace(
        /^catalog:$/m,
        header,
      );
      expect(failure(s).description).toBe(`${TOOLKIT} is pinned at 2.2.0; main has 3.0.0`);
    }
  });

  it('posts error on a catalog it cannot read: a flow-mapped block, or a first-party name outside an entry', () => {
    for (const text of [
      `catalog: { '${TOOLKIT}': 3.0.0 }\n`,
      catalogFile([`'${I18N}': 3.5.0`], [`m: { '${TOOLKIT}': 3.0.0 }`]),
    ]) {
      const s = green();
      s.head[CATALOG_PATH] = text;
      const { code, calls } = decide(s);
      expect(code).toBe(1);
      expect(posts(calls).map((p) => p.state)).toEqual(['error']);
    }
  });

  it('reads a third-party entry whose comment names a first-party package', () => {
    const s = green();
    s.head[CATALOG_PATH] = catalogFile([
      `'${I18N}': 3.5.0`,
      `'${TOOLKIT}': 3.0.0`,
      `typescript: 6.0.3 # held at 6: 7 waits for ${TOOLKIT}'s peer`,
    ]);
    const { code, calls } = decide(s);
    expect(code).toBe(0);
    expect(posts(calls).map((p) => p.state)).toEqual(['success']);
  });

  it('reads a catalog checked out with CRLF line endings', () => {
    const s = green();
    s.head[CATALOG_PATH] = catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 2.2.0`]).replace(
      /\n/g,
      '\r\n',
    );
    expect(failure(s).description).toBe(`${TOOLKIT} is pinned at 2.2.0; main has 3.0.0`);
  });

  it('reads no top-level block after the catalogs', () => {
    const s = green();
    s.head[CATALOG_PATH] =
      `${catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 3.0.0`])}overrides:\n  '${TOOLKIT}': 1.0.0\n`;
    const { code, calls } = decide(s);
    expect(code).toBe(0);
    expect(posts(calls).map((p) => p.state)).toEqual(['success']);
  });

  it('reads a first-party pin in a named catalog, so it is never passed unread', () => {
    const s = green();
    s.head[CATALOG_PATH] = catalogFile(
      [`'${I18N}': 3.5.0`, `'${TOOLKIT}': 3.0.0`],
      [`'${I18N}': ^3.4.1`],
    );
    expect(failure(s).description).toBe(`${I18N} is pinned at ^3.4.1; main has 3.5.0`);
  });

  it("fails a pin that differs from main's version", () => {
    const s = green();
    s.head[CATALOG_PATH] = catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 2.2.0`]);
    expect(failure(s).description).toBe(`${TOOLKIT} is pinned at 2.2.0; main has 3.0.0`);
  });

  it('fails a first-party entry with no workspace package', () => {
    const s = green();
    s.head[CATALOG_PATH] = catalogFile([
      `'${I18N}': 3.5.0`,
      `'${TOOLKIT}': 3.0.0`,
      "'@galanov-and-co/gone': 1.0.0",
    ]);
    expect(failure(s).description).toBe(
      '@galanov-and-co/gone is in the catalog but is no workspace package',
    );
  });

  it('fails a catalog read that finds no first-party entry', () => {
    const s = green();
    s.head[CATALOG_PATH] = catalogFile([], []);
    expect(failure(s).description).toBe('the catalog read has no first-party entry');
  });

  it('fails a workspace read that finds no package', () => {
    const s = green();
    s.main = { [RELEASE_CONFIG_PATH]: s.main[RELEASE_CONFIG_PATH] ?? '' };
    expect(failure(s).description).toBe('the read of origin/main found no workspace package');
  });

  it('fails an open library release PR for a component the catalog names', () => {
    const s = green();
    s.open.push({
      number: 11,
      headRefName: `${RELEASE_PREFIX}openapi-toolkit`,
      headRefOid: LIBRARY_SHA,
    });
    expect(failure(s).description).toBe(
      `${TOOLKIT} has a release pull request open (${RELEASE_PREFIX}openapi-toolkit)`,
    );
  });

  it("reads past gh's default 30 pull requests to a library release PR listed last", () => {
    const s = green();
    for (let n = 100; s.open.length < 31; n++) {
      s.open.unshift({
        number: n,
        headRefName: `renovate/dep-${String(n)}`,
        headRefOid: OTHER_SHA,
      });
    }
    s.open.push({
      number: 11,
      headRefName: `${RELEASE_PREFIX}openapi-toolkit`,
      headRefOid: LIBRARY_SHA,
    });
    expect(s.open).toHaveLength(32);
    expect(failure(s).description).toBe(
      `${TOOLKIT} has a release pull request open (${RELEASE_PREFIX}openapi-toolkit)`,
    );
  });

  it('fails a first-party catalog package with no component in release-please-config.json', () => {
    const s = green();
    const config = JSON.parse(s.main[RELEASE_CONFIG_PATH] ?? '') as {
      packages: Record<string, unknown>;
    };
    delete config.packages['packages/i18n'];
    s.main[RELEASE_CONFIG_PATH] = JSON.stringify(config);
    expect(failure(s).description).toBe(
      `${I18N} (packages/i18n) has no component in ${RELEASE_CONFIG_PATH}`,
    );
  });

  it('reports both conditions when two hold, the first as the description', () => {
    const s = green();
    s.head[CATALOG_PATH] = catalogFile([`'${I18N}': ^3.5.0`, `'${TOOLKIT}': 3.0.0`]);
    s.open.push({
      number: 11,
      headRefName: `${RELEASE_PREFIX}openapi-toolkit`,
      headRefOid: LIBRARY_SHA,
    });
    const { description, out } = failure(s);
    expect(description).toBe(`${I18N} is pinned at ^3.5.0; main has 3.5.0`);
    expect(out).toContain(`${I18N} is pinned at ^3.5.0; main has 3.5.0`);
    expect(out).toContain(
      `${TOOLKIT} has a release pull request open (${RELEASE_PREFIX}openapi-toolkit)`,
    );
  });

  it('cuts a description longer than 140 characters to 140', () => {
    const s = green();
    const long = `@galanov-and-co/${'x'.repeat(150)}`;
    s.head[CATALOG_PATH] = catalogFile([
      `'${I18N}': 3.5.0`,
      `'${TOOLKIT}': 3.0.0`,
      `'${long}': 1.0.0`,
    ]);
    const { description, out } = failure(s);
    expect(description).toHaveLength(DESCRIPTION_LIMIT);
    expect(description.endsWith('…')).toBe(true);
    expect(out).toContain(`${long} is in the catalog but is no workspace package`);
  });

  it('posts nothing and fails on an empty token, calling no gh', () => {
    const { code, calls } = decide(green(), [], { GH_TOKEN: '', GITHUB_TOKEN: '' });
    expect(code).toBe(1);
    expect(ghCalls(calls)).toEqual([]);
  });

  it('posts nothing and fails when the list fails, reading no run', () => {
    const { code, calls } = decide({ ...green(), listFails: true });
    expect(code).toBe(1);
    expect(ghCalls(calls)).toHaveLength(1);
    expect(posts(calls)).toEqual([]);
  });

  it('posts error on the head and fails when git exits non-zero after the head SHA', () => {
    for (const command of ['fetch', 'merge-tree', 'show', 'ls-tree']) {
      const { code, calls } = decide({ ...green(), gitFails: command });
      expect(code, command).toBe(1);
      const posted = posts(calls);
      expect(
        posted.map((p) => [p.sha, p.state]),
        command,
      ).toEqual([[HEAD_SHA, 'error']]);
      expect(posted[0]?.description, command).toContain('fatal: unable to access the remote');
    }
  });

  it('exits 0 with a notice and posts nothing when no release PR is open', () => {
    const s = green();
    s.open = s.open.filter((pr) => pr.headRefName !== RELEASE_BRANCH);
    const { code, out, calls } = decide(s);
    expect(code).toBe(0);
    expect(out).toContain('::notice');
    expect(posts(calls)).toEqual([]);
  });

  it('fails when the post itself fails', () => {
    expect(decide({ ...green(), postFails: true }).code).toBe(1);
  });

  it("drops a fork's pull requests: one named like the release branch is not the release, one named like a library release is not pending", () => {
    const s = green();
    s.open.unshift(
      { number: 20, headRefName: RELEASE_BRANCH, headRefOid: OTHER_SHA, isCrossRepository: true },
      {
        number: 21,
        headRefName: `${RELEASE_PREFIX}openapi-toolkit`,
        headRefOid: LIBRARY_SHA,
        isCrossRepository: true,
      },
    );
    const { code, calls } = decide(s);
    expect(code).toBe(0);
    expect(posts(calls).map((p) => [p.sha, p.state])).toEqual([[HEAD_SHA, 'success']]);
    expect(ghCalls(calls)[0]?.args).toContain('number,headRefName,headRefOid,isCrossRepository');

    const forkOnly = green();
    forkOnly.open = forkOnly.open.map((pr) =>
      pr.headRefName === RELEASE_BRANCH ? { ...pr, isCrossRepository: true } : pr,
    );
    const none = decide(forkOnly);
    expect(none.code).toBe(0);
    expect(none.out).toContain('no create-gco-app release pull request is open');
    expect(posts(none.calls)).toEqual([]);
  });

  describe('--before-merge', () => {
    it('exits 0 on success', () => {
      const { code, calls } = decide(green(), ['--before-merge']);
      expect(code).toBe(0);
      expect(posts(calls).map((p) => p.state)).toEqual(['success']);
    });

    it('exits 1 on failure, posting it', () => {
      const s = green();
      s.head[CATALOG_PATH] = catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': ^3.0.0`]);
      const { code, calls } = decide(s, ['--before-merge']);
      expect(code).toBe(1);
      expect(posts(calls).map((p) => p.state)).toEqual(['failure']);
    });

    it('exits 1 on error', () => {
      expect(decide({ ...green(), gitFails: 'fetch' }, ['--before-merge']).code).toBe(1);
    });

    it("exits 0 on a stale head whose merge result carries main's pins", () => {
      const s = green();
      s.head[CATALOG_PATH] = catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 2.2.0`]);
      s.merged = {
        ...s.main,
        [CATALOG_PATH]: catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 3.0.0`]),
      };
      const { code, calls } = decide(s, ['--before-merge']);
      expect(code).toBe(0);
      expect(posts(calls).map((p) => p.state)).toEqual(['success']);
    });

    it('exits 1 on a merge conflict, posting error', () => {
      const { code, calls } = decide({ ...green(), conflict: CATALOG_PATH }, ['--before-merge']);
      expect(code).toBe(1);
      expect(posts(calls).map((p) => p.state)).toEqual(['error']);
    });

    it('exits 1 on a failure before the head SHA', () => {
      expect(decide({ ...green(), listFails: true }, ['--before-merge']).code).toBe(1);
    });

    it('exits 1 when no release PR is open', () => {
      const s = green();
      s.open = [];
      expect(decide(s, ['--before-merge']).code).toBe(1);
    });
  });
});

describe("release-gate.mjs decide: the release PR's latest CI run, whose cli.e2e installs from the registry", () => {
  /** Decides `scenario`, plain or with `--before-merge`, and returns the one status posted with the log. */
  const verdict = (
    scenario: Scenario,
    flags: string[] = [],
  ): { state: string; description: string; out: string; code: number | null; calls: Call[] } => {
    const { code, out, calls } = decide(scenario, flags);
    const posted = posts(calls);
    expect(posted.map((p) => p.sha)).toEqual([HEAD_SHA]);
    return {
      state: posted[0]?.state ?? '',
      description: posted[0]?.description ?? '',
      out,
      code,
      calls,
    };
  };
  const STALE = 'close and reopen the release PR';
  const RED = 'fix it in a PR to main, then close and reopen the release PR';
  const WAIT = 'wait';
  const job = (s: ReturnType<typeof green>, name: string): RunJob => {
    const found = s.jobs.find((j) => j.name === name);
    if (found === undefined) throw new Error(`no job ${name}`);
    return found;
  };
  const step = (s: ReturnType<typeof green>, jobName: string, name: string): { conclusion: string | null } => {
    const found = job(s, jobName).steps.find((st) => st.name === name);
    if (found === undefined) throw new Error(`no step ${name}`);
    return found;
  };

  it("reads the release head's newest CI run on pull_request through every page, its jobs, the canary's log and the merge commit it checked out", () => {
    const { calls } = decide(green());
    const api = ghCalls(calls)
      .filter((c) => c.args[0] === 'api')
      .map((c) => c.args.find((a) => a.startsWith('repos/')));
    expect(api).toEqual([
      `repos/{owner}/{repo}/actions/workflows/${CI_WORKFLOW_FILE}/runs?branch=${RELEASE_BRANCH}&event=pull_request&head_sha=${HEAD_SHA}&per_page=${String(RUNS_PAGE)}`,
      `repos/{owner}/{repo}/actions/runs/${String(RUN_ID)}/jobs?per_page=100`,
      'repos/{owner}/{repo}/actions/jobs/102/logs',
      `repos/{owner}/{repo}/commits/${RUN_MERGE_SHORT}`,
      `repos/{owner}/{repo}/statuses/${HEAD_SHA}`,
    ]);
    const runsRead = ghCalls(calls).find((c) => c.args.some((a) => a.includes('/runs?')));
    expect(runsRead?.args).toContain('--paginate');
    const git = calls.filter((c) => c.cmd === 'git' && c.args[0] === 'rev-parse').map((c) => c.args[1]);
    expect(git).toContain(`${RUN_BASE_SHA}:${SCAFFOLDER_DIR}`);
    expect(git).toContain(`${MAIN}:${SCAFFOLDER_DIR}`);
  });

  it('passes a fresh green run, plain and with --before-merge', () => {
    for (const flags of [[], ['--before-merge']]) {
      const { state, code } = verdict(green(), flags);
      expect([state, code], flags.join(' ')).toEqual(['success', 0]);
    }
  });

  it("refuses a stale run: its merge's first parent has another tools/create-gco-app/ than origin/main, on plain decide", () => {
    const s = green();
    s.trees[RUN_BASE_SHA] = OTHER_TREE;
    const { state, description, code } = verdict(s);
    expect([state, code]).toEqual(['failure', 0]);
    expect(description).toContain(`CI run ${String(RUN_ID)} is stale`);
    expect(description).toContain(STALE);
    expect(verdict(s, ['--before-merge']).code).toBe(1);
  });

  it('refuses a run whose merge commit cannot be read: no checkout line, no commit, no tree', () => {
    const noLine = green();
    noLine.log = 'no checkout here\n';
    const noCommit = green();
    noCommit.parents = {};
    const noTree = green();
    delete noTree.trees[RUN_BASE_SHA];
    const noLog = { ...green(), logFails: true };
    for (const [label, s] of Object.entries({ noLine, noCommit, noTree, noLog })) {
      const { state, out } = verdict(s);
      expect(state, label).toBe('failure');
      expect(out, label).toContain('cannot be read');
      expect(out, label).toContain(STALE);
    }
  });

  it("refuses a red canary, a cancelled one, a missing one, and one whose link step ran or is not found", () => {
    const red = green();
    job(red, CANARY_JOB).conclusion = 'failure';
    // Cancelled before its link step: that step is skipped, the passing value, so only the job's conclusion refuses it.
    const cancelled = green();
    job(cancelled, CANARY_JOB).conclusion = 'cancelled';
    step(cancelled, CANARY_JOB, 'Run the expo-doctor semantics canary').conclusion = 'cancelled';
    const missing = green();
    missing.jobs = missing.jobs.filter((j) => j.name !== CANARY_JOB);
    const linked = green();
    step(linked, CANARY_JOB, LINK_STEP).conclusion = 'success';
    const renamed = green();
    job(renamed, CANARY_JOB).steps = job(renamed, CANARY_JOB).steps.filter((st) => st.name !== LINK_STEP);
    for (const [label, s, text] of [
      ['red', red, 'is failure'],
      ['cancelled', cancelled, `${CANARY_JOB} is cancelled`],
      ['missing', missing, `has no job "${CANARY_JOB}"`],
      ['linked', linked, `ran its step "${LINK_STEP}"`],
      ['renamed', renamed, `has no step "${LINK_STEP}"`],
    ] as const) {
      const { state, out } = verdict(s);
      expect(state, label).toBe('failure');
      expect(out, label).toContain(text);
      expect(out, label).toContain(RED);
    }
  });

  it("refuses a cli.e2e shard that is red or missing, or shows no evidence of the registry path", () => {
    const red = green();
    job(red, CLI_E2E_JOB).conclusion = 'failure';
    const missing = green();
    missing.jobs = missing.jobs.filter((j) => j.name !== CLI_E2E_JOB);
    // The linked path: the step's release-ref condition was false, or the step ran and found no marker.
    const linked = green();
    step(linked, CLI_E2E_JOB, EVIDENCE_STEP).conclusion = 'skipped';
    const noMarker = green();
    step(noMarker, CLI_E2E_JOB, EVIDENCE_STEP).conclusion = 'failure';
    const renamed = green();
    job(renamed, CLI_E2E_JOB).steps = job(renamed, CLI_E2E_JOB).steps.filter((st) => st.name !== EVIDENCE_STEP);
    for (const [label, s, text] of [
      ['red', red, 'is failure'],
      ['missing', missing, `has no job "${CLI_E2E_JOB}"`],
      ['linked', linked, `"${EVIDENCE_STEP}" is skipped`],
      ['noMarker', noMarker, `"${EVIDENCE_STEP}" is failure`],
      ['renamed', renamed, `has no step "${EVIDENCE_STEP}"`],
    ] as const) {
      const { state, out } = verdict(s);
      expect(state, label).toBe('failure');
      expect(out, label).toContain(text);
      expect(out, label).toContain(RED);
    }
  });

  it("refuses a run that cannot be read, posting the catalog pin reasons with it", () => {
    for (const fault of [{ runFails: true }, { jobsFails: true }]) {
      const s = { ...green(), ...fault };
      s.head[CATALOG_PATH] = catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 2.2.0`]);
      const { state, description, out } = verdict(s);
      expect(state).toBe('failure');
      expect(description).toBe(`${TOOLKIT} is pinned at 2.2.0; main has 3.0.0`);
      expect(out).toContain("the release PR's latest CI run cannot be read");
      expect(out).toContain(STALE);
    }
  });

  it('refuses a release PR with no CI run, or a null first run in the list', () => {
    for (const runs of [[], [null as unknown as NonNullable<Scenario['runs']>[number]]]) {
      const { state, out } = verdict({ ...green(), runs });
      expect(state).toBe('failure');
      expect(out).toContain('has no CI run');
      expect(out).toContain(STALE);
    }
  });

  it("skips a fork's CI run on a branch named like the release branch, reading the newest run from this repository", () => {
    const s = green();
    const own = s.runs[0]!;
    s.runs = [
      { ...own, id: 90, head_sha: OTHER_SHA, head_repository: { full_name: FORK } },
      { ...own, id: 91, head_sha: OTHER_SHA, head_repository: undefined },
      own,
    ];
    expect(verdict(s).state).toBe('success');

    for (const runs of [[s.runs[0]!, s.runs[1]!], [{ ...own, repository: undefined, head_repository: undefined }]]) {
      const { state, out } = verdict({ ...green(), runs });
      expect(state).toBe('failure');
      expect(out).toContain('has no CI run');
    }
  });

  it('finds the release head\'s run under a flood of fork runs, on other heads or on the head SHA itself', () => {
    const s = green();
    const own = s.runs[0]!;
    const flood = (sha: string): NonNullable<Scenario['runs']> =>
      Array.from({ length: 3 * RUNS_PAGE }, (_, i) => ({
        ...own,
        id: 1000 + i,
        head_sha: sha,
        status: 'completed',
        conclusion: 'action_required',
        head_repository: { full_name: FORK },
      }));
    // Newer than the release's run, so a branch-only first page would hold forks alone.
    const floods: [string, NonNullable<Scenario['runs']>][] = [
      ['other heads', [...flood(OTHER_SHA), own]],
      ['the head SHA', [...flood(HEAD_SHA), own]],
    ];
    for (const [label, runs] of floods) {
      const { state, out } = verdict({ ...s, runs });
      expect(state, `${label}: ${out}`).toBe('success');
    }
  });

  it('refuses a release head with no run yet, naming wait: a listed run on another head is skipped', () => {
    const s = green();
    s.runs = [{ ...s.runs[0]!, head_sha: OTHER_SHA }];
    for (const scenario of [s, { ...s, unfiltered: true }]) {
      const { state, description } = verdict(scenario);
      expect(state).toBe('failure');
      expect(description).toContain(`has no CI run on its head ${HEAD_SHA.slice(0, 7)}`);
      expect(description).toContain(WAIT);
      expect(description).toContain(STALE);
    }
  });

  it('refuses a run in progress, naming wait, and reads none of its jobs', () => {
    const s = green();
    s.runs = [{ ...s.runs[0]!, status: 'in_progress', conclusion: null }];
    const { state, description, calls } = verdict(s);
    expect(state).toBe('failure');
    expect(description).toContain('is in_progress');
    expect(description).toContain(WAIT);
    expect(ghCalls(calls).some((c) => c.args.some((a) => a.includes('/jobs')))).toBe(false);
  });

  it('keeps every reason\'s remedy inside the 140-character description, at an 11-digit run id and 40-character SHAs', () => {
    // GitHub's run ids reached 11 digits in 2026; each scenario's first reason is the one the description carries.
    const wide = (): ReturnType<typeof green> => {
      const s = green();
      s.runs = [{ ...s.runs[0]!, id: 45964992766 }];
      return s;
    };
    const WAIT_HEAD = 'wait for one';
    const WAIT_END = 'wait for it to end';
    const LONGEST = 'action_required';
    const scenarios: [string, Scenario, string][] = [];
    const add = (label: string, edit: (s: ReturnType<typeof green>) => Scenario | void, remedy: string): void => {
      const s = wide();
      scenarios.push([label, edit(s) ?? s, remedy]);
    };
    add('run unread', (s) => ({ ...s, runFails: true }), STALE);
    add('jobs unread', (s) => ({ ...s, jobsFails: true }), STALE);
    add('no run', (s) => ({ ...s, runs: [] }), STALE);
    add('no run on the head', (s) => void (s.runs = [{ ...s.runs[0]!, head_sha: OTHER_SHA }]), WAIT_HEAD);
    add('in progress', (s) => void (s.runs = [{ ...s.runs[0]!, status: 'in_progress', conclusion: null }]), WAIT_END);
    for (const name of [CANARY_JOB, CLI_E2E_JOB]) {
      add(`${name} ${LONGEST}`, (s) => void (job(s, name).conclusion = LONGEST), RED);
      add(`${name} missing`, (s) => void (s.jobs = s.jobs.filter((j) => j.name !== name)), RED);
    }
    add('link step missing', (s) => void (job(s, CANARY_JOB).steps = job(s, CANARY_JOB).steps.filter((st) => st.name !== LINK_STEP)), RED);
    add('link step ran', (s) => void (step(s, CANARY_JOB, LINK_STEP).conclusion = LONGEST), RED);
    add('evidence step missing', (s) => void (job(s, CLI_E2E_JOB).steps = job(s, CLI_E2E_JOB).steps.filter((st) => st.name !== EVIDENCE_STEP)), RED);
    add('evidence step not success', (s) => void (step(s, CLI_E2E_JOB, EVIDENCE_STEP).conclusion = LONGEST), RED);
    add('stale', (s) => void (s.trees[RUN_BASE_SHA] = OTHER_TREE), STALE);
    add('merge unread', (s) => ({ ...s, logFails: true }), STALE);
    for (const [label, s, remedy] of scenarios) {
      const { state, description } = verdict(s);
      expect(state, label).toBe('failure');
      expect(description.length, label).toBeLessThanOrEqual(140);
      expect(description, label).toContain(remedy);
    }
  });

  it('reads no run with no release PR open, or when the tree read fails', () => {
    const none = green();
    none.open = none.open.filter((pr) => pr.headRefName !== RELEASE_BRANCH);
    const unread = { ...green(), gitFails: 'fetch' };
    for (const s of [none, unread]) {
      const runReads = ghCalls(decide(s).calls).filter((c) =>
        c.args.some((a) => /^repos\/.*\/(actions|commits)\//.test(a)),
      );
      expect(runReads).toEqual([]);
    }
  });
});

describe('release-gate.mjs decide against real git', () => {
  // `maintenance.auto` off: from git 2.54 a commit or fetch, the gate's own included, starts a detached
  // `git maintenance run --auto` whose repack writes into `.git/objects` after the command has returned, racing the
  // deletion of the scratch directory.
  const quiet = {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'maintenance.auto',
    GIT_CONFIG_VALUE_0: 'false',
  };
  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync(
      'git',
      [
        '-c',
        'user.name=gate',
        '-c',
        'user.email=gate@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', ...quiet } },
    );
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (root: string, files: Record<string, string>): void => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  };
  const commit = (root: string, files: Record<string, string>, message: string): void => {
    write(root, files);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', message);
  };

  /**
   * An origin whose release branch was cut from `base` and bumped create-gco-app, while main moved on with `mainFiles`;
   * `releaseFiles` lands on the release branch too. The checkout is a depth-1 clone of main, as actions/checkout makes.
   */
  function repo(
    mainFiles: Record<string, string>,
    releaseFiles: Record<string, string> = {},
  ): { checkout: string; head: string; base: string } {
    const root = mkdtempSync(path.join(scratch, 'git-'));
    const work = path.join(root, 'work');
    mkdirSync(work);
    git(work, 'init', '-q', '-b', 'main');
    const base = green().main;
    commit(
      work,
      {
        ...base,
        'packages/openapi-toolkit/package.json': pkg(TOOLKIT, '2.2.0'),
        [CATALOG_PATH]: catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 2.2.0`]),
      },
      'base: the toolkit at 2.2.0, pinned',
    );
    git(work, 'checkout', '-q', '-b', RELEASE_BRANCH);
    commit(
      work,
      {
        'tools/create-gco-app/package.json': pkg('@galanov-and-co/create-gco-app', '9.0.1'),
        'tools/create-gco-app/CHANGELOG.md': '# 9.0.1\n',
        ...releaseFiles,
      },
      'chore(main): release create-gco-app 9.0.1',
    );
    const head = git(work, 'rev-parse', 'HEAD');
    const cut = git(work, 'rev-parse', 'main');
    git(work, 'checkout', '-q', 'main');
    commit(work, mainFiles, 'deps(create-gco-app): the pin');
    const origin = path.join(root, 'origin.git');
    git(root, 'clone', '-q', '--bare', work, origin);
    git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    const checkout = path.join(root, 'checkout');
    git(root, 'clone', '-q', '--depth=1', '--branch', 'main', `file://${origin}`, checkout);
    return { checkout, head, base: cut };
  }

  function run(
    checkout: string,
    head: string,
    flags: string[] = [],
    runBase = git(checkout, 'rev-parse', 'HEAD'),
  ): { code: number | null; out: string; calls: Call[] } {
    const dir = path.join(scratch, `real-${String(++runs)}`);
    mkdirSync(dir);
    const log = path.join(dir, 'calls.jsonl');
    writeFileSync(log, '');
    const s = green();
    s.open = s.open.map((pr) =>
      pr.headRefName === RELEASE_BRANCH ? { ...pr, headRefOid: head } : pr,
    );
    s.runs = s.runs.map((r) => ({ ...r, head_sha: head }));
    // The run checked out a merge onto `runBase`, a commit of origin's main; real git reads its tools/create-gco-app/.
    s.parents = { [RUN_MERGE_SHORT]: [runBase, head] };
    s.trees = {};
    writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify(s));
    const result = spawnSync(process.execPath, [SCRIPT, 'decide', ...flags], {
      cwd: checkout,
      encoding: 'utf8',
      env: {
        PATH: `${path.join(scratch, 'bin-gh')}:${process.env['PATH'] ?? ''}`,
        ...quiet,
        FAKE_LOG: log,
        FAKE_SCENARIO: path.join(dir, 'scenario.json'),
        GH_TOKEN: 'token',
      },
    });
    const calls = readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Call);
    return { code: result.status, out: `${result.stdout}${result.stderr}`, calls };
  }

  const toolkitAt = (version: string, pin: string): Record<string, string> => ({
    'packages/openapi-toolkit/package.json': pkg(TOOLKIT, version),
    [CATALOG_PATH]: catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': ${pin}`]),
  });

  it("posts success on a stale head from a shallow checkout when the pin PR moved main's pin and package", () => {
    const { checkout, head } = repo(toolkitAt('3.0.0', '3.0.0'));
    const { code, out, calls } = run(checkout, head);
    expect(out).not.toContain('::error');
    expect(code).toBe(0);
    expect(posts(calls).map((p) => [p.sha, p.state])).toEqual([[head, 'success']]);
    for (const flags of [[], ['--before-merge']]) expect(run(checkout, head, flags).code).toBe(0);
  });

  it('fails a pin main moved past: the merge result still pins the old version', () => {
    const { checkout, head } = repo({
      'packages/openapi-toolkit/package.json': pkg(TOOLKIT, '3.0.0'),
    });
    const { code, calls } = run(checkout, head);
    expect(code).toBe(0);
    const posted = posts(calls);
    expect(posted.map((p) => [p.sha, p.state])).toEqual([[head, 'failure']]);
    expect(posted[0]?.description).toBe(`${TOOLKIT} is pinned at 2.2.0; main has 3.0.0`);
    expect(run(checkout, head, ['--before-merge']).code).toBe(1);
  });

  it("fails a run made before main moved tools/create-gco-app/: its merge's first parent, read from the shallow checkout", () => {
    const { checkout, head, base } = repo(toolkitAt('3.0.0', '3.0.0'));
    const { code, calls } = run(checkout, head, [], base);
    expect(code).toBe(0);
    const posted = posts(calls);
    expect(posted.map((p) => [p.sha, p.state])).toEqual([[head, 'failure']]);
    expect(posted[0]?.description).toContain(`CI run ${String(RUN_ID)} is stale`);
    expect(run(checkout, head, ['--before-merge'], base).code).toBe(1);
  });

  it('posts error when the head edits the pin main also moved, so the merge conflicts', () => {
    const { checkout, head } = repo(toolkitAt('3.0.0', '3.0.0'), {
      [CATALOG_PATH]: catalogFile([`'${I18N}': 3.5.0`, `'${TOOLKIT}': 2.3.0`]),
    });
    const { code, calls } = run(checkout, head);
    expect(code).toBe(1);
    const posted = posts(calls);
    expect(posted.map((p) => [p.sha, p.state])).toEqual([[head, 'error']]);
    expect(posted[0]?.description).toContain(`conflicts with origin/main in ${CATALOG_PATH}`);
    expect(run(checkout, head, ['--before-merge']).code).toBe(1);
  });
});

// ── The two writers ─────────────────────────────────────────────────────────────────────────────────────────────

interface Job {
  name?: string;
  if?: string;
  'runs-on'?: string;
  needs?: string[];
  permissions?: Record<string, string>;
  concurrency?: unknown;
  env?: Record<string, string>;
  strategy?: { matrix?: Record<string, unknown> };
  steps?: {
    name?: string;
    if?: string;
    uses?: string;
    run?: string;
    shell?: string;
    env?: Record<string, string>;
  }[];
}
interface Workflow {
  name?: string;
  on?: Record<string, unknown>;
  concurrency?: unknown;
  jobs: Record<string, Job>;
}

const workflow = (file: string): Workflow =>
  parseYaml(readFileSync(path.join(WORKFLOWS, file), 'utf8')) as Workflow;
const FLEET = "${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}";

/** The release branch release-please opens for create-gco-app, from its config; it must open one per component. */
function releaseBranchFrom(configText: string): string {
  const config = JSON.parse(configText) as {
    'separate-pull-requests'?: boolean;
    packages: Record<string, { component?: string }>;
  };
  if (config['separate-pull-requests'] !== true)
    throw new Error('release-please opens one combined release PR');
  const component = config.packages['tools/create-gco-app']?.component;
  if (component === undefined) throw new Error('tools/create-gco-app has no component');
  return `release-please--branches--main--components--${component}`;
}

const realConfig = readFileSync(path.join(DEVKIT_ROOT, RELEASE_CONFIG_PATH), 'utf8');

describe('the release branch', () => {
  it("is release-please's for create-gco-app's component, one PR per component", () => {
    expect(releaseBranchFrom(realConfig)).toBe(RELEASE_BRANCH);
  });

  it('is refused from a copy with combined release PRs, and moves with a renamed component', () => {
    const copy = JSON.parse(realConfig) as Record<string, unknown> & {
      packages: Record<string, { component?: string }>;
    };
    expect(() =>
      releaseBranchFrom(JSON.stringify({ ...copy, 'separate-pull-requests': false })),
    ).toThrow(/combined/);
    const renamed = structuredClone(copy);
    const entry = renamed.packages['tools/create-gco-app'];
    if (entry !== undefined) entry.component = 'scaffolder';
    expect(releaseBranchFrom(JSON.stringify(renamed))).not.toBe(RELEASE_BRANCH);
  });
});

describe("devkit-ci.yml's release-gate job", () => {
  const ci = workflow('devkit-ci.yml');
  const job = ci.jobs['release-gate'] ?? {};
  const step = job.steps?.[0] ?? {};

  it('runs on pull_request only, on the fleet, with one run step and no checkout or uses:', () => {
    expect(job.if).toBe("${{ github.event_name == 'pull_request' }}");
    expect(job['runs-on']).toBe(FLEET);
    expect(job.steps).toHaveLength(1);
    expect(job.steps?.some((s) => s.uses !== undefined)).toBe(false);
    expect(step.run).toBeTypeOf('string');
  });

  it('runs its step under bash with pipefail, so a failed curl fails the step whatever jq does', () => {
    expect(step.shell).toBe('bash');
  });

  it('holds pull-requests: read and statuses: write alone', () => {
    expect(job.permissions).toEqual({ 'pull-requests': 'read', statuses: 'write' });
  });

  it('is not needed by Build & Test', () => {
    expect(ci.jobs['ci']?.name).toBe('Build & Test');
    expect(ci.jobs['ci']?.needs).not.toContain('release-gate');
  });

  it("names the context and the release branch the script and release-please's config name", () => {
    expect(step.run).toContain(`context='${CONTEXT}'`);
    expect(step.run).toContain(`release_branch='${releaseBranchFrom(realConfig)}'`);
  });

  const EXPRESSIONS: Record<string, string> = {
    'github.token': 'token',
    'github.api_url': 'https://api.github.com',
    'github.repository': 'galanov-and-co/gco-devkit',
    'github.server_url': 'https://github.com',
    'github.run_id': '42',
  };

  /**
   * Runs the step under the shell Actions picks: `shell: bash` is `bash --noprofile --norc -eo pipefail`, and no
   * `shell:` is `bash -e`, with no pipefail. The env expressions are filled in.
   */
  function runStep(
    headRef: string,
    headSha: string,
    scenario: Scenario,
  ): { code: number | null; out: string; calls: Call[] } {
    const values: Record<string, string> = {
      ...EXPRESSIONS,
      'github.event.pull_request.head.ref': headRef,
      'github.event.pull_request.head.sha': headSha,
    };
    const env = Object.fromEntries(
      Object.entries(step.env ?? {}).map(([key, value]) => [
        key,
        value.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, expr: string) => {
          const filled = values[expr];
          if (filled === undefined) throw new Error(`unknown expression ${expr}`);
          return filled;
        }),
      ]),
    );
    const dir = path.join(scratch, `step-${String(++runs)}`);
    mkdirSync(dir);
    const log = path.join(dir, 'calls.jsonl');
    writeFileSync(log, '');
    writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify(scenario));
    writeFileSync(path.join(dir, 'step.sh'), step.run ?? '');
    const result = spawnSync(
      'bash',
      [
        ...(step.shell === 'bash' ? ['--noprofile', '--norc', '-eo', 'pipefail'] : ['-e']),
        path.join(dir, 'step.sh'),
      ],
      {
        encoding: 'utf8',
        env: {
          PATH: `${path.join(scratch, 'bin')}:${process.env['PATH'] ?? ''}`,
          FAKE_LOG: log,
          FAKE_SCENARIO: path.join(dir, 'scenario.json'),
          ...env,
        },
      },
    );
    const calls = readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as Call);
    return { code: result.status, out: `${result.stdout}${result.stderr}`, calls };
  }

  const releasePulls = [{ head: { sha: HEAD_SHA, ref: RELEASE_BRANCH } }];
  const statusPosts = (calls: Call[]): { url: string; body: Record<string, string> }[] =>
    calls
      .filter((c) => c.cmd === 'curl' && (c.args.at(-1) ?? '').includes('/statuses/'))
      .map((c) => ({
        url: c.args.at(-1) ?? '',
        body: JSON.parse(c.stdin) as Record<string, string>,
      }));

  it('posts success on any other head, and never calls gh', () => {
    for (const pulls of [releasePulls, []]) {
      const { code, calls } = runStep('feat/x', OTHER_SHA, { pulls });
      expect(code).toBe(0);
      expect(statusPosts(calls)).toEqual([
        {
          url: `https://api.github.com/repos/galanov-and-co/gco-devkit/statuses/${OTHER_SHA}`,
          body: {
            state: 'success',
            context: CONTEXT,
            description: "not create-gco-app's release PR",
            target_url: 'https://github.com/galanov-and-co/gco-devkit/actions/runs/42',
          },
        },
      ]);
      expect(calls.filter((c) => c.cmd === 'gh')).toEqual([]);
    }
  });

  it('looks the release PR up by its head branch', () => {
    const { calls } = runStep('feat/x', OTHER_SHA, { pulls: releasePulls });
    expect(calls[0]?.args.at(-1)).toBe(
      `https://api.github.com/repos/galanov-and-co/gco-devkit/pulls?state=open&head=galanov-and-co:${RELEASE_BRANCH}`,
    );
  });

  it('posts nothing on the release branch, without a lookup', () => {
    const { code, out, calls } = runStep(RELEASE_BRANCH, HEAD_SHA, { pulls: releasePulls });
    expect(code).toBe(0);
    expect(out).toContain('::notice');
    expect(calls).toEqual([]);
  });

  it("posts nothing on another branch at the release PR's head SHA", () => {
    const { code, calls } = runStep('feat/same-commit', HEAD_SHA, { pulls: releasePulls });
    expect(code).toBe(0);
    expect(statusPosts(calls)).toEqual([]);
  });

  it('bounds every API call: at most 15 s a try and no retry decided after 20 s, as the timeout comment derives', () => {
    const { calls } = runStep('feat/x', OTHER_SHA, { pulls: releasePulls });
    const curls = calls.filter((c) => c.cmd === 'curl');
    expect(curls).toHaveLength(2);
    for (const c of curls) {
      const flag = (name: string): string | undefined => c.args[c.args.indexOf(name) + 1];
      expect(c.args).toContain('--retry');
      expect([flag('--retry'), flag('--retry-max-time'), flag('--max-time')]).toEqual([
        '2',
        '20',
        '15',
      ]);
    }
  });

  it('posts nothing and fails when the lookup fails or returns no list', () => {
    for (const scenario of [{ pullsFails: true }, { pulls: { message: 'Bad credentials' } }]) {
      const { code, calls } = runStep('feat/x', OTHER_SHA, scenario);
      expect(code).not.toBe(0);
      expect(statusPosts(calls)).toEqual([]);
    }
  });
});

describe('devkit-release-gate.yml', () => {
  const gate = workflow('devkit-release-gate.yml');
  const job = gate.jobs['release-gate-decide'] ?? {};
  const releaseName = workflow('devkit-release.yml').name ?? '';
  const ciName = workflow('devkit-ci.yml').name ?? '';
  const branch = (): string => releaseBranchFrom(realConfig);

  it('runs when a Release or CI run on main or any release branch is requested or completes, and daily', () => {
    expect(gate.on).toEqual({
      workflow_run: {
        workflows: [releaseName, ciName],
        types: ['requested', 'completed'],
        branches: ['main', `${RELEASE_PREFIX}*`],
      },
      schedule: [{ cron: '0 9 * * *' }],
    });
  });

  it("admits the cron, a completed Release run on main and a CI run on any release branch, each only from this repository's own head, never a fork's", () => {
    expect((job.if ?? '').replace(/\s+/g, ' ').trim()).toBe(
      `\${{ github.event_name == 'schedule' || (github.event.workflow_run.head_repository.full_name == github.repository && ((github.event.workflow_run.name == '${releaseName}' && github.event.workflow_run.head_branch == 'main' && github.event.action == 'completed') || (github.event.workflow_run.name == '${ciName}' && startsWith(github.event.workflow_run.head_branch, '${RELEASE_PREFIX}')))) }}`,
    );
  });

  it("the branch filter's glob matches every release branch release-please opens: no component name holds a slash", () => {
    const config = JSON.parse(realConfig) as { packages: Record<string, { component?: string }> };
    const components = Object.values(config.packages).map((entry) => entry.component);
    expect(components.length).toBeGreaterThan(1);
    for (const component of components) expect(component, String(component)).toMatch(/^[^/]+$/);
    expect(branch().startsWith(RELEASE_PREFIX)).toBe(true);
  });

  it('holds contents: read, pull-requests: read, actions: read and statuses: write and nothing else', () => {
    expect(job.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'read',
      // The release PR's latest CI run, its jobs and a job's log.
      actions: 'read',
      statuses: 'write',
    });
    expect((gate as { permissions?: unknown }).permissions).toEqual({});
  });

  it('runs hosted with its runner-class comment, and gives gh its repository', () => {
    expect(job['runs-on']).toBe('ubuntu-slim');
    const text = readFileSync(path.join(WORKFLOWS, 'devkit-release-gate.yml'), 'utf8');
    expect(text).toMatch(
      /# runner-class: otherwise excluded — a verdict must not queue behind a busy fleet[^\n]*\n(?:\s*#[^\n]*\n)*\s*runs-on: ubuntu-slim/,
    );
    expect(job.env?.['GH_REPO']).toBe('${{ github.repository }}');
  });

  it('cancels a pending decision through a group of its own on the job, none on the workflow', () => {
    expect(job.concurrency).toEqual({ group: 'release-gate-decide', 'cancel-in-progress': true });
    expect(gate.concurrency).toBeUndefined();
  });

  it("checks out main and runs the script's decide, which posts the script's context", () => {
    expect(job.steps?.map((s) => s.uses ?? s.run)).toEqual([
      'actions/checkout@v7',
      'node tools/create-gco-app/scripts/release-gate.mjs decide',
    ]);
    expect(job.steps?.[0]).toMatchObject({ with: { ref: 'main' } });
  });
});

describe('devkit-ci.yml: the jobs and steps the gate reads by name', () => {
  const ci = workflow('devkit-ci.yml');
  const canary = ci.jobs['expo-doctor-canary'] ?? {};
  const test = ci.jobs['test'] ?? {};
  const stepNamed = (job: Job, name: string): NonNullable<Job['steps']>[number] | undefined =>
    job.steps?.find((s) => s.name === name);
  const flat = (text: string | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();

  it(`is the ${CI_WORKFLOW_FILE} workflow the gate's CI trigger names`, () => {
    expect(ci.name).toBe('CI');
    expect(workflow('devkit-release-gate.yml').on?.['workflow_run']).toMatchObject({
      workflows: expect.arrayContaining([ci.name]) as unknown,
    });
  });

  it("names the canary job and its link step, which runs on every head but create-gco-app's release PR's", () => {
    expect(canary.name).toBe(CANARY_JOB);
    const link = stepNamed(canary, LINK_STEP);
    expect(link, LINK_STEP).toBeDefined();
    expect(flat(link?.if)).toBe(`github.head_ref != '${RELEASE_BRANCH}'`);
    expect(link?.run).toContain('dev use-local-deps');
  });

  it("names the cli-e2e shard and its evidence step, which runs on create-gco-app's release PR alone", () => {
    expect(test.name).toBe('Test shard (${{ matrix.shard }})');
    expect(test.strategy?.matrix?.['shard']).toContain('create-gco-app-cli-e2e');
    expect(CLI_E2E_JOB).toBe('Test shard (create-gco-app-cli-e2e)');
    const evidence = stepNamed(test, EVIDENCE_STEP);
    expect(evidence, EVIDENCE_STEP).toBeDefined();
    expect(flat(evidence?.if)).toBe(
      `matrix.shard == 'create-gco-app-cli-e2e' && github.head_ref == '${RELEASE_BRANCH}'`,
    );
    // The marker the step reads is the one the test step hands cli.e2e.
    const runTests = stepNamed(test, 'Run tests (if test scripts exist)');
    expect(runTests?.env?.[REGISTRY_MARKER_VARIABLE]).toBe(evidence?.env?.[REGISTRY_MARKER_VARIABLE]);
    expect(evidence?.env?.[REGISTRY_MARKER_VARIABLE]).toMatch(/^\$\{\{ runner\.temp \}\}\//);
  });

  // Both jobs are heavy, gated off on a private repository's pull request (galanov-and-co/gco-portfolio#236), and the
  // release PR is their one exception: without it the gate would read a skipped canary and no cli.e2e shard, and hold
  // every create-gco-app release.
  it("runs the canary and the cli-e2e shard on create-gco-app's release PR off the heavy gate", () => {
    const heavy =
      "github.event_name == 'workflow_dispatch' || github.event.repository.visibility == 'public' || vars.GCO_HEAVY_CI == 'true'";
    const onRelease = `\${{ (${heavy}) || github.head_ref == '${RELEASE_BRANCH}' }}`;
    expect(canary.if).toBe(onRelease);
    expect(test.if).toBe(onRelease);
    expect(test.strategy?.matrix?.['shard']).toContain(`|| '["create-gco-app-cli-e2e"]') }}`);
  });

  it('passes the evidence step only on the marker the registry path writes, reading its environment alone', () => {
    const evidence = stepNamed(test, EVIDENCE_STEP);
    const dir = mkdtempSync(path.join(scratch, 'evidence-'));
    const marker = path.join(dir, 'marker.json');
    const runStep = (): number | null =>
      spawnSync('bash', ['-e', '-c', evidence?.run ?? 'exit 99'], {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '', [REGISTRY_MARKER_VARIABLE]: marker },
      }).status;
    expect(runStep(), 'no marker: the linked path writes none').not.toBe(0);
    writeFileSync(marker, JSON.stringify({ install: 'linked' }));
    expect(runStep(), 'a marker that names another install').not.toBe(0);
    writeFileSync(marker, JSON.stringify({ install: 'registry' }));
    expect(runStep(), 'the registry marker').toBe(0);
  });
});

describe('the context', () => {
  it('names no job in any workflow, so no check run reports it', () => {
    const named: string[] = [];
    for (const file of readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f))) {
      for (const [id, job] of Object.entries(workflow(file).jobs ?? {})) {
        if (id === CONTEXT || job.name === CONTEXT) named.push(`${file}#${id}`);
      }
    }
    expect(named).toEqual([]);
  });
});

// The reader is hand-rolled, so it is held to `yaml` over the real catalog and over that catalog's `yaml` round trip.
describe('firstPartyCatalog', () => {
  /** Each first-party `[name, spec]` of the default catalog and every named one, as `yaml` reads them, once each. */
  function parsed(text: string): [string, string][] {
    const doc = parseYaml(text) as { catalog?: Record<string, unknown>; catalogs?: Record<string, Record<string, unknown>> };
    const pairs = [doc.catalog ?? {}, ...Object.values(doc.catalogs ?? {})].flatMap((catalog) =>
      Object.entries(catalog)
        .filter(([name]) => name.startsWith('@galanov-and-co/'))
        .map(([name, value]): [string, string] => [name, String(value)]),
    );
    return [...new Map(pairs.map((pair) => [pair.join(' '), pair])).values()];
  }
  const sorted = (pairs: [string, string][]) => pairs.map((pair) => pair.join(' ')).sort();

  it.each([
    ['the real catalog', (text: string) => text],
    ["the real catalog's yaml round trip", (text: string) => stringifyYaml(parseYaml(text))],
  ])('reads the first-party entries yaml reads, in %s', (_what, shape) => {
    const text = shape(readFileSync(path.join(DEVKIT_ROOT, CATALOG_PATH), 'utf8'));
    const expected = sorted(parsed(text));
    expect(expected.length).toBeGreaterThan(0);
    expect(sorted(firstPartyCatalog(text))).toEqual(expected);
  });
});
