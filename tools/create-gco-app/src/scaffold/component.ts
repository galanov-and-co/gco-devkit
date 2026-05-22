import {
  readdir,
  mkdir,
  writeFile,
  copyFile,
  symlink,
  lstat,
  readlink,
} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderTemplate } from '../engine/template.js';
import type { TemplateContext, Component } from '../engine/template.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
import { existsSync } from 'node:fs';
const _candidateDeep = path.resolve(__dirname, '../../templates');
const TEMPLATES_DIR = existsSync(_candidateDeep)
  ? _candidateDeep
  : path.resolve(__dirname, '../templates');

/**
 * Recursively collect all file paths inside a directory.
 * Returns paths relative to `dir`.
 */
async function collectFiles(dir: string): Promise<string[]> {
  const results: string[] = [];

  async function walk(current: string, rel: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
      const entryAbs = path.join(current, entry.name);

      if (entry.isDirectory()) {
        await walk(entryAbs, entryRel);
      } else {
        results.push(entryRel);
      }
    }
  }

  await walk(dir, '');
  return results;
}

/**
 * Strip the `.eta` extension from a filename if present.
 * e.g. `package.json.eta` → `package.json`
 */
function stripEtaExtension(filePath: string): string {
  return filePath.endsWith('.eta') ? filePath.slice(0, -4) : filePath;
}

export interface ScaffoldResult {
  /** Files written to the component directory (relative to project root) */
  componentFiles: string[];
}

/**
 * Scaffold a component from its template directory into `projectRoot`.
 *
 * Component files go to `<projectRoot>/<component.path>/`.
 */
export async function scaffoldComponent(
  projectRoot: string,
  component: Component,
  context: TemplateContext,
): Promise<ScaffoldResult> {
  const templateDir = path.join(TEMPLATES_DIR, 'components', component.type);
  const componentDestDir = path.join(projectRoot, component.path);

  const allFiles = await collectFiles(templateDir);

  const componentFiles: string[] = [];

  for (const relPath of allFiles) {
    const srcPath = path.join(templateDir, relPath);
    const destRelPath = stripEtaExtension(relPath);
    const destPath = path.join(componentDestDir, destRelPath);

    await mkdir(path.dirname(destPath), { recursive: true });

    // Skip .gitkeep — component root dirs are populated with real files, so
    // an empty `.gitkeep` next to `src/`, `cmd/`, etc. is just noise.
    // Database scaffolder keeps `.gitkeep` because `migrations/` is empty.
    if (path.basename(relPath) === '.gitkeep') {
      continue;
    }

    const srcStat = await lstat(srcPath);
    if (srcStat.isSymbolicLink()) {
      await symlink(await readlink(srcPath), destPath);
    } else if (relPath.endsWith('.eta')) {
      const rendered = await renderTemplate(srcPath, context);
      await writeFile(destPath, rendered, 'utf-8');
    } else {
      await copyFile(srcPath, destPath);
    }

    componentFiles.push(path.join(component.path, destRelPath));
  }

  return { componentFiles };
}

/**
 * Re-render the component's `.eta` templates in place, leaving static files
 * untouched. Used by binding-change flows so worker-side wrangler.toml,
 * package.json, env.ts, etc. pick up the new `componentDatabases` iteration
 * without clobbering user customizations to static files.
 */
export async function rescaffoldComponentEta(
  projectRoot: string,
  component: Component,
  context: TemplateContext,
): Promise<string[]> {
  const templateDir = path.join(TEMPLATES_DIR, 'components', component.type);
  const componentDestDir = path.join(projectRoot, component.path);

  const allFiles = await collectFiles(templateDir);
  const rendered: string[] = [];

  for (const relPath of allFiles) {
    if (!relPath.endsWith('.eta')) continue;

    const srcPath = path.join(templateDir, relPath);
    const destRelPath = stripEtaExtension(relPath);
    const destPath = path.join(componentDestDir, destRelPath);

    await mkdir(path.dirname(destPath), { recursive: true });
    const renderedContent = await renderTemplate(srcPath, context);
    await writeFile(destPath, renderedContent, 'utf-8');
    rendered.push(path.join(component.path, destRelPath));
  }

  return rendered;
}
