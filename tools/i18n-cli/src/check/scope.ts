/**
 * The scope-shrink class (decisions.md PD-11, PD-43): a language that left a component's shipped or indexed set since
 * `--base`, compared through the resolved-sets file `sync` commits, so the base's registry never needs installing. A
 * removal passes when the installed registry excludes the language, or when a commit in `base..HEAD`, or the message
 * being written (`--message-file`, lefthook's `commit-msg`), carries an `i18n-scope: <reason>` trailer. The range is
 * read only from complete history: unless the message carries a trailer, a shallow checkout's edge reachable from the
 * base or from HEAD is refused.
 *
 * A base that names a remote's branch has no commit to compare with in a repository that has no remote at all (a
 * scaffold not yet pushed), or when the remote answers that it has no such branch (a remote added, nothing pushed
 * yet). There is no published baseline to compare with, so scope shrink passes with a notice on stderr. A remote that
 * does not answer is still a refusal: a network failure must not pass a pull request.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { isExcluded } from '@galanov-and-co/i18n/registry';

import type { Problem } from '../problem.js';
import { SETS_FILE, SPEC_FILE } from '../product.js';

export const SCOPE_TRAILER = 'i18n-scope';

export interface ScopeOptions {
  /** The ref compared with, e.g. `origin/main`. */
  readonly base: string;
  /** A commit message file whose trailers count as well (the commit not yet made). */
  readonly messageFile?: string | undefined;
}

type Sets = Readonly<Record<string, { readonly shipped: readonly string[]; readonly indexed: readonly string[] }>>;

function git(root: string, args: readonly string[], input?: string): string {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

function tryGit(root: string, args: readonly string[]): string | undefined {
  try {
    return git(root, args);
  } catch {
    return undefined;
  }
}

/**
 * The base's commit, fetching `<remote>/<branch>` once when it is missing (a fresh clone, a hook on a new worktree);
 * a notice instead when there is nothing to compare with: the repository has no remote, or the remote has no such
 * branch.
 *
 * @throws Error when the base is not a commit, names no remote this repository has, or its remote cannot be fetched.
 */
function resolveBase(root: string, base: string): { readonly sha: string } | { readonly notice: string } {
  const verify = (): string | undefined => tryGit(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])?.trim();
  const found = verify();
  if (found !== undefined) return { sha: found };
  const refused = `scope shrink: the base ${base} is not a commit here`;
  if (!base.includes('/')) throw new Error(`${refused}.`);
  const remotes = (tryGit(root, ['remote']) ?? '').split('\n').filter((name) => name !== '');
  if (remotes.length === 0) {
    return { notice: `scope shrink: this repository has no remote, so ${base} has no commit to compare with; nothing was checked.` };
  }
  const remote = remotes.filter((name) => base.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0];
  if (remote === undefined) throw new Error(`${refused}, and this repository has no remote it names (its remotes: ${remotes.join(', ')}).`);
  const branch = base.slice(remote.length + 1);
  tryGit(root, ['fetch', '--quiet', remote, `${branch}:refs/remotes/${remote}/${branch}`]);
  const fetched = verify();
  if (fetched !== undefined) return { sha: fetched };
  // `ls-remote --exit-code` exits 2 when the remote answered and has no such branch, and otherwise on a failure.
  const listed = spawnSync('git', ['-C', root, 'ls-remote', '--exit-code', remote, `refs/heads/${branch}`], { stdio: 'ignore' });
  if (listed.status === 2) {
    return { notice: `scope shrink: ${remote} has no branch ${branch} yet, so ${base} has no commit to compare with; nothing was checked.` };
  }
  throw new Error(`${refused}, and fetching it failed.`);
}

function components(text: string, where: string): Sets {
  const parsed = JSON.parse(text) as { components?: unknown };
  if (typeof parsed.components !== 'object' || parsed.components === null) throw new Error(`scope shrink: ${where} has no components.`);
  return parsed.components as Sets;
}

/**
 * The non-empty `i18n-scope` trailer values of `message`, as git parses its trailer block. The message goes to git
 * whole: it already leaves out comment lines (`core.commentChar`) and everything below the scissors line that
 * `git commit -v` writes above its diff. Stripping `#` lines here would strip the scissors line too, and the diff
 * would then end the message.
 */
