// Copies the files `check-stale-overrides --apply` edited out of an artifact and into a checkout (gco-devkit#1468).
//
// The artifact was written by a job that ran the consumer's dependency code, so it is untrusted data. The job running
// this holds the org bot App's key. Everything is checked before anything is written: one refused entry leaves the
// checkout untouched. `node:` builtins only, so the job holding the key installs nothing.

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
  for (const file of files) {
    await writeFile(path.join(workspace, file), await readFile(path.join(artifactDir, file)));
  }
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
