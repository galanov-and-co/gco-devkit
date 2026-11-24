#!/usr/bin/env node
/**
 * The acceptance records of a Renovate branch: which ones may change, and the push of the bot's commit that changes
 * them.
 *
 *   node tools/create-gco-app/scripts/renovate-records.mjs changed
 *   node tools/create-gco-app/scripts/renovate-records.mjs check --sources
 *   node tools/create-gco-app/scripts/renovate-records.mjs check --diff <records.diff>
 *   node tools/create-gco-app/scripts/renovate-records.mjs push [--dry-run]
 *
 * Run from the repository root. Every input is an environment variable: `HEAD_SHA` (the Renovate commit), and for
 * `push` also `HEAD_BRANCH` and `TREE`; `RECORDS_READ_TOKEN` and `RECORDS_PUSH_TOKEN` are the two credentials;
 * `GITHUB_OUTPUT` and `RUNNER_TEMP` are the runner's own.
 *
 * WHY TWO WORKFLOWS USE IT. A Renovate branch is untrusted code: installing it runs the bumped packages' install
 * scripts, and writing the records loads them again. `devkit-renovate-records.yml` runs that code with no secret and
 * uploads the records' `git diff`; `devkit-renovate-records-push.yml`, which GitHub always runs from `main`'s file,
 * reads that diff as data and decides here, with `main`'s copy of this script, what may be pushed. The write job's own
 * verdict decides nothing.
 *
 * - `changed`: the write side's early exit. Writes `mapped=true|false` to `$GITHUB_OUTPUT`: whether the branch changed
 *   a source the map below lists, against its merge base with `origin/main`.
 * - `check --sources`: the same answer for the push side, which first fetches `HEAD_SHA` when the checkout lacks it,
 *   with the read token.
 * - `check --diff <file>`: the decision. It approves only a diff that changes hashes of existing `scaffold-list.json`
 *   items whose generated name the map pairs with a source the branch changed, and writes the approved tree to
 *   `$GITHUB_OUTPUT` as `tree`. Any other outcome writes no `tree`.
 * - `push`: re-checks `TREE` against `HEAD_SHA` with the same comparison, commits it as the records bot on top of
 *   `HEAD_SHA` and pushes it with a lease on `HEAD_SHA`, so a branch Renovate moved or deleted since is never
 *   overwritten. `--dry-run` runs all of it with `git push --dry-run`.
 *
 * A refusal or a failure exits 1; a branch that moved or was deleted before the push is a race, not a failure, and
 * exits 0 with a notice.
 *
 * GIT SAFETY. Node built-ins only and plain JavaScript, so the hosted runner's own Node runs it with no install. Every
 * git command runs through `execFileSync` with an argument list, never a shell, and always as `git <subcommand> ...`
 * with no option before the subcommand. The branch's tree is read into a temporary index under `$RUNNER_TEMP`
 * (`GIT_INDEX_FILE`, set on every call that reads or writes an index), never into a working tree.
 *
 * CREDENTIALS. Each token reaches only the git process that needs it: the read token the `fetch` of a missing
 * `HEAD_SHA` and the `ls-remote` after a failed push, the push token the `push` alone. It goes in that one call's
 * environment as an `http.https://github.com/.extraheader` through `GIT_CONFIG_COUNT`, beside an empty
 * `credential.helper` (no stored credential or system helper answers in its place) and `GIT_TERMINAL_PROMPT=0` (a
 * refused header fails at once instead of waiting at a prompt). Never in an argument list or in `.git/config`. Every
 * child's environment is built from this process's own with both token variables, every inherited `GIT_CONFIG_COUNT`
 * pair and `GIT_CONFIG_PARAMETERS` removed.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The file whose hashes the records workflows rewrite, from the repository root. */
export const SCAFFOLD_LIST = 'tools/create-gco-app/acceptance/inventory/scaffold-list.json';

/** The records bot: the GitHub App's bot user. Renovate's own author differs, and `renovate.json` ignores this one. */
export const BOT_NAME = 'galanov-and-co-bot[bot]';
export const BOT_EMAIL = '329586839+galanov-and-co-bot[bot]@users.noreply.github.com';

