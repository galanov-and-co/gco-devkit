#!/usr/bin/env node
/**
 * The release gate's decision: whether create-gco-app's release pull request may merge.
 *
 *   node tools/create-gco-app/scripts/release-gate.mjs decide [--before-merge]
 *
 * It posts the commit status `create-gco-app release gate` on that pull request's head. `devkit-release-gate.yml` runs
 * it from `main`'s checkout after every `Release` run on `main`, after every `CI` run on the release branch, and daily;
 * a release step runs it with `--before-merge` immediately before it merges. Every other pull request gets `success`
 * from the `release-gate` job in `devkit-ci.yml`, which posts the same context. The script needs no install.
 *
 * WHY. create-gco-app's catalog names the first-party packages a scaffold installs. The acceptance suite links the
 * current checkout into every scaffold (`useLocalDeps`), which exercises the templates against the code under
 * development, but it never installs what the catalog pins. A pin can therefore name a version whose contract nothing
 * in this repository has run while every row stays green. That happened: `@galanov-and-co/check-stale-overrides` sat at
 * `^2.0.1` after the workspace package went to 3.0.0. 2.x reads `pnpm.overrides` from the root `package.json`, which
 * pnpm 11 ignores and the template does not emit, so every scaffolded project ran a green override check that had
 * inspected nothing, for months (gco-devkit#501). So create-gco-app releases only when each first-party pin equals the
 * version `main` holds and no first-party library has a release pending.
 *
 * One `gh pr list` of every open pull request, read live (`--label` goes through the search index, which lags), gives
 * the release pull requests by head-ref prefix: create-gco-app's, with its head SHA, and every library's. It fetches
 * `origin/main` and that head, with full history in a shallow checkout, and reads the catalog from the tree merging the
 * head into `origin/main` would produce (`git merge-tree --write-tree`). That tree is what the release publishes: the
 * release PR's squash applies only its own diff to `main`. A pin PR changes no release note, so the release PR's head
 * can stay behind `main`'s pins until release-please next rebuilds the branch; the head's own catalog is then stale,
 * the merge result is not. It then reports every condition that holds:
 *
 * - a first-party catalog pin in the merge result, in the default catalog or a named one, that differs from its
 *   package's version on `origin/main`;
 * - a first-party catalog entry with no workspace package, or a read that finds no first-party entry or no workspace
 *   package at all;
 * - an open library release pull request for a component the catalog names, the component mapped through
 *   `.github/release-please-config.json`;
 * - a first-party catalog package with no component in `.github/release-please-config.json`.
 *
 * It posts `failure` on the head SHA it read when any holds and `success` when none does, the description the first
 * reason cut to the 140 characters GitHub accepts, and the log every reason. A failed read before it has the head SHA
 * (no token, or the list failing) posts nothing and exits 1. Once it has the head SHA, git exiting non-zero, a head
 * that does not merge cleanly into `origin/main`, or a catalog or manifest it cannot read, posts `error` and exits 1.
 * With no create-gco-app release pull request open it posts nothing: `decide` exits 0, and `--before-merge` exits 1,
 * since there is nothing to merge. `--before-merge` exits 0 only when it posted `success`.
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
        'number,headRefName,headRefOid',
      ]),
    );
    if (!Array.isArray(open)) throw new Error('gh pr list returned no list');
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

  const found = reasons({ ...tree, libraryReleases });
  for (const reason of found) log(`::error title=${CONTEXT}::${reason}`);
  const state = found.length === 0 ? 'success' : 'failure';
  const description =
    found[0] ?? `every first-party pin equals main's version and no library release is pending`;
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
