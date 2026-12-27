/**
 * `packages/ui-library/`: the components, styles and fonts every website of a project shares. A project gets it with
 * its first website, and from then on it is the project's own: no later command writes there.
 */
import { existsSync } from 'node:fs';
import { cp, readFile, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../../engine/template.js';
import { writtenCatalogNames } from '../catalog-names.js';
import { templateDestPath } from '../template-path.js';
import { TEMPLATES_DIR } from '../templates-dir.js';
import { updateWorkspacePackage } from './workspace.js';

/** Project-relative directory of the shared UI library. */
export const UI_LIBRARY_DIR = 'packages/ui-library';

const TEMPLATE_DIR = path.join(TEMPLATES_DIR, 'components', 'ui-library');

/** Whether adding `component` to a project of `before` brings the library: the first website, and no directory there. */
export function bringsUiLibrary(projectRoot: string, component: Component, before: readonly Component[]): boolean {
  return (
    component.type === 'website' &&
    !before.some((c) => c.type === 'website') &&
    !existsSync(path.join(projectRoot, UI_LIBRARY_DIR))
  );
}

/** Whether the project has the library, told by the config its CI workflow runs: another library there has none. */
export function hasUiLibrary(projectRoot: string): boolean {
  return existsSync(path.join(projectRoot, UI_LIBRARY_DIR, 'visual', 'playwright.config.ts'));
}

/** The default-catalog names the library's `package.json` holds. */
export async function uiLibraryCatalogNames(): Promise<string[]> {
  return writtenCatalogNames(await readFile(path.join(TEMPLATE_DIR, 'package.json'), 'utf-8'));
}

/** Write the library and register it in `pnpm-workspace.yaml`. Returns the project-relative paths written. */
export async function writeUiLibrary(projectRoot: string): Promise<string[]> {
  const dest = path.join(projectRoot, UI_LIBRARY_DIR);
  await cp(TEMPLATE_DIR, dest, { recursive: true });
  const written: string[] = [];
  for (const entry of await readdir(dest, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const from = path.join(entry.parentPath, entry.name);
    const to = templateDestPath(from);
    if (to !== from) await rename(from, to);
    written.push(path.relative(projectRoot, to));
  }
  await updateWorkspacePackage(projectRoot, UI_LIBRARY_DIR);
  return written.sort();
}