export const READ_TOKEN_VAR = 'RECORDS_READ_TOKEN';
export const PUSH_TOKEN_VAR = 'RECORDS_PUSH_TOKEN';

/** The host whose requests carry the token header. */
const GITHUB_URL = 'https://github.com/';

export const COMMIT_MESSAGE = 'test(create-gco-app): rewrite the acceptance records';

const CGA = 'tools/create-gco-app';

/**
 * Every create-gco-app file a Renovate manager tracks that a scaffold renders from, with the generated names it renders
 * into, by rendered name: an item of `scaffold-list.json` matches a name when its path is that name or ends with
 * `/<name>`. A row lists every name its source renders into. `renovate-records.unit.test.ts` holds it complete against
 * the managers' patterns, naming the tracked files no scaffold renders from, and the templates that read each source.
 */
export const RECORDS_MAP = Object.freeze([
  // The npm manager reads the pnpm catalogs; `templates/root/pnpm-workspace.yaml.eta` renders them.
  { source: `${CGA}/dependencies/pnpm/pnpm-workspace.yaml`, generated: ['pnpm-workspace.yaml'] },
  // The gomod manager. `go.mod.eta` and `.golangci.yml.eta` both read its `go` line.
  { source: `${CGA}/dependencies/go/go.mod`, generated: ['go.mod', '.golangci.yml'] },
  // The preset's regex managers: the scanner images in the root scripts, `vrt-runner` in the website's.
  { source: `${CGA}/templates/root/package.json.eta`, generated: ['package.json'] },
  { source: `${CGA}/templates/components/website/package.json.eta`, generated: ['package.json'] },
  // The preset's corepack manager; the Node `Dockerfile.eta` templates read `corepackVersion`.
  { source: `${CGA}/src/dependencies/toolchain.ts`, generated: ['Dockerfile'] },
  // The dockerfile manager: its default pattern matches `Dockerfile.eta`.
  { source: `${CGA}/templates/components/go/Dockerfile.eta`, generated: ['Dockerfile'] },
  { source: `${CGA}/templates/components/website/Dockerfile.eta`, generated: ['Dockerfile'] },
  { source: `${CGA}/templates/components/worker/base/Dockerfile.eta`, generated: ['Dockerfile'] },
  { source: `${CGA}/templates/databases/d1/Dockerfile.eta`, generated: ['Dockerfile'] },
  { source: `${CGA}/templates/databases/postgres/Dockerfile.eta`, generated: ['Dockerfile'] },
  // The github-actions manager and the preset's `renovate-version` manager: the plain (not `.eta`) workflow templates.
  ...['check-overrides', 'cleanup-storage', 'issue-reference', 'renovate', 'renovate-config'].map((name) => ({
    source: `${CGA}/templates/.github/workflows/common/${name}.yml`,
    generated: [`.github/workflows/${name}.yml`],
  })),
]);

/** A refusal: the inputs are not what may be pushed. */
class Refusal extends Error {}

/** A git command that failed; its message carries git's stderr. */
class GitFailure extends Error {}

const SHA = /^[0-9a-f]{40}$/;

function requireSha(name) {
  const value = process.env[name] ?? '';
  if (!SHA.test(value)) throw new Refusal(`${name} is not a 40-hex object id: '${value}'`);
  return value;
}

/** A `renovate/` branch name git accepts as a ref and a refspec cannot misread. */
function requireBranch() {
  const value = process.env['HEAD_BRANCH'] ?? '';
  const valid =
    value.startsWith('renovate/') &&
    /^[A-Za-z0-9._/-]+$/.test(value) &&
    !value.includes('..') &&
    !value.includes('//') &&
    !value.endsWith('/') &&
    !value.endsWith('.lock') &&
    !value.split('/').some((part) => part.startsWith('.'));
  if (!valid) throw new Refusal(`HEAD_BRANCH is not a renovate/ branch name: '${value}'`);
  return value;
}

