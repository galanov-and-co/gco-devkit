// Copies the files `check-stale-overrides --apply` edited out of an artifact and into a checkout (gco-devkit#1468).
//
// The artifact was written by a job that ran the consumer's dependency code, so it is untrusted data. The job running
// this holds the org bot App's key. Everything is checked before anything is written: one refused entry leaves the
// checkout untouched. `node:` builtins only, so the job holding the key installs nothing.
//
// Content is held to what `--apply` produces: entries leave `overrides` and `peerDependencyRules.allowedVersions`, and
// entries leave the lockfile's `overrides`. No line is added or edited, so a tampered file cannot repoint a package.
// Two exceptions, in a lockfile. A removed override on a direct dependency makes pnpm rewrite that importer's `specifier`
// and, for a catalog dependency, add a `catalogs` entry. Both are accepted only when they match the checkout's manifest
// and catalog and the resolved version is unchanged. And pnpm puts back the peer range a removed override had replaced in
// another package's entry, which picks no version. A re-resolution that moved a package is refused: the run goes red
// and a person makes that change. One exception, in the workspace file: the whitespace line the yaml serializer leaves
// where a map's first entry and the blank line after it were.

import { realpathSync } from 'node:fs';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeOutputs } from '../step-output.mjs';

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
const significantLines = (lines) => lines.filter((line) => line.trim() !== '' && !isComment(line));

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

/** Every line of `after` appears in `before`, byte for byte and in order. */
const isSubsequence = (before, after) => {
  let cursor = 0;
  return after.every((line) => {
    while (cursor < before.length && before[cursor] !== line) cursor += 1;
    cursor += 1;
    return cursor <= before.length;
  });
};

/** `after` is `before` with some one-line entries gone, in order, and at least one left. */
const dropsEntries = (before, after) =>
  after.length > 0 &&
  before.every((line) => indentOf(line) === indentOf(before[0])) &&
  isSubsequence(before, after);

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

