#!/usr/bin/env node
/**
 * The `changes` step of devkit CI's planner: which acceptance work a run needs.
 *
 *   node tools/create-gco-app/scripts/acceptance-changes.mjs
 *
 * Writes four flags and the selection to `$GITHUB_OUTPUT`, and the closure, the linked set, each file's class, the
 * selection rule each file matched and the decision to the step log and to `$GITHUB_STEP_SUMMARY` (the API returns no
 * step summary, so the log is the run's record):
 *
 * - The path rule first: a pull request needs the suite when it touches `tools/create-gco-app/`, a package the
 *   templates link (a workspace package a scaffold installs, or one of its production dependencies: see
 *   `linkedPackageDirs`), the root `pnpm-lock.yaml`, a `gco-*.yml` reusable workflow or a composite action under
 *   `.github/actions/`. Markdown in a linked package sets it only under the package's `src/`, which a package reads
 *   at runtime (agent-claude's `prompt.md`); a README, changelog or doc there changes no scaffold.
 * - `selected`: when the path rule lets the pull request through, the acceptance files the selection map
 *   (`acceptance/selection.ts`) picks from its files, space-separated and package-relative; empty otherwise. The
 *   nightly selects every file. A root-template path selects by the scaffold's emitted change, read from the scaffold
 *   list at `HEAD^1` and `HEAD` only then; a list missing or unparsable at either side selects everything. The
 *   scaffold catalog selects by the keys it changes, read at `HEAD^1` and `HEAD` only then: nothing of its own when
 *   every changed key is a first-party pin of a package the harness links (the devkit packages, read with Node
 *   built-ins before `decide`), everything otherwise.
 * - `run`: the acceptance suite's fleet shards. True when `selected` holds a file the fleet runs (`fleetFiles`).
 * - `visual`: `run-website-visual`, in `acceptance-hosted`. True when `selected` holds it.
 * - `hermes`: `run-mobile-hermes-export`, in `acceptance-hosted`. True when `selected` holds it.
 * - The selected files no CI job runs (`LOCAL_FILES` in `acceptance-shards.mjs`) are named, with the commands that run
 *   them, in the step log, the summary and a warning annotation, so a person runs them locally before merge. They set
 *   no flag: a selection of them alone leaves `run` false.
 * - `parity`: `acceptance-parity`. False only when every changed file is in the skip set: a file of a workspace package
 *   outside create-gco-app's dependency closure, a Markdown file outside `tools/create-gco-app/`, or
 *   `.release-please-manifest.json`. Any other file runs it, an unlisted root file included.
 *
 * The changed files are what the pull request brings into `main`: the event's merge commit is checked out at depth 2,
 * its second parent must be the head sha, and the list is `git diff --no-renames --name-only HEAD^1 HEAD`. On `push`
 * nothing is diffed: `parity` is true, `run` and `visual` false, since the nightly covers `main`.
 *
 * A release-please pull request (`release-please--branches--main--components--<component>`) runs no acceptance work
 * at all, neither the suite nor parity, while it changes only its component's release files: the component's
 * `CHANGELOG.md`, `.release-please-manifest.json` and the `version` of the component's `package.json`, the component
 * mapped to its directory through the base's `.github/release-please-config.json` (owner 2026-12-05). The code it
 * releases passed its own pull request's CI and is on `main`, where a dispatched nightly runs the whole suite; a red
 * nightly does not hold the release PR. create-gco-app's release gate
 * reads only the release PR's `test` shard (cli.e2e) and expo-doctor canary, jobs outside this decision. Any other file
 * on that branch, such as a hand edit to a template, a records commit or a `version.ts`, and a component the config
 * does not name, make it an ordinary pull request under the path rule.
 *
 * The nightly (`devkit-acceptance-nightly.yml`, on a schedule and on dispatch) runs a full run unless a green nightly of
 * the checked-out sha already uploaded `acceptance-full-<tree>`: a run on a sha already proved green runs nothing. A
 * scheduled run first reads the repository's visibility from the API and runs nothing unless it is `public`, so the
 * schedule costs a private repository no heavy CI; a dispatch runs on any repository. `parity` is false there, since
 * the nightly has no parity job.
 *
 * Nothing falls back: a missing or wrong second parent, an empty list, another event, or a closure without
 * `tools/create-gco-app` or `tools/i18n-cli` throws, which fails the planner and so `Build & Test`.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { CATALOG_PATH, readCommittedScaffoldList, SCAFFOLD_LIST_PATH, selectFiles } from '../acceptance/selection.ts';
import { discoverDevkitPackages } from '../src/dev/devkit-packages.ts';
import { fleetFiles, HERMES_FILE, localFiles, localRunCommands, suiteFiles, VISUAL_FILE } from './acceptance-shards.mjs';

export const CREATE_GCO_APP = 'tools/create-gco-app';
/** The packages the closure must hold: the scaffolder, and the i18n CLI its scaffolds run. */
export const REQUIRED_IN_CLOSURE = [CREATE_GCO_APP, 'tools/i18n-cli'];
export const RELEASE_MANIFEST = '.release-please-manifest.json';
/**
 * The root lockfile. The harness links devkit packages into each scaffold (`useLocalDeps`), and their production
 * dependencies resolve from it, so a lockfile-only change (Renovate's lockfile maintenance) can break a scaffold.
 */
