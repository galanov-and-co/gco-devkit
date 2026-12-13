/**
 * The record and restore of a directory tree, and the pre-run check for a snapshot no
 * migration names. The Durable Object post-step imports these through `./rebuild-guard`.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

/** Every file (path and bytes) and every directory under `root`, paths relative to it. */
export interface TreeRecord {
  readonly root: string;
  readonly files: ReadonlyMap<string, Buffer>;
  readonly dirs: ReadonlySet<string>;
}

function walk(root: string, rel: string, files: Map<string, Buffer>, dirs: Set<string>): void {
  const abs = path.join(root, rel);
  for (const name of readdirSync(abs).sort()) {
    const childRel = rel === '' ? name : path.join(rel, name);
    const stat = lstatSync(path.join(root, childRel));
    if (stat.isDirectory()) {
      dirs.add(childRel);
      walk(root, childRel, files, dirs);
    } else if (stat.isFile()) {
      files.set(childRel, readFileSync(path.join(root, childRel)));
    }
  }
}

/** Records every file and every directory under `dir`. */
export function recordTree(dir: string): TreeRecord {
  const files = new Map<string, Buffer>();
  const dirs = new Set<string>();
  walk(dir, '', files, dirs);
  return { root: dir, files, dirs };
}

/**
 * Puts `record.root` back as recorded: deletes every file the record lacks, rewrites every
 * recorded file whose bytes changed (or that is gone) and removes every directory the record
 * lacks. No path under the root is special.
 */
export function restoreTree(record: TreeRecord): void {
  const now = recordTree(record.root);
  for (const rel of now.files.keys()) {
    if (!record.files.has(rel)) rmSync(path.join(record.root, rel));
  }
  for (const rel of [...record.dirs].sort()) {
    mkdirSync(path.join(record.root, rel), { recursive: true });
  }
  for (const [rel, bytes] of record.files) {
    const current = now.files.get(rel);
    if (!current?.equals(bytes)) {
      writeFileSync(path.join(record.root, rel), bytes);
    }
  }
  // Deepest first, so a directory is empty of the record's absent children when removed.
  const extra = [...now.dirs].filter((rel) => !record.dirs.has(rel));
  extra.sort((a, b) => b.length - a.length);
  for (const rel of extra) {
    const abs = path.join(record.root, rel);
    if (existsSync(abs)) rmdirSync(abs);
  }
}

/** The journal entries of a migrations directory, or undefined when it is absent or unparseable. */
export function readJournalEntries(
  journalText: string | undefined,
): { idx: number; tag: string; breakpoints: boolean }[] | undefined {
  if (journalText === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(journalText);
  } catch {
    return undefined;
  }
  const entries = (parsed as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries)) return undefined;
  return entries as { idx: number; tag: string; breakpoints: boolean }[];
}

/** The snapshot file name drizzle-kit gives a journal entry: its tag's prefix, then `_snapshot.json`. */
export function snapshotNameForTag(tag: string): string {
  return `${String(tag).split('_')[0]}_snapshot.json`;
}

/** The last file of `meta/` in code-unit order not starting with `_`: the snapshot drizzle-kit diffs against. */
export function lastSnapshotName(names: Iterable<string>): string | undefined {
  return [...names].filter((name) => !name.startsWith('_')).sort().at(-1);
}

/**
 * The pre-run check, on the directory that holds `meta/`: the name of the snapshot drizzle-kit
 * will diff against when no journal entry names it, otherwise undefined. A missing or
 * unparseable journal gives no verdict (undefined), so drizzle-kit runs and reports it.
 */
export function findUnnamedSnapshot(dir: string): string | undefined {
  const meta = path.join(dir, 'meta');
  if (!existsSync(meta)) return undefined;
  const last = lastSnapshotName(readdirSync(meta));
  if (last === undefined) return undefined;
  const journalPath = path.join(meta, '_journal.json');
  const entries = readJournalEntries(
    existsSync(journalPath) ? readFileSync(journalPath, 'utf8') : undefined,
  );
  if (entries === undefined) return undefined;
  return entries.some((entry) => snapshotNameForTag(entry.tag) === last) ? undefined : last;
}