/** This process's environment without either token or any inherited git configuration pair. */
export function childEnv(source = process.env) {
  const env = { ...source };
  for (const name of Object.keys(env)) {
    if (
      name === READ_TOKEN_VAR ||
      name === PUSH_TOKEN_VAR ||
      name === 'GIT_CONFIG_COUNT' ||
      name === 'GIT_CONFIG_PARAMETERS' ||
      /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(name)
    ) {
      delete env[name];
    }
  }
  return env;
}

const masked = new Set();

/** The environment of the one call that carries `token`. */
function tokenEnv(variable) {
  const token = process.env[variable] ?? '';
  if (token === '') throw new Refusal(`${variable} is not set`);
  const encoded = Buffer.from(`x-access-token:${token}`).toString('base64');
  if (process.env['GITHUB_ACTIONS'] === 'true' && !masked.has(encoded)) {
    // Actions masks the token, not its base64 form. Anywhere else this line would print the credential.
    process.stdout.write(`::add-mask::${encoded}\n`);
    masked.add(encoded);
  }
  return {
    ...childEnv(),
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: `http.${GITHUB_URL}.extraheader`,
    GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${encoded}`,
    GIT_TERMINAL_PROMPT: '0',
  };
}

/** The temporary index the branch's tree is read into. */
function indexFile() {
  const temp = process.env['RUNNER_TEMP'] ?? '';
  if (temp === '') throw new Refusal('RUNNER_TEMP is not set');
  return path.join(temp, 'renovate-records.index');
}

function indexEnv() {
  return { ...childEnv(), GIT_INDEX_FILE: indexFile() };
}

/** Runs `git <args>`, never through a shell; a failure throws with git's stderr. */
function git(args, env = childEnv()) {
  try {
    return execFileSync('git', args, {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = String(error.stderr ?? '').trim();
    throw new GitFailure(`git ${args[0]} failed (exit ${error.status ?? 'unknown'}): ${stderr || error.message}`);
  }
}

function output(name, value) {
  const file = process.env['GITHUB_OUTPUT'] ?? '';
  if (file === '') throw new Refusal('GITHUB_OUTPUT is not set');
  appendFileSync(file, `${name}=${value}\n`);
}

function notice(message) {
  process.stdout.write(`::notice title=Renovate records::${message}\n`);
}

/** The merge base of `head` with `origin/main`, refused in a shallow repository or when git finds none. */
export function mergeBase(head) {
  const shallow = git(['rev-parse', '--is-shallow-repository']).trim();
  if (shallow !== 'false') {
    throw new Refusal(
      `no merge base of origin/main and ${head}: the repository is shallow, so a base outside its history would not be found`,
    );
  }
  let base;
  try {
    base = git(['merge-base', 'origin/main', head]).trim();
  } catch (error) {
    throw new Refusal(`no merge base of origin/main and ${head}: ${error.message}`);
  }
  if (!SHA.test(base)) throw new Refusal(`no merge base of origin/main and ${head}: git printed '${base}'`);
  return base;
}

/** The map's rows whose source `head` changed against `base`. */
function changedRows(base, head) {
  const changed = new Set(
    git(['diff', '--no-renames', '--name-only', base, head])
      .split('\n')
      .filter((line) => line !== ''),
  );
  return RECORDS_MAP.filter((row) => changed.has(row.source));
}

/** The merge base, the changed rows and the names they allow, printed. */
function sources(head) {
  const base = mergeBase(head);
  const rows = changedRows(base, head);
  console.log(`Merge base of origin/main and ${head}: ${base}`);
  for (const row of rows) console.log(`Changed source: ${row.source} -> ${row.generated.join(', ')}`);
  return { base, rows, names: new Set(rows.flatMap((row) => row.generated)) };
}

export function nameAllowed(itemPath, names) {
  for (const name of names) if (itemPath === name || itemPath.endsWith(`/${name}`)) return true;
  return false;
}

const ITEM = /^(\s*)"(.+) ([0-7]{6}) ([0-9a-f]{64})"(,?)$/;

/**
 * The line comparison `check` and `push` share: the scaffold list at `head` and the proposed one have the same lines
 * but for hashes of existing items whose generated name `names` allows. Returns each refused line.
 */
export function recordProblems(before, after, names) {
  const old = before.split('\n');
  const proposed = after.split('\n');
  if (old.length !== proposed.length) {
    return [`the scaffold list has ${proposed.length} lines, ${old.length} at the head commit: an item was added or removed`];
  }
  const problems = [];
  let changed = 0;
  for (let i = 0; i < old.length; i++) {
    if (old[i] === proposed[i]) continue;
    changed++;
    const a = ITEM.exec(old[i]);
    const b = ITEM.exec(proposed[i]);
    const line = `line ${i + 1}: '${old[i].trim()}' -> '${proposed[i].trim()}'`;
    if (!a || !b) problems.push(`${line}: not a scaffold-list item`);
    else if (a[1] !== b[1] || a[5] !== b[5]) problems.push(`${line}: more than the hash changed`);
    else if (a[2] !== b[2]) problems.push(`${line}: the path changed`);
    else if (a[3] !== b[3]) problems.push(`${line}: the mode changed`);
    else if (!nameAllowed(a[2], names)) {
      problems.push(`${line}: no source the branch changed renders ${a[2]}`);
    }
  }
  if (changed === 0) problems.push('no item of the scaffold list changed');
  return problems;
}

const RAW_LINE = new RegExp(`^:100644 100644 ([0-9a-f]{40}) ([0-9a-f]{40}) M\\t${SCAFFOLD_LIST.replaceAll('.', '\\.')}$`);

/** One raw diff line for the scaffold list alone, a content change at mode 100644, then the line comparison. */
function verifyRaw(raw, names) {
  const lines = raw.split('\n').filter((line) => line !== '');
  if (lines.length !== 1) {
    throw new Refusal(`the change must be the scaffold list's content alone; git lists:\n${lines.join('\n')}`);
  }
  const match = RAW_LINE.exec(lines[0]);
  if (!match) throw new Refusal(`the change must be the scaffold list's content at mode 100644; git lists: ${lines[0]}`);
  const before = git(['cat-file', 'blob', match[1]]);
  const after = git(['cat-file', 'blob', match[2]]);
  const problems = recordProblems(before, after, names);
  if (problems.length > 0) throw new Refusal(`refused:\n${problems.join('\n')}`);
}

