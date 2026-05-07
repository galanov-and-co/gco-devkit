import { readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderTemplate } from '../engine/template.js';
import type { TemplateContext, Component } from '../engine/template.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// When run as source (vitest): __dirname = src/scaffold/ → ../../templates = <pkg-root>/templates ✓
// When bundled (tsup → dist/index.js): __dirname = dist/ → ../../templates = <wrong> so fall
// back to ../templates = <pkg-root>/templates ✓
// We detect the environment by checking which path exists.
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
  /** GitHub workflow files written to .github/workflows/ (relative to project root) */
  workflowFiles: string[];
}

/**
 * Scaffold a component from its template directory into `projectRoot`.
 *
 * Component files go to `<projectRoot>/<component.path>/`.
 * Files inside `github-workflows/` in the template go to `<projectRoot>/.github/workflows/`.
 */
export async function scaffoldComponent(
  projectRoot: string,
  component: Component,
  context: TemplateContext,
): Promise<ScaffoldResult> {
  const templateDir = path.join(TEMPLATES_DIR, 'components', component.type);
  const componentDestDir = path.join(projectRoot, component.path);
  const workflowsDestDir = path.join(projectRoot, '.github', 'workflows');

  const allFiles = await collectFiles(templateDir);

  const componentFiles: string[] = [];
  const workflowFiles: string[] = [];

  for (const relPath of allFiles) {
    const srcPath = path.join(templateDir, relPath);
    const rendered = await renderTemplate(srcPath, context);

    if (relPath.startsWith('github-workflows/')) {
      // Strip the github-workflows/ prefix and render into .github/workflows/
      const wfRelPath = relPath.slice('github-workflows/'.length);
      const destRelPath = stripEtaExtension(wfRelPath);
      const destPath = path.join(workflowsDestDir, destRelPath);

      await mkdir(path.dirname(destPath), { recursive: true });
      await writeFile(destPath, rendered, 'utf-8');

      workflowFiles.push(path.join('.github', 'workflows', destRelPath));
    } else {
      const destRelPath = stripEtaExtension(relPath);
      const destPath = path.join(componentDestDir, destRelPath);

      await mkdir(path.dirname(destPath), { recursive: true });
      await writeFile(destPath, rendered, 'utf-8');

      componentFiles.push(path.join(component.path, destRelPath));
    }
  }

  return { componentFiles, workflowFiles };
}
