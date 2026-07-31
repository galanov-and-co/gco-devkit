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
import { templateDestPath } from './template-path.js';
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
    const destRelPath = templateDestPath(relPath);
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
 * The frontend templates whose rendered output depends on how many FRONTEND
 * components the project has — i.e. everything that follows the Astro `base`.
 *
 * A project's sole frontend serves at `/`; two or more each serve at
 * `/<componentName>/`. `addComponent` renders each component against the graph
 * as it stood at that moment, so the first frontend is always rendered as the
 * sole one and has to be re-rendered when a second arrives. This list is what
 * gets re-rendered — deliberately NOT the component's whole `.eta` set, which
 * would also overwrite `package.json`, `index.astro` and `BaseLayout.astro`.
 *
 * Paths are relative to `templates/components/frontend/`.
 *
 * DO NOT hand-maintain this against a grep. `frontend-base.test.ts` renders
 * every frontend `.eta` under a sole-frontend and a multi-frontend context and
 * asserts the set that differs is exactly this list — so a new base-dependent
 * branch in any frontend template fails the unit suite until it is listed here,
 * and an entry that no longer differs fails too.
 */
export const FRONTEND_BASE_DEPENDENT_ETA: readonly string[] = [
  '.axe.json.eta',
  '.lighthouserc.cjs.eta',
  'astro.config.ts.eta',
  'playwright.vrt.config.ts.eta',
  'psi.config.json.eta',
  'public/robots.txt.eta',
  'tests/vrt/home.vrt.test.ts.eta',
];

/**
 * Re-render a named subset of a component's `.eta` templates in place.
 *
 * Narrower than `rescaffoldComponentEta`: the caller names exactly which
 * templates to re-render, so a graph change that only affects a handful of
 * generated files does not clobber the rest of the component. Unknown template
 * paths throw rather than being skipped — a silently-ignored path is how a
 * re-render list rots into a no-op.
 */
export async function rescaffoldComponentEtaFiles(
  projectRoot: string,
  component: Component,
  context: TemplateContext,
  templateRelPaths: readonly string[],
): Promise<string[]> {
  const templateDir = path.join(TEMPLATES_DIR, 'components', component.type);
  const componentDestDir = path.join(projectRoot, component.path);

  const rendered: string[] = [];

  for (const relPath of templateRelPaths) {
    const srcPath = path.join(templateDir, relPath);
    if (!existsSync(srcPath)) {
      throw new Error(
        `Cannot re-render "${relPath}" for ${component.type}/${component.name}: ` +
          `no such template under ${templateDir}.`,
      );
    }

    const destRelPath = templateDestPath(relPath);
    const destPath = path.join(componentDestDir, destRelPath);

    await mkdir(path.dirname(destPath), { recursive: true });
    await writeFile(destPath, await renderTemplate(srcPath, context), 'utf-8');
    rendered.push(path.join(component.path, destRelPath));
  }

  return rendered;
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
    const destRelPath = templateDestPath(relPath);
    const destPath = path.join(componentDestDir, destRelPath);

    await mkdir(path.dirname(destPath), { recursive: true });
    const renderedContent = await renderTemplate(srcPath, context);
    await writeFile(destPath, renderedContent, 'utf-8');
    rendered.push(path.join(component.path, destRelPath));
  }

  return rendered;
}