function messageTrailers(root: string, message: string): string[] {
  return git(root, ['interpret-trailers', '--parse'], message)
    .split('\n')
    .map((line) => /^([^:]+):\s*(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null && (m[1] as string).trim().toLowerCase() === SCOPE_TRAILER)
    .map((m) => (m[2] as string).trim())
    .filter((reason) => reason !== '');
}

/**
 * A shallow checkout's edge reachable from `base` or from HEAD, if any. Git treats an edge commit as parentless, so
 * `base..HEAD` can no longer tell the branch's commits from the base's. An edge in the range can cut off the branch's
 * own commits, so their trailers are missed (a false red), or be the branch point itself (the base moved further than
 * the history was deepened), whose trailer then counts. An edge in the base's history (the base fetched at depth 1)
 * lets the range run on into the base's own commits, whose trailers count. Any edge is refused, even one far below
 * the branch point.
 */
function shallowEdge(root: string, base: string): string | undefined {
  const file = git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'shallow']).trim();
  if (!existsSync(file)) return undefined;
  const edge = new Set(readFileSync(file, 'utf8').split('\n').filter((sha) => sha !== ''));
  return git(root, ['rev-list', base, 'HEAD'])
    .split('\n')
    .find((sha) => edge.has(sha));
}

/**
 * The reasons an `i18n-scope` trailer gives in `base..HEAD` and in the message file. A trailer in the message settles
 * it alone; without one, a history with a shallow checkout's edge is refused, since its range cannot be read.
 */
export function scopeReasons(root: string, base: string, messageFile?: string): string[] {
  const written = messageFile === undefined ? [] : messageTrailers(root, readFileSync(messageFile, 'utf8'));
  const edge = shallowEdge(root, base);
  if (edge !== undefined) {
    if (written.length > 0) return written;
    throw new Error(
      `scope shrink: the history of ${base} or HEAD reaches a shallow checkout's edge at ${edge.slice(0, 12)}, so which commits of ${base}..HEAD carry an ${SCOPE_TRAILER} trailer cannot be read. Fetch the full history (git fetch --unshallow).`,
    );
  }
  const logged = git(root, ['log', '-z', `--format=%(trailers:key=${SCOPE_TRAILER},valueonly,separator=%x1f)`, `${base}..HEAD`])
    .split(/[\0\x1f\n]/)
    .map((reason) => reason.trim())
    .filter((reason) => reason !== '');
  return [...logged, ...written];
}

/**
 * Every language that left a component's shipped or indexed set since `base` with neither exemption. `root` is the
 * product root, inside a git checkout.
 */
export function scopeShrink(root: string, options: ScopeOptions): Problem[] {
  const current = path.join(root, SETS_FILE);
  if (!existsSync(current)) {
    return [{ file: SETS_FILE, problem: 'missing, so scope shrink cannot be checked.', fix: 'run gco-i18n sync.' }];
  }
  const now = components(readFileSync(current, 'utf8'), SETS_FILE);
  const resolved = resolveBase(root, options.base);
  if ('notice' in resolved) {
    process.stderr.write(`${resolved.notice}\n`);
    return [];
  }
  const { sha } = resolved;
  const before = tryGit(root, ['show', `${sha}:./${SETS_FILE}`]);
  if (before === undefined) return [];
  const then = components(before, `${options.base}:${SETS_FILE}`);
  const removed = new Map<string, Set<string>>();
  for (const [name, sets] of Object.entries(then)) {
    for (const kind of ['shipped', 'indexed'] as const) {
      const kept = new Set(now[name]?.[kind] ?? []);
      for (const tag of sets[kind]) {
        if (kept.has(tag) || isExcluded(tag)) continue;
        const where = removed.get(tag) ?? new Set<string>();
        where.add(`${name} ${kind}`);
        removed.set(tag, where);
      }
    }
  }
  if (removed.size === 0 || scopeReasons(root, options.base, options.messageFile).length > 0) return [];
  return [...removed].map(([tag, where]) => ({
    file: SETS_FILE,
    language: tag,
    problem: `scope shrink: ${tag} left ${[...where].join(', ')} since ${options.base}.`,
    fix: `add an "${SCOPE_TRAILER}: <reason>" trailer to the commit message, or restore ${tag} in ${SPEC_FILE} and run gco-i18n sync.`,
  }));
}
