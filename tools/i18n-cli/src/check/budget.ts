/**
 * The repository budget (design §5.2, owner 2026-09-26): history is permanent and every checkout carries the tree, so
 * the tracked files under `i18n/` may total at most 300 MB and 30,000 files, and no directory there may hold more than
 * 2,500 entries (GitHub advises at most 3,000). No one tracked file there may exceed 52,428,800 bytes, GitHub's 50 MiB
 * warning (decisions.md PD-100). The spec raises a limit with a stated reason:
 * `"i18n": { "budget": { "bytes": …, "files": …, "entries": …, "fileBytes": …, "reason": "…" } }`. `fileBytes` stays
 * under 104,857,600 (100 MiB), since GitHub refuses a push that carries a file that large.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';

import type { Problem } from '../problem.js';
import { SPEC_FILE } from '../product.js';

export interface Budget {
  /** Total bytes of the tracked files under `i18n/`. */
  readonly bytes: number;
  /** Tracked files under `i18n/`. */
  readonly files: number;
  /** Entries (files and directories) in any one directory under `i18n/`, `i18n/` included. */
  readonly entries: number;
  /** Bytes of any one tracked file under `i18n/`. */
  readonly fileBytes: number;
}

export const DEFAULT_BUDGET: Budget = Object.freeze({ bytes: 300_000_000, files: 30_000, entries: 2_500, fileBytes: 52_428_800 });

/** GitHub refuses a push that carries a file of this size or more, so no raise of `fileBytes` reaches it. */
export const GITHUB_FILE_LIMIT = 104_857_600;

const LIMITS = ['bytes', 'files', 'entries', 'fileBytes'] as const;
const FIX_SPEC = `correct i18n.budget in ${SPEC_FILE}: positive integers for bytes, files, entries or fileBytes (under ${GITHUB_FILE_LIMIT}), with a non-empty reason.`;

/** The budget the spec sets, or the problems with its `i18n.budget`. */
export function budgetOf(spec: Record<string, unknown> | string): { budget: Budget; problems: Problem[] } {
  const i18n = typeof spec === 'string' ? undefined : spec['i18n'];
  const raw = typeof i18n === 'object' && i18n !== null ? (i18n as Record<string, unknown>)['budget'] : undefined;
  if (raw === undefined) return { budget: DEFAULT_BUDGET, problems: [] };
  const problem = (text: string): { budget: Budget; problems: Problem[] } => ({
    budget: DEFAULT_BUDGET,
    problems: [{ file: SPEC_FILE, key: 'i18n.budget', problem: text, fix: FIX_SPEC }],
  });
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return problem('must be an object.');
  const record = raw as Record<string, unknown>;
  const unknown = Object.keys(record).filter((key) => key !== 'reason' && !(LIMITS as readonly string[]).includes(key));
  if (unknown.length > 0) return problem(`unknown field ${unknown.join(', ')}.`);
  if (typeof record['reason'] !== 'string' || record['reason'].trim() === '') return problem('raises the budget without a reason.');
  const budget: Record<string, number> = { ...DEFAULT_BUDGET };
  for (const limit of LIMITS) {
    const value = record[limit];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return problem(`${limit} must be a positive integer.`);
    if (limit === 'fileBytes' && value >= GITHUB_FILE_LIMIT) {
      return problem(`fileBytes must be under ${GITHUB_FILE_LIMIT}: GitHub refuses a push that carries a file that large.`);
    }
    budget[limit] = value;
  }
  return { budget: budget as unknown as Budget, problems: [] };
}

export interface Usage {
  readonly bytes: number;
  readonly files: number;
  /** Entries per directory, product-relative. */
  readonly directories: ReadonlyMap<string, number>;
  /** Bytes per file, product-relative. */
  readonly sizes: ReadonlyMap<string, number>;
}

/** Every file under `root/i18n`, product-relative: what a product outside a git checkout would commit. */
function filesOnDisk(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const child = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else files.push(child);
    }
  };
  if (existsSync(path.join(root, 'i18n'))) walk('i18n');
  return files;
}

/** The tracked files under `root/i18n`, or every file there when `root` is not in a git checkout. */
function trackedFiles(root: string): string[] {
  try {
    return execFileSync('git', ['-C', root, 'ls-files', '-z', '--', 'i18n'], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .split('\0')
      .filter((file) => file !== '');
  } catch (error) {
    if (/not a git repository/.test(String((error as { stderr?: unknown }).stderr))) return filesOnDisk(root);
    throw error;
  }
}

/**
 * What the tracked files under `root/i18n` use, measured on disk (a tracked file deleted from the tree counts
 * nothing). Outside a git checkout, every file there counts.
 */
export function usage(root: string): Usage {
  const listed = trackedFiles(root);
  const children = new Map<string, Set<string>>();
  const sizes = new Map<string, number>();
  let bytes = 0;
  let files = 0;
  for (const file of listed) {
    let size: number;
    try {
      size = lstatSync(path.join(root, file)).size;
    } catch {
      continue;
    }
    bytes += size;
    files += 1;
    sizes.set(file, size);
    for (let child = file, dir = path.posix.dirname(file); child !== 'i18n' && dir !== '.'; child = dir, dir = path.posix.dirname(dir)) {
      const set = children.get(dir) ?? new Set<string>();
      set.add(child);
      children.set(dir, set);
    }
  }
  return { bytes, files, directories: new Map([...children].map(([dir, set]) => [dir, set.size])), sizes };
}

/** The repository budget's problems for the product at `root`. */
export function repositoryBudget(root: string, spec: Record<string, unknown> | string): Problem[] {
  const { budget, problems } = budgetOf(spec);
  if (problems.length > 0) return problems;
  const used = usage(root);
  const found: Problem[] = [];
  const raise = (limit: string): string => `move content out of i18n/, or raise i18n.budget.${limit} in ${SPEC_FILE} with a reason.`;
  if (used.bytes > budget.bytes) {
    found.push({ file: 'i18n', problem: `over the repository budget: ${used.bytes} bytes tracked, over ${budget.bytes}.`, fix: raise('bytes') });
  }
  if (used.files > budget.files) {
    found.push({ file: 'i18n', problem: `over the repository budget: ${used.files} files tracked, over ${budget.files}.`, fix: raise('files') });
  }
  for (const [dir, entries] of [...used.directories].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (entries > budget.entries) {
      found.push({ file: dir, problem: `over the repository budget: ${entries} entries in one directory, over ${budget.entries}.`, fix: raise('entries') });
    }
  }
  for (const [file, size] of [...used.sizes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (size > budget.fileBytes) {
      found.push({
        file,
        problem: `over the repository budget: ${size} bytes in one file, over ${budget.fileBytes}.`,
        fix: `split the file, or raise i18n.budget.fileBytes in ${SPEC_FILE} with a reason (under ${GITHUB_FILE_LIMIT}, which GitHub refuses).`,
      });
    }
  }
  return found;
}