const unquote = (value) => value?.replace(/^(['"])(.*)\1$/, '$2');

/** A lockfile's direct dependencies, keyed by importer, group and name, with the line of each `specifier`. */
const importerEntries = (lines) => {
  const entries = new Map();
  let inImporters = false;
  let importer;
  let group;
  let entry;
  lines.forEach((line, index) => {
    if (/^\S/.test(line)) inImporters = line === 'importers:';
    const field = inImporters ? /^( +)([^ ].*?):(?: (.*))?$/.exec(line) : null;
    if (!field) return;
    const key = unquote(field[2]);
    const depth = field[1].length;
    if (depth === 2) importer = key;
    else if (depth === 4) group = key;
    else if (depth === 6) {
      entry = { importer, group, name: key };
      entries.set(JSON.stringify([importer, group, key]), entry);
    } else if (depth === 8 && key === 'specifier') {
      entry.specifier = unquote(field[3]);
      entry.line = index;
    } else if (depth === 8 && key === 'version') entry.version = field[3];
  });
  return entries;
};

/** The `name: range` entries of the workspace file's default `catalog`. */
const workspaceCatalog = (text) => {
  const catalog = new Map();
  let inCatalog = false;
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) inCatalog = line === 'catalog:';
    const entry = inCatalog ? /^ {2}([^ #].*?): (.+)$/.exec(line) : null;
    if (entry) catalog.set(unquote(entry[1]), unquote(entry[2].replace(/\s+#.*$/, '')));
  }
  return catalog;
};

/** Takes out the `catalogs.default` entries `before` lacks that record `moved` at the workspace catalog's range. */
const withoutAddedCatalogEntries = (before, lines, moved, catalog) => {
  const start = lines.indexOf('catalogs:');
  if (start === -1 || lines[start + 1] !== '  default:') return lines;
  const kept = lines.slice(0, start + 2);
  let index = start + 2;
  while (/^ {4}\S/.test(lines[index] ?? '')) {
    const name = unquote(/^ {4}(.+):$/.exec(lines[index])?.[1]);
    const specifier = unquote(/^ {6}specifier: (.+)$/.exec(lines[index + 1] ?? '')?.[1]);
    const version = /^ {6}version: (.+)$/.exec(lines[index + 2] ?? '')?.[1];
    const added =
      !before.includes(lines[index]) &&
      moved.has(name) &&
      moved.get(name) === version &&
      catalog.get(name) === specifier;
    if (!added) kept.push(...lines.slice(index, index + 3));
    index += 3;
  }
  kept.push(...lines.slice(index));
  // A block that only held added entries goes with its trailing blank line, leaving the shape `before` had. It must end
  // at a top-level key: anywhere else, the indented lines after it would become part of `catalogs`.
  const heldOnlyAdded = index > start + 2 && kept[start + 2] === '';
  if (!before.includes('catalogs:') && heldOnlyAdded && /^\S/.test(kept[start + 3] ?? '')) {
    kept.splice(start, 3);
  }
  return kept;
};

/** Undoes the two edits pnpm makes for a removed override on a direct dependency, where the checkout vouches for them. */
const rewindDirectDependencyEdits = async (workspace, file, before, after) => {
  const original = importerEntries(before);
  const rewound = [...after];
  const moved = new Map();
  for (const [key, entry] of importerEntries(after)) {
    const old = original.get(key);
    if (!old || old.specifier === entry.specifier || old.version !== entry.version) continue;
    // `old` comes from the checkout, so the artifact cannot steer this read.
    const manifestPath = path.join(workspace, path.dirname(file), old.importer, 'package.json');
    const manifest = await readFile(manifestPath, 'utf8').then(JSON.parse, () => undefined);
    if (manifest?.[old.group]?.[old.name] !== entry.specifier) continue;
    rewound[entry.line] = before[old.line];
    if (entry.specifier === 'catalog:') moved.set(old.name, entry.version.split('(')[0]);
  }
  const catalog = workspaceCatalog(await readFile(path.join(workspace, WORKSPACE_FILE), 'utf8'));
  return withoutAddedCatalogEntries(before, rewound, moved, catalog);
};

/** The peer ranges the lockfile records under `packages`, keyed by package and peer, with the line of each. */
const peerRanges = (lines) => {
  const ranges = new Map();
  let inPackages = false;
  let id;
  let block;
  lines.forEach((line, index) => {
    if (/^\S/.test(line)) inPackages = line === 'packages:';
    const field = inPackages ? /^( +)([^ ].*?):(?: (.*))?$/.exec(line) : null;
    const depth = field?.[1].length;
    if (depth === 2) id = field[2];
    else if (depth === 4) block = field[2];
    else if (depth === 6 && block === 'peerDependencies') {
      const name = unquote(field[2]);
      ranges.set(JSON.stringify([id, name]), { index, name, value: field[3] });
    }
  });
  return ranges;
};

/** The ranges of the lockfile overrides that `after` lacks, by the name of the package each one targets. */
const removedOverrides = (before, after) => {
  const read = (lines) => {
    const start = lines.indexOf('overrides:');
    if (start === -1) return [];
    const end = lines.findIndex((line, index) => index > start && !/^ {2}\S/.test(line));
    return lines.slice(start + 1, end === -1 ? undefined : end);
  };
  const kept = new Set(read(after));
  const removed = new Map();
  for (const line of read(before).filter((entry) => !kept.has(entry))) {
    const [, selector, range] = /^ {2}(.+?): (.+)$/.exec(line) ?? [];
    const target = unquote(selector)?.split('>').at(-1);
    if (target) removed.set(target.replace(/(?<=.)@.*$/, ''), unquote(range));
  }
  return removed;
};

/** A version range on one line, quoted or starting as no YAML indicator does. */
const RANGE = /^(?:[\d^~][\w.^~<>=|*+ -]*|'[\w.^~<>=|*+ -]+')$/;

/** Undoes each peer range pnpm restored because the override that had replaced it is gone. */
const rewindPeerRanges = (before, after) => {
  const original = peerRanges(before);
  const overrides = removedOverrides(before, after);
  const rewound = [...after];
  for (const [key, { index, name, value }] of peerRanges(after)) {
    const old = original.get(key);
    if (
      old &&
      overrides.has(name) &&
      unquote(old.value) === overrides.get(name) &&
      RANGE.test(value)
    )
      rewound[index] = before[old.index];
  }
  return rewound;
};

/** The lines heading the two blocks `--apply` removes workspace entries from, as `[text, index]`. */
const entryBlockHeads = (lines) => {
  const heads = new Map();
  let topLevel;
  lines.forEach((line, index) => {
    if (/^\S/.test(line) && !isComment(line)) topLevel = line;
    const isHead =
      line === 'overrides:' ||
      (topLevel === 'peerDependencyRules:' && line === '  allowedVersions:');
    if (isHead) heads.set(line, index);
  });
  return heads;
};

/**
 * Removing a map's first entry when a blank line follows it makes the yaml serializer leave a line of the entry's indent
 * in their place. Reads that one line as the blank it replaced, at that exact slot and width and nowhere else.
 */
const withSerializerBlanksRestored = (before, after) => {
  const restored = [...after];
  const afterHeads = entryBlockHeads(after);
  for (const [text, head] of entryBlockHeads(before)) {
    const kept = afterHeads.get(text);
    if (kept === undefined) continue;
    let entry = head + 1;
    while (entry < before.length && significantLines([before[entry]]).length === 0) entry += 1;
    const slot = kept + entry - head;
    const indent = indentOf(before[entry] ?? '');
    if (
      indent > indentOf(text) &&
      before[entry + 1] === '' &&
      after[slot] === ' '.repeat(indent) &&
      sameLines(before.slice(head + 1, entry), after.slice(kept + 1, slot))
    ) {
      restored[slot] = '';
    }
  }
  return restored;
};

/** Refuses a file whose change is anything but entries leaving the blocks `--apply` edits. */
const assertOnlyRemovals = async (workspace, file, beforeText, afterText) => {
  const before = beforeText.split('\n');
  const isWorkspaceFile = file === WORKSPACE_FILE;
  const after = isWorkspaceFile
    ? withSerializerBlanksRestored(before, afterText.split('\n'))
    : rewindPeerRanges(
        before,
        await rewindDirectDependencyEdits(workspace, file, before, afterText.split('\n')),
      );
  const rules = isWorkspaceFile ? WORKSPACE_RULES : LOCKFILE_RULES;
  // Whole lines first: a blank or comment line is invisible to the block check, yet can change a YAML value.
  if (
    !isSubsequence(before, after) ||
    !onlyShrinks(significantLines(before), significantLines(after), 0, rules)
  ) {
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
    await assertOnlyRemovals(workspace, file, current.toString('utf8'), content.toString('utf8'));
    changes.push({ file, content });
  }
  for (const { file, content } of changes) await writeFile(path.join(workspace, file), content);
  return files;
};

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const { ARTIFACT_DIR, GITHUB_OUTPUT, GITHUB_WORKSPACE } = process.env;
  if (!ARTIFACT_DIR || !GITHUB_OUTPUT || !GITHUB_WORKSPACE) {
    throw new Error('ARTIFACT_DIR, GITHUB_OUTPUT and GITHUB_WORKSPACE are required');
  }
  const applied = await applyOverrideChange(ARTIFACT_DIR, GITHUB_WORKSPACE);
  // Each value is a member of ALLOWED_PATHS, so none can carry a newline into the output file.
  writeOutputs({ paths: applied.join(',') });
  console.log(`applied: ${applied.join(', ')}`);
}
