#!/usr/bin/env node
/**
 * The release gate's decision: whether create-gco-app's release pull request may merge.
 *
 *   node tools/create-gco-app/scripts/release-gate.mjs decide [--before-merge]
 *
 * It posts the commit status `create-gco-app release gate` on that pull request's head. `devkit-release-gate.yml` runs
 * it from `main`'s checkout after every `Release` run on `main`, when a `CI` run on any
 * `release-please--branches--main--components--*` branch is requested and when it completes, and daily; a release
 * step runs it with `--before-merge` immediately before it merges. Every other pull request gets `success`
 * from the `release-gate` job in `devkit-ci.yml`, which posts the same context. The script needs no install.
 *
 * WHY. create-gco-app's catalog names the first-party packages a scaffold installs. The acceptance suite links the
 * current checkout into every scaffold (`useLocalDeps`), which exercises the templates against the code under
 * development, but it never installs what the catalog pins. A pin can therefore name a version whose contract nothing
 * in this repository has run while every row stays green. That happened: `@galanov-and-co/check-stale-overrides` sat at
 * `^2.0.1` after the workspace package went to 3.0.0. 2.x reads `pnpm.overrides` from the root `package.json`, which
 * pnpm ignores and the template does not emit, so every scaffolded project ran a green override check that had
 * inspected nothing, for months (gco-devkit#501). So create-gco-app releases only when each first-party pin equals the
 * version `main` holds and no first-party library has a release pending.
 *
 * One `gh pr list` of every open pull request, read live (`--label` goes through the search index, which lags), gives
 * the release pull requests by head-ref prefix: create-gco-app's, with its head SHA, and every library's. A pull
 * request from a fork is dropped first: its author chose its branch name, so a fork branch named like a release branch
 * is neither the release nor a pending library release. It fetches
 * `origin/main` and that head, with full history in a shallow checkout, and reads the catalog from the tree merging the
 * head into `origin/main` would produce (`git merge-tree --write-tree`). That tree is what the release publishes: the
 * release PR's squash applies only its own diff to `main`. A pin PR changes no release note; gco-wiki's
 * `portfolio/how-to/releases.md` step 5 says when the release PR's head takes `main`'s pins. The head's own catalog can
 * be stale, the merge result is not. It then reports every condition that holds:
 *
 * - a first-party catalog pin in the merge result, in the default catalog or a named one, that differs from its
 *   package's version on `origin/main`;
 * - a first-party catalog entry with no workspace package, or a read that finds no first-party entry or no workspace
 *   package at all;
 * - an open library release pull request for a component the catalog names, the component mapped through
 *   `.github/release-please-config.json`;
 * - a first-party catalog package with no component in `.github/release-please-config.json`;
 * - the release PR's latest `CI` run on its head SHA from this repository (a fork's run on a branch of the same name
 *   is skipped), read once the tree is: missing, in progress, or unreadable; stale, its merge commit (`github.sha`,
 *   from its checkout step's `HEAD is now at` line) on a first parent whose `tools/create-gco-app/` differs from
 *   `origin/main`'s, or not readable; its `expo-doctor semantics canary` missing, not `success`, or with its link step
 *   not `skipped`; its cli-e2e shard missing, not `success`, or with its registry-path evidence step not `success`.
 *   A job or step is found by its display name, and one not found is a reason, never `skipped`.
 *
 * WHY THE RUN. Every other run of cli.e2e and the expo-doctor canary installs the checkout, as the acceptance tiers
 * do, and on this private repository a pull request runs them only under the heavy gate (galanov-and-co/gco-portfolio#236),
 * so this PR's are the only registry installs of the pins the release ships. That
 * proof is only as fresh as the PR's last `CI` event: a pin PR merged since changes `tools/create-gco-app/` on `main`
 * and leaves the run stale. Each such reason names its remedy: a stale run or one that cannot be read, close and
 * reopen the release PR; a red canary or cli.e2e, fix it in a PR to main, then close and reopen the release PR; a run
 * in progress, wait.
 *
 * It posts `failure` on the head SHA it read when any holds and `success` when none does, the description the first
 * reason cut to the 140 characters GitHub accepts (each run reason's remedy falls inside them), and the log every
 * reason. A failed read before it has the head SHA (no token, or the list failing) posts nothing and exits 1. Once it
 * has the head SHA, git exiting non-zero, a head that does not merge cleanly into `origin/main`, or a catalog or
 * manifest it cannot read, posts `error` and exits 1.
 * With no create-gco-app release pull request open it posts nothing and reads no run: `decide` exits 0, and
 * `--before-merge` exits 1, since there is nothing to merge. `--before-merge` exits 0 only when it posted `success`. It
 * reads the run as plain `decide` does, so the required status carries the run's reasons on every
 * trigger, and the check before a merge refuses a run made before `main` last moved `tools/create-gco-app/`. A plain
 * `decide` on any trigger while the release PR's `CI` run is in progress posts `failure`, its own requested trigger
 * included; that run's completion decides again.
 */

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const CONTEXT = 'create-gco-app release gate';
export const RELEASE_PREFIX = 'release-please--branches--main--components--';
export const COMPONENT = 'create-gco-app';
export const RELEASE_BRANCH = `${RELEASE_PREFIX}${COMPONENT}`;
export const CATALOG_PATH = 'tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml';
export const RELEASE_CONFIG_PATH = '.github/release-please-config.json';
export const DESCRIPTION_LIMIT = 140;
/** The workflow whose latest run on the release PR the gate reads, and the jobs and steps it finds there by name. */
export const CI_WORKFLOW_FILE = 'devkit-ci.yml';
export const CANARY_JOB = 'expo-doctor semantics canary';
export const LINK_STEP = "Link the checkout's first-party packages and install";
export const CLI_E2E_JOB = 'Test shard (create-gco-app-cli-e2e)';
export const EVIDENCE_STEP = "Check that cli.e2e installed from the registry";
export const SCAFFOLDER_DIR = 'tools/create-gco-app';
const STALE_REMEDY = 'close and reopen the release PR';
const RED_REMEDY = 'fix it in a PR to main, then close and reopen the release PR';
const MAIN = 'refs/remotes/origin/main';
const SCOPE = '@galanov-and-co/';
const WORKSPACE_PACKAGE = /^(packages|tools|configs)\/[^/]+\/package\.json$/;

