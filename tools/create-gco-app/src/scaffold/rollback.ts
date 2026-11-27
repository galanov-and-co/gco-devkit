import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

/**
 * Directories a snapshot does not walk: installs, git's own store and tool caches. `add` writes in none of them, so a
 * restore leaves them as they are.
 */
const UNREAD = new Set(['node_modules', '.git', '.wrangler', '.turbo']);

/**
 * A project's files, links and directories, by path relative to its root. In a git repository's top directory a file
 * git does not list (one it ignores, or one inside a nested repository) is held by its path alone, in `ignored`: a
 * product's ignored trees (build output, local assets, native projects) can hold gigabytes, and the files `add` writes
 * or removes among them are generated output its build makes again (the i18n sync's built directories, a sibling
 * website's `dist/`).
 */
export interface TreeSnapshot {
  root: string;
  files: Map<string, Buffer>;
  links: Map<string, string>;
  dirs: Set<string>;
  ignored: Set<string>;
}

/**
 * The files under `root` git lists, tracked or not (none it ignores, none inside a nested repository), when `root` is
 * a git repository's top directory; undefined otherwise, or when git cannot list them. An inherited `GIT_*` variable
 * (a hook's `GIT_DIR`, say) is not passed on, so git reads `root`'s own repository.
 */
async function unignoredFiles(root: string): Promise<Set<string> | undefined> {
  if (!existsSync(path.join(root, '.git'))) return undefined;
  try {
    const { stdout } = await promisify(execFile)(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
      },
    );
    return new Set(stdout.split('\0').filter((rel) => rel !== '').map((rel) => rel.split('/').join(path.sep)));
  } catch {
    return undefined;
  }
}

async function walk(
  root: string,
  visit: (rel: string, kind: 'file' | 'link' | 'dir') => void | Promise<void>,
): Promise<void> {
  async function into(rel: string): Promise<void> {
    for (const entry of await readdir(path.join(root, rel), { withFileTypes: true })) {
      if (UNREAD.has(entry.name)) continue;
      const child = path.join(rel, entry.name);
      if (entry.isSymbolicLink()) await visit(child, 'link');
      else if (entry.isDirectory()) {
        await visit(child, 'dir');
        await into(child);
      } else if (entry.isFile()) await visit(child, 'file');
    }
  }
  await into('');
}

/**
 * Read every file, link and directory under `root`, so `restoreTree` can put the tree back as it is now: a file git
 * does not list by its path alone (`TreeSnapshot`).
 */
export async function snapshotTree(root: string): Promise<TreeSnapshot> {
  const unignored = await unignoredFiles(root);
  const snapshot: TreeSnapshot = { root, files: new Map(), links: new Map(), dirs: new Set(), ignored: new Set() };
  await walk(root, async (rel, kind) => {
    const at = path.join(root, rel);
    if (kind === 'file' && unignored !== undefined && !unignored.has(rel)) snapshot.ignored.add(rel);
    else if (kind === 'file') snapshot.files.set(rel, await readFile(at));
    else if (kind === 'link') snapshot.links.set(rel, await readlink(at));
    else snapshot.dirs.add(rel);
  });
  return snapshot;
}

/**
 * Put the tree back as `snapshot` read it: remove what was added since, ignored or not, and write back each file and
 * link that was changed or removed. Directories it read are recreated; one it did not is removed with what is in it.
 * A file it held by its path alone is left as it is now, changed or removed.
 */
export async function restoreTree(snapshot: TreeSnapshot): Promise<void> {
  const { root } = snapshot;
  const added: string[] = [];
  await walk(root, (rel, kind) => {
    const held =
      kind === 'file'
        ? snapshot.files.has(rel) || snapshot.ignored.has(rel)
        : kind === 'link'
          ? snapshot.links.has(rel)
          : snapshot.dirs.has(rel);
    if (!held) added.push(rel);
  });
  // A path inside an added directory goes with it.
  for (const rel of added) await rm(path.join(root, rel), { recursive: true, force: true });
  for (const dir of snapshot.dirs) await mkdir(path.join(root, dir), { recursive: true });
  for (const [rel, content] of snapshot.files) {
    const at = path.join(root, rel);
    const now = await readFile(at).catch(() => undefined);
    if (!now?.equals(content)) await writeFile(at, content);
  }
  for (const [rel, target] of snapshot.links) {
    const at = path.join(root, rel);
    const now = await readlink(at).catch(() => undefined);
    if (now === target) continue;
    await rm(at, { force: true });
    await symlink(target, at);
  }
}

/**
 * Run `write`, the part of a command that writes into the project at `root`; when it throws, put the tree back as it
 * was before and rethrow, so a refusal it meets leaves no write behind. A restore that fails too keeps the refusal's
 * error, its message saying the project may still hold what was written, with the restore's error as its `cause`
 * where it has none.
 */
export async function withRollback<T>(root: string, write: () => Promise<T>): Promise<T> {
  const snapshot = await snapshotTree(root);
  try {
    return await write();
  } catch (error) {
    try {
      await restoreTree(snapshot);
    } catch (restoreError) {
      if (error instanceof Error) {
        const reason = restoreError instanceof Error ? restoreError.message : String(restoreError);
        error.message += `\nPutting back what was written failed too, so ${root} may still hold some of it: ${reason}`;
        error.cause ??= restoreError;
      }
    }
    throw error;
  }
}