export const ROOT_LOCKFILE = 'pnpm-lock.yaml';
/** The head-ref prefix of every release-please pull request, one per component (`separate-pull-requests`). */
export const RELEASE_BRANCH_PREFIX = 'release-please--branches--main--components--';
export const CGA_RELEASE_BRANCH = `${RELEASE_BRANCH_PREFIX}create-gco-app`;
export const RELEASE_CONFIG = '.github/release-please-config.json';
export const NIGHTLY_WORKFLOW = '.github/workflows/devkit-acceptance-nightly.yml';
/** The files the release of the component in `dir` changes whole; its `package.json` may change only its `version`. */
export function releaseFiles(dir) {
  return [`${dir}/CHANGELOG.md`, RELEASE_MANIFEST];
}
const INTERNAL_SCOPE = '@galanov-and-co/';
/** The files that name the internal packages a scaffold installs: the scaffold's catalogs, and its manifests. */
const TEMPLATE_CATALOG = `${CREATE_GCO_APP}/dependencies/pnpm/pnpm-workspace.yaml`;
const TEMPLATES_DIR = `${CREATE_GCO_APP}/templates`;
/** A dependency key naming an internal package, as a manifest or a catalog line writes it. */
const INTERNAL_KEY = /^\s*['"]?(@galanov-and-co\/[a-z0-9-]+)['"]?\s*:/gm;

/** The artifact name a green full acceptance run uploads for the tree it tested. */
export function fullRunArtifactName(tree) {
  return `acceptance-full-${tree}`;
}

/** `git` in `cwd`, stdout trimmed; throws on a non-zero exit. */
export function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * The committed scaffold list at `rev`, parsed. Throws when it is absent at `rev` (`git ls-tree --full-tree` lists
 * nothing), when git fails (with git's error), or when it is not a scaffold list. `git show` reads it with no buffer
 * cap: the list grows with every scenario.
 */
export function scaffoldListAt(root, rev) {
  return readCommittedScaffoldList(rev, () => {
    if (git(root, ['ls-tree', '--full-tree', '--name-only', rev, '--', SCAFFOLD_LIST_PATH]) === '') return undefined;
    return execFileSync('git', ['show', `${rev}:${SCAFFOLD_LIST_PATH}`], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: Infinity,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  });
}

/** The catalog's text at `rev`, or `undefined` when it is absent there. Throws when git fails. */
export function catalogAt(root, rev) {
  if (git(root, ['ls-tree', '--full-tree', '--name-only', rev, '--', CATALOG_PATH]) === '') return undefined;
  return execFileSync('git', ['show', `${rev}:${CATALOG_PATH}`], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: Infinity,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** The names of the devkit packages the harness links into every build and run scaffold (`useLocalDeps`). */
export async function devkitPackageNames(root) {
  return (await discoverDevkitPackages(root)).map((pkg) => pkg.name);
}

/**
 * The files the pull request brings into `main`, from the checked-out merge commit. Throws unless `HEAD^2` exists and
 * is `headSha`, and on an empty list.
 */
export function changedFiles(cwd, headSha) {
  let second;
  try {
    second = git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^2']);
  } catch {
    throw new Error(
      'the checkout has no HEAD^2: check out the pull request merge commit at fetch-depth 2. ' +
        'A re-run reuses the same merge commit; push again to get a new one.',
    );
  }
  if (second !== headSha) {
    throw new Error(
      `the merge commit's second parent ${second} is not the pull request head ${headSha}. ` +
        'A re-run reuses the same merge commit; push again to get a new one.',
    );
  }
  const out = git(cwd, ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', 'HEAD^1', 'HEAD']);
  const files = out === '' ? [] : out.split('\n');
  if (files.length === 0) throw new Error('the merge commit changes no file');
  return files;
}

/**
 * Workspace package directories relative to `root` (`.` for the root importer), from `pnpm ls`. pnpm prints real
 * paths, so `root` is resolved too: a root reached through a symlink (macOS's `/var`) would otherwise relate as `../..`.
 */
export function pnpmPackageDirs(root, filterArgs) {
  const out = execFileSync('pnpm', [...filterArgs, 'ls', '--depth', '-1', '--json'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const real = realpathSync(root);
  return JSON.parse(out)
    .map((p) => path.relative(real, p.path).split(path.sep).join('/') || '.')
    .sort();
}

/** The workspace: every package directory, and create-gco-app's dependency closure, from the lockfile's graph. */
export function readWorkspace(root) {
  return {
    packages: pnpmPackageDirs(root, ['-r']),
    closure: pnpmPackageDirs(root, ['--filter', `${INTERNAL_SCOPE}create-gco-app...`]),
  };
}

/** The `@galanov-and-co/*` names a scaffold installs: the keys of the scaffold's catalogs and of every template manifest. */
export function templatePackageNames(root) {
  const sources = [path.join(root, TEMPLATE_CATALOG)];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (/^package\.json(\.eta)?$/.test(entry.name)) sources.push(abs);
    }
  };
  walk(path.join(root, TEMPLATES_DIR));
  const names = new Set();
  for (const file of sources) {
    for (const match of readFileSync(file, 'utf8').matchAll(INTERNAL_KEY)) names.add(match[1]);
  }
  if (names.size === 0) throw new Error(`no ${INTERNAL_SCOPE}* dependency in ${TEMPLATE_CATALOG} or the templates' manifests`);
  return [...names].sort();
}

/**
 * The package directories the templates link: a workspace package a scaffold installs, or one of its production
 * dependencies, wherever it lives. The acceptance suite links each through `link:`. A package no template names, such
 * as `packages/agent-pi` or `tools/media-lab`, is not linked, so its release does not run the suite.
 */
export function linkedPackageDirs(root) {
  const listing = execFileSync('pnpm', ['-r', 'ls', '--depth', '-1', '--json'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const inWorkspace = new Set(JSON.parse(listing).map((p) => p.name));
  const names = templatePackageNames(root).filter((name) => inWorkspace.has(name));
  if (names.length === 0) throw new Error('the templates install no workspace package: the template read is wrong');
  return pnpmPackageDirs(
    root,
    names.flatMap((name) => ['--filter-prod', `${name}...`]),
  );
}

/** The deepest workspace package directory holding `file`, or `.` for a root file. */
function owningPackage(file, packages) {
  let best = '.';
  for (const dir of packages) {
    if (dir !== '.' && file.startsWith(`${dir}/`) && dir.length > best.length) best = dir;
  }
  return best;
}

/**
 * One file's class: whether it is in the parity skip set, and whether it sets `run`. `workspace` holds `packages`,
 * `closure` and `linked`, each a list of package directories.
 */
export function classify(file, workspace) {
  const linkedDir = workspace.linked.find((dir) => file.startsWith(`${dir}/`));
  const runReason = file.startsWith(`${CREATE_GCO_APP}/`)
    ? 'create-gco-app'
    : linkedDir !== undefined && (!file.endsWith('.md') || file.startsWith(`${linkedDir}/src/`))
      ? 'a package the templates link'
      : file === ROOT_LOCKFILE
        ? 'the root lockfile'
        : /^\.github\/workflows\/gco-[^/]*\.yml$/.test(file)
          ? 'a reusable workflow'
          : file.startsWith('.github/actions/')
            ? 'a composite action'
            : undefined;
  const owner = owningPackage(file, workspace.packages);
  const skipReason =
    file === RELEASE_MANIFEST
      ? 'the release manifest'
      : file.endsWith('.md') && !file.startsWith(`${CREATE_GCO_APP}/`)
        ? 'Markdown outside create-gco-app'
        : owner !== '.' && !workspace.closure.includes(owner)
          ? `${owner}, outside create-gco-app's closure`
          : undefined;
  return { file, run: runReason !== undefined, runReason, skip: skipReason !== undefined, skipReason };
}

/** True when `file` is a JSON object at both `HEAD^1` and `HEAD` and only its `version` differs. */
function versionOnlyChange(root, file) {
  let before;
  let after;
  try {
    before = JSON.parse(git(root, ['show', `HEAD^1:${file}`]));
    after = JSON.parse(git(root, ['show', `HEAD:${file}`]));
  } catch {
    return false;
  }
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(before) || !isObject(after)) return false;
  const { version: _before, ...restBefore } = before;
  const { version: _after, ...restAfter } = after;
  return isDeepStrictEqual(restBefore, restAfter);
}

/**
 * The changed files that are not the release's own, for the component in `dir`: anything but `releaseFiles(dir)` and
 * a change to `<dir>/package.json` confined to `version`. Reads both sides of the checked-out merge commit.
 */
export function nonReleaseFiles(root, files, dir) {
  const own = releaseFiles(dir);
  return files.filter((file) => {
    if (own.includes(file)) return false;
    if (file === `${dir}/package.json`) return !versionOnlyChange(root, file);
    return true;
  });
}

/**
 * The component a release-please head ref releases and its directory, read from the base's (`HEAD^1`) release-please
 * config; `undefined` for any other ref, and for a component the config does not name. Throws when the config cannot
 * be read or parsed, so a release branch never falls back to a guess.
 */
export function releaseComponent(root, headRef) {
  if (typeof headRef !== 'string' || !headRef.startsWith(RELEASE_BRANCH_PREFIX)) return undefined;
  const component = headRef.slice(RELEASE_BRANCH_PREFIX.length);
  const config = JSON.parse(git(root, ['show', `HEAD^1:${RELEASE_CONFIG}`]));
  const entry = Object.entries(config.packages ?? {}).find(([, value]) => value?.component === component);
  return entry === undefined ? undefined : { component, dir: entry[0] };
}

/** Throws unless the closure holds every package in `REQUIRED_IN_CLOSURE`. */
export function checkClosure(closure) {
  const missing = REQUIRED_IN_CLOSURE.filter((dir) => !closure.includes(dir));
  if (missing.length > 0) {
    throw new Error(`create-gco-app's closure lacks ${missing.join(', ')}: the pnpm query or the graph is wrong`);
  }
}

/**
 * Whether a green full run tested `tree`: an unexpired `acceptance-full-<tree>` artifact whose run succeeded. `ghApi`
 * takes an API path and returns parsed JSON, throwing on an API error. `only` narrows the runs that count to one
 * workflow file (`workflowPath`) and one commit (`headSha`).
 */
export function greenFullRunExists(tree, ghApi, repository, only = {}) {
  const name = fullRunArtifactName(tree);
  const listing = ghApi(`repos/${repository}/actions/artifacts?name=${encodeURIComponent(name)}&per_page=100`);
  for (const artifact of listing.artifacts ?? []) {
    if (artifact.expired || artifact.name !== name) continue;
    const runId = artifact.workflow_run?.id;
    if (runId === undefined) continue;
    const run = ghApi(`repos/${repository}/actions/runs/${runId}`);
    if (only.workflowPath !== undefined && run.path !== only.workflowPath) continue;
    if (only.headSha !== undefined && run.head_sha !== only.headSha) continue;
    if (run.conclusion === 'success') return { runId, url: run.html_url };
  }
  return undefined;
}

/**
 * `GET <GITHUB_API_URL>/<path>` with `GH_TOKEN`, parsed (`https://api.github.com` when the runner sets no URL). A child `node` runs the request so the lookup stays
 * synchronous and needs no `gh` binary, which the fleet image lacks. Throws on a missing token, a non-2xx status or
 * a network error, so a failed lookup is never read as "no run".
 */
export function githubApi(apiPath, env = process.env) {
  if (!env.GH_TOKEN) throw new Error('GH_TOKEN is not set: the nightly lookup needs the job token');
  const script = `
    const res = await fetch(process.argv[2] + '/' + process.argv[1], {
      headers: { authorization: 'Bearer ' + process.env.GH_TOKEN, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    });
    const body = await res.text();
    if (!res.ok) { process.stderr.write('HTTP ' + res.status + ' ' + body.slice(0, 300)); process.exit(1); }
    process.stdout.write(body);`;
  let out;
  try {
    out = execFileSync(process.execPath, ['--input-type=module', '-e', script, apiPath, env.GITHUB_API_URL ?? 'https://api.github.com'], {
      encoding: 'utf8',
      env: { PATH: env.PATH ?? '', GH_TOKEN: env.GH_TOKEN },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new Error(`GitHub API ${apiPath} failed: ${String(err.stderr ?? err.message).trim()}`);
  }
  return JSON.parse(out);
}

/**
 * The decision for one event. `env` carries `GITHUB_EVENT_NAME`, on `pull_request` `PR_HEAD_SHA`, `PR_HEAD_REF` and
 * `GITHUB_REPOSITORY`, and on the nightly's events `GITHUB_REPOSITORY`; `deps` supplies the workspace reader and the API, so tests run without pnpm or the network,
 * and the linked set (`devkitPackages`, from `devkitPackageNames`): without it a catalog change selects everything.
 */
export function decide(root, env, deps = {}) {
  const event = env.GITHUB_EVENT_NAME;
  const suite = deps.suiteFiles ?? (() => suiteFiles());
  if (event === 'push') {
    return {
      event,
      ...flagsFor([]),
      parity: true,
      files: [],
      closure: [],
      linked: [],
      selection: undefined,
      reason: 'push: the nightly covers main',
    };
  }
  if (event === 'schedule' || event === 'workflow_dispatch') {
    const ghApi = deps.ghApi ?? ((apiPath) => githubApi(apiPath, env));
    if (event === 'schedule') {
      const visibility = ghApi(`repos/${env.GITHUB_REPOSITORY}`)?.visibility;
      if (visibility !== 'public') {
        return {
          event,
          ...flagsFor([]),
          parity: false,
          files: [],
          closure: [],
          linked: [],
          selection: undefined,
          reason: `schedule: ${env.GITHUB_REPOSITORY} is ${String(visibility)}, not public: a scheduled run runs nothing`,
        };
      }
    }
    const sha = git(root, ['rev-parse', 'HEAD']);
    const tree = git(root, ['rev-parse', 'HEAD^{tree}']);
    const found = greenFullRunExists(tree, ghApi, env.GITHUB_REPOSITORY, { workflowPath: NIGHTLY_WORKFLOW, headSha: sha });
    const reason = found
      ? `nightly: run ${found.runId} already ran the suite green on ${sha}`
      : `nightly: no green nightly of ${sha}`;
    return {
      event,
      ...flagsFor(found === undefined ? suite() : []),
      parity: false,
      files: [],
      closure: [],
      linked: [],
      selection: undefined,
      reason,
    };
  }
  if (event !== 'pull_request') throw new Error(`no rule for a ${JSON.stringify(event)} event`);
  const headSha = env.PR_HEAD_SHA;
  if (!headSha) throw new Error('PR_HEAD_SHA is not set');

  const workspace = (deps.readWorkspace ?? readWorkspace)(root);
  checkClosure(workspace.closure);
  const linked = (deps.linkedPackageDirs ?? linkedPackageDirs)(root);
  const files = changedFiles(root, headSha).map((file) => classify(file, { ...workspace, linked }));
  const parity = files.some((f) => !f.skip);

  const run = files.some((f) => f.run);
  let reason = run ? 'a changed file sets run' : 'no changed file sets run';
  const release = releaseComponent(root, env.PR_HEAD_REF);
  if (release !== undefined) {
    const extra = nonReleaseFiles(root, files.map((f) => f.file), release.dir);
    if (extra.length === 0) {
      return {
        event,
        ...flagsFor([]),
        parity: false,
        files,
        closure: workspace.closure,
        linked,
        selection: undefined,
        reason: `${release.component} release: only its release files changed, and the code it releases passed CI on its own pull request`,
      };
    }
    reason = `${release.component} release branch, but it changes more than a release (${extra.join(', ')}): ${reason}`;
  }
  // A file in the parity skip set that sets no run (Markdown outside the package, a package outside the closure the
  // templates do not link) never reaches the map: it matches no rule, so it would select everything. A skip-set file
  // that sets run, such as a linked package outside the closure, still does.
  const selection = run
    ? selectFiles(files.filter((f) => f.run || !f.skip).map((f) => f.file), {
        suite: suite(),
        lists: () => ({ base: scaffoldListAt(root, 'HEAD^1'), head: scaffoldListAt(root, 'HEAD') }),
        catalogs: () => {
          if (deps.devkitPackages === undefined) throw new Error('no linked set was read');
          return { base: catalogAt(root, 'HEAD^1'), head: catalogAt(root, 'HEAD'), linked: deps.devkitPackages };
        },
      })
    : undefined;
  return { event, ...flagsFor(selection?.files ?? []), parity, files, closure: workspace.closure, linked, selection, reason };
}

/**
 * The job flags of a selection: `run` when it holds a file the fleet runs, `visual` and `hermes` when it holds their
 * hosted file, `selected` the files themselves, and `local` the selected files no CI job runs, which a person runs
 * locally (`LOCAL_FILES` in `acceptance-shards.mjs`).
 */
export function flagsFor(selected) {
  return {
    run: fleetFiles(selected).length > 0,
    visual: selected.includes(VISUAL_FILE),
    hermes: selected.includes(HERMES_FILE),
    selected: [...selected],
    local: localFiles(selected),
  };
}

/**
 * The lines that name the selected files no CI job runs, and the commands that run them locally; none when the
 * selection holds none.
 */
export function localLines(decision) {
  if (decision.local.length === 0) return [];
  return [
    `run locally, no CI job runs them (${decision.local.length}): ${decision.local.join(' ')}`,
    ...localRunCommands(decision.local).map((command) => `  ${command}`),
  ];
}

/**
 * A warning annotation naming the selected files no CI job runs, so the run's page shows them; empty when there are
 * none. A warning fails no job.
 */
export function localAnnotation(decision) {
  if (decision.local.length === 0) return '';
  const commands = localRunCommands(decision.local).join('; ');
  return `::warning title=Acceptance files to run locally::No CI job runs ${decision.local.join(' ')}. Run them locally before merge: ${commands}\n`;
}

/** What one path's match selects, in words. */
function selectsText(m) {
  if (m.selects === 'all') return 'everything';
  if (m.selects === 'output') return 'by the scaffold output';
  if (m.selects === 'catalog') return 'by the catalog keys';
  return m.selects.length === 0 ? 'nothing' : String(m.selects.length);
}

/** A changed catalog key's class. */
function keyClass(k) {
  return k.linked ? 'first-party linked' : 'other';
}

/** An emitted path's class. */
function emittedClass(e) {
  return e.leaf ? 'root leaf file: the cross-cutting set' : 'everything';
}

/** The step summary: the closure, each file's class and the decision. */
export function summary(decision) {
  const lines = [
    '### Acceptance changes',
    '',
    `run: ${decision.run}, visual: ${decision.visual}, hermes: ${decision.hermes}, parity: ${decision.parity} (${decision.reason})`,
    '',
    `selected (${decision.selected.length}): ${decision.selected.join(' ') || 'none'}`,
    '',
  ];
  if (decision.local.length > 0) {
    lines.push(
      `run locally, no CI job runs them (${decision.local.length}): ${decision.local.join(' ')}`,
      '',
      '```bash',
      ...localRunCommands(decision.local),
      '```',
      '',
    );
  }
  if (decision.closure.length > 0) lines.push(`create-gco-app's closure: ${decision.closure.join(', ')}`, '');
  if (decision.linked.length > 0) lines.push(`linked packages: ${decision.linked.join(', ')}`, '');
  if (decision.files.length > 0) {
    lines.push('| File | Sets run | Parity skip set |', '|---|---|---|');
    for (const f of decision.files) {
      lines.push(`| \`${f.file}\` | ${f.runReason ?? 'no'} | ${f.skipReason ?? 'no'} |`);
    }
  }
  if (decision.selection !== undefined) {
    lines.push('', '| File | Selection rule | Selects |', '|---|---|---|');
    for (const m of decision.selection.matches) {
      lines.push(`| \`${m.path}\` | ${m.match === undefined ? m.reason : `\`${m.match}\`: ${m.reason}`} | ${selectsText(m)} |`);
    }
    const output = decision.selection.output;
    if (output !== undefined) {
      lines.push('', `Scaffold output: ${output.reason}`);
      if (output.emitted.length > 0) lines.push('', '| Emitted path | Class |', '|---|---|');
      for (const e of output.emitted) lines.push(`| \`${e.path}\` | ${emittedClass(e)} |`);
    }
    const catalog = decision.selection.catalog;
    if (catalog !== undefined) {
      lines.push('', `Catalog: ${catalog.reason}`);
      if (catalog.keys.length > 0) lines.push('', '| Catalog key | Catalog | Class |', '|---|---|---|');
      for (const k of catalog.keys) lines.push(`| \`${k.key}\` | ${k.catalog} | ${keyClass(k)} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The step log: the same facts as the summary in plain lines, one per file. The REST API returns no step summary, so
 * this is what a run's record keeps.
 */
export function stepLog(decision) {
  const lines = [
    `run: ${decision.run}, visual: ${decision.visual}, hermes: ${decision.hermes}, parity: ${decision.parity} (${decision.reason})`,
    `selected (${decision.selected.length}): ${decision.selected.join(' ') || 'none'}`,
    ...localLines(decision),
  ];
  if (decision.closure.length > 0) lines.push(`create-gco-app's closure: ${decision.closure.join(', ')}`);
  if (decision.linked.length > 0) lines.push(`linked packages: ${decision.linked.join(', ')}`);
  for (const f of decision.files) {
    const run = f.runReason === undefined ? 'no run' : `run (${f.runReason})`;
    const parity = f.skipReason === undefined ? 'parity' : `parity skip (${f.skipReason})`;
    lines.push(`${f.file}: ${run}, ${parity}`);
  }
  for (const m of decision.selection?.matches ?? []) {
    lines.push(`${m.path}: selection ${m.match === undefined ? m.reason : `${m.match}: ${m.reason}`}, selects ${selectsText(m)}`);
  }
  const output = decision.selection?.output;
  if (output !== undefined) {
    lines.push(`scaffold output: ${output.reason}`);
    for (const e of output.emitted) lines.push(`emitted ${e.path}: ${emittedClass(e)}`);
  }
  const catalog = decision.selection?.catalog;
  if (catalog !== undefined) {
    lines.push(`catalog: ${catalog.reason}`);
    for (const k of catalog.keys) lines.push(`catalog key ${k.key} (${k.catalog}): ${keyClass(k)}`);
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const root = git(process.cwd(), ['rev-parse', '--show-toplevel']);
    const decision = decide(root, process.env, { devkitPackages: await devkitPackageNames(root) });
    const out =
      `run=${decision.run}\nvisual=${decision.visual}\nhermes=${decision.hermes}\nparity=${decision.parity}\n` +
      `selected=${decision.selected.join(' ')}\n`;
    process.stdout.write(out);
    process.stdout.write(stepLog(decision));
    process.stdout.write(localAnnotation(decision));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, out);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(decision));
  } catch (err) {
    process.stderr.write(`::error title=Acceptance changes::${err.message}\n`);
    process.exit(1);
  }
}
