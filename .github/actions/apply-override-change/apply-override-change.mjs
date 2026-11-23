// Copies the files `check-stale-overrides --apply` edited out of an artifact and into a checkout (gco-devkit#1468).
//
// The artifact was written by a job that ran the consumer's dependency code, so it is untrusted data. The job running
// this holds the org bot App's key. Everything is checked before anything is written: one refused entry leaves the
// checkout untouched. `node:` builtins only, so the job holding the key installs nothing.
//
// Content is held to what `--apply` produces: entries leave `overrides` and `peerDependencyRules.allowedVersions`, and
// entries leave the lockfile's `overrides`. No line is added or edited, so a tampered file cannot repoint a package.
// A re-resolution that moved a package is refused too: the run goes red and a person makes that change.

import { appendFile, lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const WORKSPACE_FILE = 'pnpm-workspace.yaml';

/** The only files `--apply` edits. */
export const ALLOWED_PATHS = Object.freeze([
  WORKSPACE_FILE,
  'pnpm-lock.yaml',
  'frontend/pnpm-lock.yaml',
]);

/** Every entry under `directory` as a POSIX relative path, refusing anything but directories and regular files. */
const listFiles = async (directory, prefix = '') => {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory())
      files.push(...(await listFiles(path.join(directory, entry.name), relative)));
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`artifact entry is not a regular file: ${relative}`);
  }
  return files;
};

/** Refuses a target that is absent, is not a regular file, or sits under a symlink in the checkout. */
const assertRegularTarget = async (workspace, relative) => {
  const parts = relative.split('/');
  let current = workspace;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = await lstat(current).catch(() => undefined);
    const isLast = index === parts.length - 1;
    if (!(isLast ? stat?.isFile() : stat?.isDirectory())) {
      throw new Error(`checkout does not track a regular file at: ${relative}`);
    }
  }
};

const indentOf = (line) => line.length - line.trimStart().length;
const isComment = (line) => line.trimStart().startsWith('#');

/** The lines that carry meaning. Blank lines and whole-line comments do not. */
const significantLines = (text) =>
  text.split('\n').filter((line) => line.trim() !== '' && !isComment(line));

/** Splits lines into the blocks that start at `indent`: each a head line and the deeper lines under it. */
const splitBlocks = (lines, indent) => {
  const blocks = [];
  for (const line of lines) {
    if (blocks.length === 0 || indentOf(line) <= indent) blocks.push({ head: line, body: [] });
    else blocks.at(-1).body.push(line);
  }
  return blocks;
};

const sameLines = (a, b) => a.length === b.length && a.every((line, index) => line === b[index]);

/** `after` is `before` with some one-line entries gone, in order, and at least one left. */
const dropsEntries = (before, after) => {
  if (after.length === 0 || !before.every((line) => indentOf(line) === indentOf(before[0]))) {
    return false;
  }
  let cursor = 0;
  return after.every((line) => {
    while (cursor < before.length && before[cursor] !== line) cursor += 1;
    cursor += 1;
    return cursor <= before.length;
  });
};

/**
 * Whether `after` is `before` with only what `rules` permits gone. `rules` maps a block's head line, unindented, to `shrink`
 * (may this body become that one) and `drop` (may this block go whole). Any other block must stay byte-identical.
 */
const onlyShrinks = (before, after, indent, rules) => {
  const kept = splitBlocks(after, indent);
  let cursor = 0;
  for (const block of splitBlocks(before, indent)) {
    const candidate = kept[cursor];
    const rule = rules[block.head.trimStart()];
    if (candidate?.head === block.head) {
      if (!sameLines(block.body, candidate.body) && !rule?.shrink(block.body, candidate.body)) {
        return false;
      }
      cursor += 1;
    } else if (!rule?.drop(block.body)) {
      return false;
    }
  }
  return cursor === kept.length;
};

const ENTRIES = { shrink: dropsEntries, drop: () => true };
const PEER_RULES = { 'allowedVersions:': ENTRIES };
const LOCKFILE_RULES = { 'overrides:': ENTRIES };
const WORKSPACE_RULES = {
  'overrides:': ENTRIES,
  'peerDependencyRules:': {
    shrink: (before, after) => onlyShrinks(before, after, indentOf(before[0]), PEER_RULES),
    drop: (body) =>
      splitBlocks(body, indentOf(body[0])).every(
        (child) => child.head.trimStart() === 'allowedVersions:',
      ),
  },
};

/** Refuses a file whose change is anything but entries leaving the blocks `--apply` edits. */
const assertOnlyRemovals = (file, before, after) => {
  const known = new Set(before.split('\n'));
  const planted = after.split('\n').some((line) => isComment(line) && !known.has(line));
  const rules = file === WORKSPACE_FILE ? WORKSPACE_RULES : LOCKFILE_RULES;
  if (planted || !onlyShrinks(significantLines(before), significantLines(after), 0, rules)) {
    throw new Error(`artifact changes ${file} beyond removing override entries`);
  }
};

/**
 * Copies the artifact's files into the workspace.
 *
 * @param {string} artifactDir the downloaded artifact
 * @param {string} workspace the checkout
 * @returns {Promise<readonly string[]>} the relative paths written
 */
export const applyOverrideChange = async (artifactDir, workspace) => {
  const files = await listFiles(artifactDir);
  const refused = files.find((file) => !ALLOWED_PATHS.includes(file));
  if (refused) throw new Error(`artifact holds a path outside the allowlist: ${refused}`);
  // `--apply` always edits this file, and upload-artifact roots the archive at the paths' common ancestor: with it
  // present that ancestor is the repository root, so a path in the artifact is the same path in the checkout.
  if (!files.includes(WORKSPACE_FILE)) throw new Error(`artifact lacks ${WORKSPACE_FILE}`);

  for (const file of files) await assertRegularTarget(workspace, file);
  const changes = [];
  for (const file of files) {
    const content = await readFile(path.join(artifactDir, file));
    const current = await readFile(path.join(workspace, file));
    assertOnlyRemovals(file, current.toString('utf8'), content.toString('utf8'));
    changes.push({ file, content });
  }
  for (const { file, content } of changes) await writeFile(path.join(workspace, file), content);
  return files;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { ARTIFACT_DIR, GITHUB_OUTPUT, GITHUB_WORKSPACE } = process.env;
  if (!ARTIFACT_DIR || !GITHUB_OUTPUT || !GITHUB_WORKSPACE) {
    throw new Error('ARTIFACT_DIR, GITHUB_OUTPUT and GITHUB_WORKSPACE are required');
  }
  const applied = await applyOverrideChange(ARTIFACT_DIR, GITHUB_WORKSPACE);
  // Each value is a member of ALLOWED_PATHS, so none can carry a newline into the output file.
  await appendFile(GITHUB_OUTPUT, `paths=${applied.join(',')}\n`);
  console.log(`applied: ${applied.join(', ')}`);
}
