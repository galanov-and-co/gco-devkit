import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import type { Component } from '../../engine/template.js';
import type { DatabaseResource } from '../../manifest/read.js';
import { getDependencySources } from '../../dependencies/sources.js';
import { MOBILE_ONLY_CATALOGS } from '../../dependencies/named-catalogs.js';

async function readOrCreateWorkspaceDoc(wsPath: string): Promise<yaml.Document> {
  if (existsSync(wsPath)) {
    const content = await readFile(wsPath, 'utf-8');
    return yaml.parseDocument(content);
  }
  return yaml.parseDocument('packages: []\n');
}

async function appendWorkspacePackage(wsPath: string, packagePath: string): Promise<void> {
  const doc = await readOrCreateWorkspaceDoc(wsPath);

  let packages = doc.get('packages');
  if (!packages || !(packages instanceof yaml.YAMLSeq)) {
    doc.set('packages', new yaml.YAMLSeq());
    packages = doc.get('packages');
  }

  const packageSeq = packages as yaml.YAMLSeq;
  const existing = packageSeq.items.map((item) =>
    item instanceof yaml.Scalar ? String(item.value) : String(item),
  );

  if (!existing.includes(packagePath)) {
    packageSeq.add(new yaml.Scalar(packagePath));
  }

  await writeFile(wsPath, doc.toString(), 'utf-8');
}

/**
 * Append an arbitrary workspace package path to `pnpm-workspace.yaml` if not
 * already present. Used for static root packages (`packages/openapi`) that are
 * neither components nor DB resources.
 */
export async function updateWorkspacePackage(
  projectRoot: string,
  packagePath: string,
): Promise<void> {
  await appendWorkspacePackage(
    path.join(projectRoot, 'pnpm-workspace.yaml'),
    packagePath,
  );
}

/**
 * Append a workspace package path to `pnpm-workspace.yaml` if not already present.
 * No-op for Go components (they are not pnpm packages).
 */
export async function updateWorkspace(
  projectRoot: string,
  component: Component,
): Promise<void> {
  if (component.type === 'go') return;
  await appendWorkspacePackage(
    path.join(projectRoot, 'pnpm-workspace.yaml'),
    component.path,
  );
}

/**
 * Add the mobile-only named catalogs (`expo`, `mobile`) to an existing
 * workspace when a mobile component arrives via `add`.
 *
 * WHY THIS EXISTS AT ALL. `create` renders `pnpm-workspace.yaml` once, deriving
 * the named catalogs from the components it was asked for, and `add` never
 * re-renders that file — it amends the YAML document. So a project created
 * without mobile carries no `catalogs.expo`, and `add mobile` has to put it
 * there or the component it just wrote references `catalog:expo` (24 keys) and
 * `catalog:mobile` (6) that the workspace does not declare. That failure is
 * fail-CLOSED — `pnpm install` refuses an unresolvable catalog reference rather
 * than resolving it to something wrong — but it is still a broken path, and it
 * is the cost of gating the emission rather than shipping the catalog to
 * everyone and calling it inert.
 *
 * DO NOT DELETE THIS AS REDUNDANT WITH THE RENDER PATH. It is not: the render
 * path runs once, at `create`, and `add` never re-runs it. The two writers are
 * deliberate, and the argument for accepting a second one is the direction it
 * fails in. `PEER_ALLOWANCES` in `dependencies/sources.ts` faces the same choice
 * and decides the OTHER way for a reason worth reading before changing either:
 * a missed peer-allowance amendment fails OPEN — an install that resolves when
 * it should not — so the allowances ship into every project unconditionally and
 * are documented as inert without a mobile app. A missed catalog amendment fails
 * CLOSED, loudly, at install. Fail-open is what makes a second writer unaffordable;
 * fail-closed is what makes this one affordable. That asymmetry, not taste, is
 * why the two cases look inconsistent and are not.
 *
 * The pair is what matters: the notifier's caller is re-rendered from the
 * updated component list by `renderWorkflows` on the same `add`, so the catalog
 * has to appear on the same call for `gco-doctor`'s `expo-notifier` rule to stay
 * satisfied. Idempotent — an existing catalog of either name is left exactly as
 * the project has it, so a project that has edited a pin keeps its edit.
 */
export async function ensureNamedCatalogs(
  projectRoot: string,
  component: Component,
): Promise<void> {
  if (component.type !== 'mobile') return;

  const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
  const doc = await readOrCreateWorkspaceDoc(wsPath);
  const { catalogs } = await getDependencySources();

  let changed = false;
  for (const name of MOBILE_ONLY_CATALOGS) {
    const entries = catalogs[name];
    if (!entries || Object.keys(entries).length === 0) continue;
    if (doc.getIn(['catalogs', name]) !== undefined) continue;
    doc.setIn(['catalogs', name], entries);
    changed = true;
  }

  if (changed) await writeFile(wsPath, doc.toString(), 'utf-8');
}

/**
 * Append a DB resource path to `pnpm-workspace.yaml` if not already present.
 * Both D1 and postgres DB resources join the workspace — postgres needs
 * workspace membership so its Dockerfile can resolve `catalog:` deps and
 * use `pnpm install --filter @postgres/<name>`.
 */
export async function updateWorkspaceForDatabase(
  projectRoot: string,
  db: DatabaseResource,
): Promise<void> {
  await appendWorkspacePackage(
    path.join(projectRoot, 'pnpm-workspace.yaml'),
    db.path,
  );
}