/** `HEAD_SHA` when the checkout lacks it: fetched with the read token. */
function ensureCommit(head) {
  try {
    git(['cat-file', '-e', `${head}^{commit}`]);
    return;
  } catch {
    // Not present: fetch it below.
  }
  console.log(`${head} is not in the checkout; fetching it`);
  git(['fetch', '--no-tags', 'origin', head], tokenEnv(READ_TOKEN_VAR));
}

function changed() {
  const head = requireSha('HEAD_SHA');
  const { rows } = sources(head);
  output('mapped', rows.length > 0 ? 'true' : 'false');
  if (rows.length === 0) notice(`${head} changes no source of the acceptance records`);
}

function check(args) {
  const diff = args[0] === '--diff' && args.length === 2 ? args[1] : undefined;
  if (!(args.length === 1 && args[0] === '--sources') && diff === undefined) {
    throw new Refusal('usage: renovate-records.mjs check --sources | --diff <file>');
  }
  const head = requireSha('HEAD_SHA');
  ensureCommit(head);
  const { rows, names } = sources(head);
  output('mapped', rows.length > 0 ? 'true' : 'false');
  if (rows.length === 0) {
    notice(`${head} changes no source of the acceptance records; nothing to write`);
    return;
  }
  if (diff === undefined) return;

  const patch = readFileSync(diff, 'utf8');
  if (patch.trim() === '') {
    notice(`the write run left the acceptance records of ${head} unchanged; nothing to write`);
    return;
  }
  git(['read-tree', head], indexEnv());
  const files = git(['apply', '--cached', '--numstat', diff], indexEnv())
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.split('\t').slice(2).join('\t'));
  if (files.length !== 1 || files[0] !== SCAFFOLD_LIST) {
    throw new Refusal(`the diff must change ${SCAFFOLD_LIST} alone; it changes:\n${files.join('\n')}`);
  }
  git(['apply', '--cached', diff], indexEnv());
  verifyRaw(git(['diff', '--cached', '--raw', '--no-abbrev', head], indexEnv()), names);
  const tree = git(['write-tree'], indexEnv()).trim();
  if (!SHA.test(tree)) throw new Refusal(`git write-tree printed '${tree}'`);
  output('tree', tree);
  console.log(`Approved: tree ${tree} on ${head}`);
}

