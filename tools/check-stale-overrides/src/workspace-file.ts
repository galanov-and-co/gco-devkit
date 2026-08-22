/**
 * `pnpm-workspace.yaml` — the file pnpm 11 actually reads.
 *
 * pnpm 11 takes `overrides`, `peerDependencyRules` and `strictPeerDependencies`
 * from THIS file and silently ignores a `pnpm` block in the root
 * `package.json`. The previous version of this checker read the root
 * `package.json` alone, so against nightale it printed
 * `No overrides found in package.json.` and exited 0 while a live emergency
 * override sat in the workspace file (gco-devkit#191).
 *
 * The document is handled with `yaml`'s `parseDocument` + `toString` rather than
 * a regex, because `--apply` REWRITES this file and every entry in it carries a
 * multi-line justification-and-retirement comment that a regex rewriter would
 * destroy. `parseDocument` keeps comments attached to the node they precede, so
 * deleting a stale entry takes its own justification with it and leaves every
 * other comment byte-identical.
 */

import { isMap, isScalar, parseDocument, type Document } from 'yaml';

export interface WorkspaceConfig {
  doc: Document;
  /** `overrides`, in declaration order. Empty when the key is absent. */
  overrides: Record<string, string>;
  /** `peerDependencyRules.allowedVersions`, in declaration order. */
  allowedVersions: Record<string, string>;
  /** Whether the key `overrides` is present at all (absent ≠ empty). */
  hasOverridesKey: boolean;
  /** Whether `peerDependencyRules.allowedVersions` is present at all. */
  hasAllowedVersionsKey: boolean;
  /**
   * `strictPeerDependencies: true`, literally. Anything else — absent, `false`,
   * a string — leaves the allowance half unarmed, because with the setting off
   * removing an allowance can never fail resolution and every allowance would
   * report stale.
   */
  strictPeerDependencies: boolean;
}

/** Thrown for every fail-closed condition this module can detect. */
export class WorkspaceFileError extends Error {}

function readStringMap(doc: Document, path: string[]): Record<string, string> | null {
  const node: unknown = doc.getIn(path, true);
  if (node === undefined || node === null) return null;
  // `overrides:` with nothing under it parses as a null scalar, not as absence.
  // That is a PRESENT but empty key, and the difference matters: absent means
  // the mechanism is not in use, empty means someone emptied it.
  if (isScalar(node) && (node.value === null || node.value === undefined)) return {};
  if (!isMap(node)) {
    throw new WorkspaceFileError(`${path.join('.')} is not a mapping`);
  }
  const out: Record<string, string> = {};
  for (const item of node.items) {
    if (!isScalar(item.key)) continue;
    const key = String(item.key.value);
    const value = isScalar(item.value) ? String(item.value.value) : '';
    out[key] = value;
  }
  return out;
}

/**
 * Parse the workspace file. Throws {@link WorkspaceFileError} on anything that
 * means the checker cannot see the configuration it is supposed to police.
 */
export function parseWorkspaceFile(text: string): WorkspaceConfig {
  const doc = parseDocument(text, { keepSourceTokens: false });

  if (doc.errors.length > 0) {
    const first = doc.errors[0];
    throw new WorkspaceFileError(`unparseable YAML — ${first ? first.message : 'unknown error'}`);
  }
  if (doc.contents === null) {
    throw new WorkspaceFileError('the document is empty');
  }
  if (!isMap(doc.contents)) {
    throw new WorkspaceFileError('the document root is not a mapping');
  }

  const overrides = readStringMap(doc, ['overrides']);
  const allowedVersions = readStringMap(doc, ['peerDependencyRules', 'allowedVersions']);
  const strict: unknown = doc.getIn(['strictPeerDependencies']);

  return {
    doc,
    overrides: overrides ?? {},
    allowedVersions: allowedVersions ?? {},
    hasOverridesKey: overrides !== null,
    hasAllowedVersionsKey: allowedVersions !== null,
    strictPeerDependencies: strict === true,
  };
}

/** Serialize a document back to YAML, comments and all. */
export function serializeWorkspaceFile(doc: Document): string {
  return doc.toString();
}

/**
 * Drop the whole `overrides` key. Used only for the throwaway probe document —
 * the file is restored from its backup afterwards, so the block comment this
 * removes is never lost from the real file.
 */
export function stripOverrides(doc: Document): void {
  doc.delete('overrides');
}

/** Drop one `peerDependencyRules.allowedVersions` entry, and prune empty parents. */
export function removeAllowedVersion(doc: Document, key: string): void {
  doc.deleteIn(['peerDependencyRules', 'allowedVersions', key]);
  pruneEmpty(doc, ['peerDependencyRules', 'allowedVersions']);
  pruneEmpty(doc, ['peerDependencyRules']);
}

/** Drop one `overrides` entry, and prune the parent when it empties. */
export function removeOverride(doc: Document, key: string): void {
  doc.deleteIn(['overrides', key]);
  pruneEmpty(doc, ['overrides']);
}

function pruneEmpty(doc: Document, path: string[]): void {
  const node: unknown = doc.getIn(path, true);
  if (isMap(node) && node.items.length === 0) {
    doc.deleteIn(path);
  }
}