/**
 * The first-party entries of every catalog, the default `catalog:` block and each named one under `catalogs:`, as
 * `[name, spec]` pairs. A named catalog is read too, so a first-party pin there is never passed unread. An entry's spec
 * is the rest of its line, unquoted, with any comment dropped, so a value of any shape is compared and an unexpected
 * one is refused rather than skipped. An entry repeated at the same spec is listed once. A top-level `catalog` or
 * `catalogs` key that does not open a block, and a first-party name in a line that is no entry, throw: those pins could
 * not be read.
 */
export function firstPartyCatalog(text) {
  const entries = [];
  let inCatalogs = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '' || /^\s*#/.test(line)) continue;
    if (!/^\s/.test(line)) {
      const top = /^(['"]?)([^'":\s]+)\1\s*:/.exec(line)?.[2];
      inCatalogs = top === 'catalog' || top === 'catalogs';
      if (inCatalogs && !/^(['"]?)catalogs?\1\s*:\s*(&\S+\s*)?(#.*)?$/.test(line)) {
        throw new Error(`the catalog's \`${top}\` key does not open a block: ${line}`);
      }
      continue;
    }
    if (!inCatalogs) continue;
    const entry = /^\s+(['"]?)(@galanov-and-co\/[^'":\s]+)\1\s*:(.*)$/.exec(line);
    if (entry === null) {
      // A comment may name a first-party package, such as a held entry's blocker; only the value side is checked.
      if (line.replace(/\s+#.*$/, '').includes(SCOPE))
        throw new Error(`a first-party name the catalog read cannot parse: ${line.trim()}`);
      continue;
    }
    const [, , name = '', rest = ''] = entry;
    const raw = rest.replace(/\s+#.*$/, '').trim();
    const spec = /^(['"])(.*)\1$/.exec(raw)?.[2] ?? raw;
    if (!entries.some(([n, s]) => n === name && s === spec)) entries.push([name, spec]);
  }
  return entries;
}

/** Every condition that holds against create-gco-app's release, in a stable order. */
export function reasons({ catalog, workspace, components, libraryReleases }) {
  const found = [];
  if (catalog.length === 0) found.push('the catalog read has no first-party entry');
  if (workspace.size === 0) found.push('the read of origin/main found no workspace package');
  for (const [name, spec] of catalog) {
    const pkg = workspace.get(name);
    if (pkg === undefined) {
      if (workspace.size > 0) found.push(`${name} is in the catalog but is no workspace package`);
      continue;
    }
    if (spec !== pkg.version) found.push(`${name} is pinned at ${spec}; main has ${pkg.version}`);
    const component = components.get(pkg.dir);
    if (component === undefined) {
      found.push(`${name} (${pkg.dir}) has no component in ${RELEASE_CONFIG_PATH}`);
    } else if (libraryReleases.includes(component)) {
      found.push(`${name} has a release pull request open (${RELEASE_PREFIX}${component})`);
    }
  }
  return found;
}

/** The description GitHub accepts: at most 140 characters. */
export function statusDescription(text) {
  return text.length <= DESCRIPTION_LIMIT ? text : `${text.slice(0, DESCRIPTION_LIMIT - 1)}…`;
}

function run(command, args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function firstLine(error) {
  const stderr = typeof error?.stderr === 'string' ? error.stderr.trim().split('\n')[0] : '';
  return stderr === '' ? String(error?.message ?? error).split('\n')[0] : stderr;
}

/**
 * The tree merging `head` into `origin/main` would produce. A conflict is a failed read: `git merge-tree` exits 1 and
 * lists the conflicted paths after the tree.
 */
function mergeResult(git, head) {
  try {
    return git(['merge-tree', '--write-tree', '--name-only', '--no-messages', MAIN, head])
      .split('\n')[0]
      .trim();
  } catch (error) {
    if (error?.status !== 1 || typeof error.stdout !== 'string') throw error;
    const paths = error.stdout
      .trim()
      .split('\n')
      .slice(1)
      .filter((line) => line !== '');
    // Its own message, unprefixed, so the paths fit the 140-character description.
    throw Object.assign(
      new Error(`the head conflicts with origin/main in ${paths.join(', ') || 'an unnamed path'}`),
      { conflict: true },
    );
  }
}

/** Reads the catalog in the merge result and the workspace and release-please components at `origin/main`. */
function readTree(git, head) {
  const shallow = git(['rev-parse', '--is-shallow-repository']).trim() === 'true';
  git([
    'fetch',
    '--no-tags',
    // A merge needs the base; a depth-1 checkout has none.
    ...(shallow ? ['--unshallow'] : []),
    'origin',
    `+refs/heads/main:${MAIN}`,
    head,
  ]);
  const catalog = firstPartyCatalog(git(['show', `${mergeResult(git, head)}:${CATALOG_PATH}`]));
  const workspace = new Map();
  const files = git(['ls-tree', '-r', '--name-only', MAIN, '--', 'packages', 'tools', 'configs'])
    .split('\n')
    .filter((file) => WORKSPACE_PACKAGE.test(file));
  for (const file of files) {
    const pkg = JSON.parse(git(['show', `${MAIN}:${file}`]));
    if (
      typeof pkg.name === 'string' &&
      pkg.name.startsWith(SCOPE) &&
      typeof pkg.version === 'string'
    ) {
      workspace.set(pkg.name, {
        version: pkg.version,
        dir: file.slice(0, -'/package.json'.length),
      });
    }
  }
  const config = JSON.parse(git(['show', `${MAIN}:${RELEASE_CONFIG_PATH}`]));
  const components = new Map(
    Object.entries(config.packages ?? {}).flatMap(([dir, entry]) =>
      typeof entry?.component === 'string' ? [[dir, entry.component]] : [],
    ),
  );
  return { catalog, workspace, components };
}

/** The page size of the read of the release head's `CI` runs, which pages through every one. */
export const RUNS_PAGE = 100;

/** A workflow run whose head branch lives in the repository the run belongs to, never in a fork. */
function fromThisRepository(run) {
  const own = run.repository?.full_name;
  return typeof own === 'string' && run.head_repository?.full_name === own;
}

/**
 * The reasons the release PR's latest `CI` run gives against the release, empty when it is fresh and
 * green. Every other run installs the checkout, and a private repository's other PRs run neither job off the heavy
 * gate, so this run's cli.e2e shard and expo-doctor canary are the only registry installs of the pins the release ships. Each reason names its remedy: a stale run, or one that cannot be
 * read, clears only on the release PR's next `CI` run; a red one is fixed on main first; a run in progress is waited
 * for. A read that fails is a reason, never a pass; a job or step not found by its name is a reason, never `skipped`.
 */
function ciRunReasons(gh, git, head) {
  const unread = (error) => [
    `the release PR's latest CI run cannot be read; ${STALE_REMEDY}: ${firstLine(error)}`,
  ];
  let run;
  try {
    // Filtered by the head SHA and read through every page, newest first: runs on other heads, a fork's flood of runs
    // on a branch of the same name included, are never listed, so none can push the release's own run off a page. A
    // fork's run at the same SHA is listed, and skipped below. A response with no `workflow_runs` list fails `--jq`.
    run = gh([
      'api',
      '--paginate',
      `repos/{owner}/{repo}/actions/workflows/${CI_WORKFLOW_FILE}/runs?branch=${RELEASE_BRANCH}&event=pull_request&head_sha=${head}&per_page=${RUNS_PAGE}`,
      '--jq',
      '.workflow_runs[] | tojson',
    ])
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line))
      .find((r) => r != null && r.head_sha === head && fromThisRepository(r));
  } catch (error) {
    return unread(error);
  }
  // No run yet: the head was just pushed and its run is not requested, or no run was ever made on it.
  if (run == null) {
    return [`the release PR has no CI run on its head ${head.slice(0, 7)}; wait for one, or ${STALE_REMEDY}`];
  }
  const name = `CI run ${run.id}`;
  if (run.status !== 'completed') return [`${name} is ${run.status}; wait for it to end`];

  let jobs;
  try {
    jobs = gh([
      'api',
      '--paginate',
      `repos/{owner}/{repo}/actions/runs/${run.id}/jobs?per_page=100`,
      '--jq',
      '.jobs[] | tojson',
    ])
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
  } catch (error) {
    return unread(error);
  }

  const found = [];
  /** The named step of the named job, after a reason for each that is missing or not `success`. */
  const check = (jobName, stepName, stepOk, stepReason) => {
    const job = jobs.find((j) => j.name === jobName);
    if (job === undefined) {
      found.push(`${name} has no job "${jobName}"; ${RED_REMEDY}`);
      return undefined;
    }
    if (job.conclusion !== 'success') {
      found.push(`${name}'s ${jobName} is ${job.conclusion ?? job.status}; ${RED_REMEDY}`);
    }
    const step = (job.steps ?? []).find((s) => s.name === stepName);
    if (step === undefined) found.push(`${name}'s ${jobName} is missing a step; ${RED_REMEDY}: it has no step "${stepName}"`);
    else if (step.conclusion !== stepOk) found.push(stepReason(step.conclusion));
    return job;
  };
  const canary = check(
    CANARY_JOB,
    LINK_STEP,
    'skipped',
    (conclusion) =>
      `${name}'s canary did not grade the registry install; ${RED_REMEDY}: it ran its step "${LINK_STEP}" (${conclusion})`,
  );
  const cliE2e = check(
    CLI_E2E_JOB,
    EVIDENCE_STEP,
    'success',
    (conclusion) =>
      `${name} shows no evidence of cli.e2e's registry path; ${RED_REMEDY}: "${EVIDENCE_STEP}" is ${conclusion}`,
  );

  // Fresh: the merge commit the run checked out (`github.sha`) sits on a first parent whose tools/create-gco-app/ is
  // origin/main's. The checkout step's log names it; the commits API gives its parents; git, fetched in full by
  // readTree, gives both trees.
  const logged = canary ?? cliE2e;
  try {
    if (logged === undefined) throw new Error(`neither "${CANARY_JOB}" nor "${CLI_E2E_JOB}" is in the run`);
    const log = gh(['api', '--allow-escape-sequences', `repos/{owner}/{repo}/actions/jobs/${logged.id}/logs`]);
    const merge = /HEAD is now at ([0-9a-f]{7,40}) /.exec(log)?.[1];
    if (merge === undefined) throw new Error(`the log of "${logged.name}" has no "HEAD is now at" line`);
    const parent = JSON.parse(gh(['api', `repos/{owner}/{repo}/commits/${merge}`]))?.parents?.[0]?.sha;
    if (typeof parent !== 'string') throw new Error(`commit ${merge} has no parent`);
    const tree = (ref) => git(['rev-parse', `${ref}:${SCAFFOLDER_DIR}`]).trim();
    if (tree(parent) !== tree(MAIN)) {
      found.push(
        `${name} is stale: its base ${parent.slice(0, 7)}'s ${SCAFFOLDER_DIR}/ is not origin/main's; ${STALE_REMEDY}`,
      );
    }
  } catch (error) {
    found.push(
      `the merge commit ${name} checked out cannot be read; ${STALE_REMEDY}: ${firstLine(error)}`,
    );
  }
  return found;
}

/**
 * Decides and posts. `deps` carries the two commands and the environment; the CLI passes the real ones.
 * Returns the exit code.
 */
export function decide(args, deps) {
  const { gh, git, env, log } = deps;
  const beforeMerge = args.includes('--before-merge');
  const fail = (message) => {
    log(`::error title=${CONTEXT}::${message}`);
    return 1;
  };

  if (!env.GH_TOKEN && !env.GITHUB_TOKEN) return fail('no GH_TOKEN: nothing read, nothing posted');

  let open;
  try {
    open = JSON.parse(
      gh([
        'pr',
        'list',
        '--state',
        'open',
        '--limit',
        '1000',
        '--json',
        'number,headRefName,headRefOid,isCrossRepository',
      ]),
    );
    if (!Array.isArray(open)) throw new Error('gh pr list returned no list');
    open = open.filter((pr) => pr?.isCrossRepository !== true);
  } catch (error) {
    return fail(`listing the open pull requests failed, nothing posted: ${firstLine(error)}`);
  }

  const release = open.find((pr) => pr.headRefName === RELEASE_BRANCH);
  if (release === undefined) {
    log(
      `::notice title=${CONTEXT}::no ${COMPONENT} release pull request is open; nothing to decide`,
    );
    return beforeMerge ? 1 : 0;
  }
  const head = release.headRefOid;
  const libraryReleases = open
    .map((pr) => pr.headRefName)
    .filter((ref) => ref.startsWith(RELEASE_PREFIX) && ref !== RELEASE_BRANCH)
    .map((ref) => ref.slice(RELEASE_PREFIX.length));
  log(`${COMPONENT} release pull request #${release.number} at ${head}`);

  const post = (state, description) => {
    const fields = [
      '-f',
      `state=${state}`,
      '-f',
      `context=${CONTEXT}`,
      '-f',
      `description=${statusDescription(description)}`,
    ];
    if (env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID) {
      fields.push(
        '-f',
        `target_url=${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
      );
    }
    try {
      gh(['api', '--method', 'POST', `repos/{owner}/{repo}/statuses/${head}`, ...fields]);
      log(`posted ${state} on ${head}: ${statusDescription(description)}`);
      return true;
    } catch (error) {
      log(`::error title=${CONTEXT}::posting ${state} on ${head} failed: ${firstLine(error)}`);
      return false;
    }
  };

  let tree;
  try {
    tree = readTree(git, head);
  } catch (error) {
    const message =
      error?.conflict === true
        ? error.message
        : `reading ${head} or origin/main failed: ${firstLine(error)}`;
    log(`::error title=${CONTEXT}::${message}`);
    post('error', message);
    return 1;
  }

  const found = [...reasons({ ...tree, libraryReleases }), ...ciRunReasons(gh, git, head)];
  for (const reason of found) log(`::error title=${CONTEXT}::${reason}`);
  const state = found.length === 0 ? 'success' : 'failure';
  const description =
    found[0] ??
    `every first-party pin equals main's version, no library release is pending, and the latest CI run installed them`;
  if (!post(state, description)) return 1;
  return beforeMerge && state !== 'success' ? 1 : 0;
}

const invoked =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== 'decide') {
    console.error('usage: release-gate.mjs decide [--before-merge]');
    process.exit(2);
  }
  process.exitCode = decide(rest, {
    gh: (args) => run('gh', args),
    git: (args) => run('git', args),
    env: process.env,
    log: (line) => console.log(line),
  });
}
