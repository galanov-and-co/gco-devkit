/**
 * The scope-shrink class (decisions.md PD-11, PD-43): a language that left a component's shipped or indexed set since
 * `--base`, compared through the resolved-sets file `sync` commits, so the base's registry never needs installing. A
 * removal passes when the installed registry excludes the language, or when a commit in `base..HEAD`, or the message
 * being written (`--message-file`, lefthook's `commit-msg`), carries an `i18n-scope: <reason>` trailer.
 */
import { execFileSync } from 'node:child_process';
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

/** The base's commit, fetching `origin/<branch>` once when it is missing (a fresh clone, a hook on a new worktree). */
function resolveBase(root: string, base: string): string {
  const verify = (): string | undefined => tryGit(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])?.trim();
  let sha = verify();
  const remote = /^origin\/(.+)$/.exec(base);
  if (sha === undefined && remote !== null) {
    tryGit(root, ['fetch', '--quiet', 'origin', `${remote[1] as string}:refs/remotes/origin/${remote[1] as string}`]);
    sha = verify();
  }
  if (sha === undefined) throw new Error(`scope shrink: the base ${base} is not a commit here, and fetching it failed.`);
  return sha;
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

/** The reasons an `i18n-scope` trailer gives in `base..HEAD` and in the message file. */
export function scopeReasons(root: string, base: string, messageFile?: string): string[] {
  const logged = git(root, ['log', '-z', `--format=%(trailers:key=${SCOPE_TRAILER},valueonly,separator=%x1f)`, `${base}..HEAD`])
    .split(/[\0\x1f\n]/)
    .map((reason) => reason.trim())
    .filter((reason) => reason !== '');
  const written = messageFile === undefined ? [] : messageTrailers(root, readFileSync(messageFile, 'utf8'));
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
  const sha = resolveBase(root, options.base);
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