function push(args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--dry-run')) {
    throw new Refusal('usage: renovate-records.mjs push [--dry-run]');
  }
  const dryRun = args.length === 1;
  const head = requireSha('HEAD_SHA');
  const tree = requireSha('TREE');
  const branch = requireBranch();
  const { rows, names } = sources(head);
  if (rows.length === 0) throw new Refusal(`${head} changes no source of the acceptance records`);
  verifyRaw(git(['diff-tree', '-r', '--no-abbrev', head, tree]), names);

  const commit = git(['commit-tree', tree, '-p', head, '-m', COMMIT_MESSAGE], {
    ...childEnv(),
    GIT_AUTHOR_NAME: BOT_NAME,
    GIT_AUTHOR_EMAIL: BOT_EMAIL,
    GIT_COMMITTER_NAME: BOT_NAME,
    GIT_COMMITTER_EMAIL: BOT_EMAIL,
  }).trim();
  if (!SHA.test(commit)) throw new Refusal(`git commit-tree printed '${commit}'`);

  const ref = `refs/heads/${branch}`;
  const pushArgs = [
    'push',
    ...(dryRun ? ['--dry-run'] : []),
    `--force-with-lease=${ref}:${head}`,
    'origin',
    `${commit}:${ref}`,
  ];
  try {
    process.stdout.write(git(pushArgs, tokenEnv(PUSH_TOKEN_VAR)));
    console.log(`${dryRun ? 'Dry run: would push' : 'Pushed'} ${commit} (tree ${tree}) onto ${branch} at ${head}`);
    return;
  } catch (error) {
    if (!(error instanceof GitFailure)) throw error;
    rereadAfterFailedPush(error, ref, head);
  }
}

/**
 * A failed push is a race when the branch no longer points at `head`, and a failure otherwise. Decided by reading the
 * branch once more, never from git's message or exit code: a lease rejection exits as a ruleset rejection does.
 */
function rereadAfterFailedPush(pushError, ref, head) {
  let listing;
  try {
    listing = git(['ls-remote', 'origin', ref], tokenEnv(READ_TOKEN_VAR));
  } catch (error) {
    throw new GitFailure(`${pushError.message}\nand reading the branch back failed: ${error.message}`);
  }
  // `ls-remote` matches its pattern against a ref's tail, so only the line naming exactly this ref counts.
  const line = listing
    .split('\n')
    .map((entry) => entry.split('\t'))
    .find((fields) => fields.length === 2 && fields[1] === ref);
  if (line === undefined) {
    notice(`${ref} was deleted after ${head} was written; nothing pushed`);
    return;
  }
  if (line[0] !== head) {
    notice(`${ref} moved from ${head} to ${line[0]} after the write run; nothing pushed, the newer run writes its records`);
    return;
  }
  throw pushError;
}

export function main(argv) {
  const [command, ...args] = argv;
  try {
    if (command === 'changed' && args.length === 0) changed();
    else if (command === 'check') check(args);
    else if (command === 'push') push(args);
    else throw new Refusal('usage: renovate-records.mjs changed | check --sources | check --diff <file> | push [--dry-run]');
    return 0;
  } catch (error) {
    if (!(error instanceof Refusal) && !(error instanceof GitFailure)) throw error;
    const title = error instanceof Refusal ? 'Renovate records refused' : 'Renovate records failed';
    process.stderr.write(`${error.message}\n`);
    process.stdout.write(`::error title=${title}::${error.message.split('\n')[0]}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
