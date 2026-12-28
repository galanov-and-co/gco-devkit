/**
 * `e2e/` — the Playwright suite over the whole stack. Its tests open a website or ask a public API, so it arrives, with
 * its CI workflow, with the first component that serves one: `create` renders it with the root files, and `add` through
 * `renderE2ePackage`.
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { publicBackends } from '../../engine/api-prefix.js';
import { renderTemplate, type Component, type TemplateContext } from '../../engine/template.js';
import { writtenCatalogNames } from '../catalog-names.js';
import { templateDestPath } from '../template-path.js';
import { TEMPLATES_DIR } from '../templates-dir.js';
import { updateWorkspacePackage } from './workspace.js';

/** Project-relative directory of the suite, and its directory in the root templates. */
export const E2E_DIR = 'e2e';
const TEMPLATE_DIR = path.join(TEMPLATES_DIR, 'root', E2E_DIR);

/** Whether a project of `components` serves anything the suite can test: a website, or an API with a public address. */
export function servesE2e(components: readonly Pick<Component, 'type' | 'name' | 'role' | 'area' | 'internal'>[]): boolean {
  return components.some(({ type }) => type === 'website') || publicBackends(components).length > 0;
}

/**
 * Whether adding a component to `before` brings the suite: the project served nothing until now and has no `e2e/` of
 * its own. A project that served something and has none deleted it.
 */
export function bringsE2e(projectRoot: string, before: readonly Component[], after: readonly Component[]): boolean {
  return !servesE2e(before) && servesE2e(after) && !existsSync(path.join(projectRoot, E2E_DIR));
}

/** The default-catalog names the suite's `package.json` holds. */
export async function e2eCatalogNames(context: TemplateContext): Promise<string[]> {
  return writtenCatalogNames(await renderTemplate(path.join(TEMPLATE_DIR, 'package.json.eta'), context));
}

/** Write the suite as `create` does and register it first in `pnpm-workspace.yaml`. Returns the project-relative paths written. */
export async function renderE2ePackage(projectRoot: string, context: TemplateContext): Promise<string[]> {
  const written: string[] = [];
  const entries = await readdir(TEMPLATE_DIR, { recursive: true, withFileTypes: true });
  for (const entry of entries.filter((e) => e.isFile() && e.name !== '.gitkeep')) {
    const src = path.join(entry.parentPath, entry.name);
    const rel = templateDestPath(path.join(E2E_DIR, path.relative(TEMPLATE_DIR, src)));
    const dest = path.join(projectRoot, rel);
    await mkdir(path.dirname(dest), { recursive: true });
    if (src.endsWith('.eta')) await writeFile(dest, await renderTemplate(src, context), 'utf-8');
    else await copyFile(src, dest);
    written.push(rel);
  }
  await updateWorkspacePackage(projectRoot, E2E_DIR, { first: true });
  return written.sort();
}
