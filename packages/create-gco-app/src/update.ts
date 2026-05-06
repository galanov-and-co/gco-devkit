/**
 * updateScaffold() — the main orchestrator for the `update` command.
 *
 * Step-by-step flow:
 * 1. Find project root
 * 2. Read manifest
 * 3. Get generator version from this package's package.json
 * 4. No-op if scaffold version matches generator version
 * 5. Abort if working tree is dirty
 * 6. Create update branch: gco-update/<generatorVersion>
 * 7. Regenerate managed files for each component
 * 8. Regenerate root managed files
 * 9. Bump gco-scaffold.version in manifest
 * 10. Commit changes
 * 11. Print summary
 */

import { access, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findProjectRoot } from './manifest/find.js';
import { readManifest } from './manifest/read.js';
import { writeManifest } from './manifest/write.js';
import { renderTemplate } from './engine/template.js';
import type { TemplateContext } from './engine/template.js';
import { managedFiles } from './managed-files.js';
import packageJson from '../package.json' with { type: 'json' };

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '../templates');

// ─── Types ────────────────────────────────────────────────────────────────────

export interface UpdateOptions {
  /** Working directory to start the project root search from */
  cwd?: string;
}

export interface UpdateResult {
  projectRoot: string;
  generatorVersion: string;
  previousVersion: string;
  filesRegenerated: string[];
  branch: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Strip the `.eta` extension from a path if present.
 */
function stripEta(filePath: string): string {
  return filePath.endsWith('.eta') ? filePath.slice(0, -4) : filePath;
}

/**
 * Resolve the template path for a managed file.
 * Checks for <path>.eta first; falls back to plain <path>.
 * Returns null if neither exists.
 */
async function resolveTemplatePath(templateBase: string): Promise<string | null> {
  const etaPath = `${templateBase}.eta`;
  if (await fileExists(etaPath)) return etaPath;
  if (await fileExists(templateBase)) return templateBase;
  return null;
}

/**
 * Run a git command in the given directory and return stdout.
 */
async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout;
}

// ─── Pre-flight checks ────────────────────────────────────────────────────────

async function checkDirtyTree(projectRoot: string): Promise<void> {
  const output = await git(['status', '--porcelain'], projectRoot);
  if (output.trim().length > 0) {
    throw new Error(
      'Working tree is dirty. Commit or stash changes before running update.',
    );
  }
}

// ─── File regeneration ────────────────────────────────────────────────────────

/**
 * Regenerate a single managed file from its template.
 * Returns true if the file was written, false if no template was found.
 */
async function regenerateFile(opts: {
  templateBase: string;
  destPath: string;
  context: TemplateContext;
}): Promise<boolean> {
  const { templateBase, destPath, context } = opts;

  const templatePath = await resolveTemplatePath(templateBase);
  if (templatePath === null) return false;

  const rendered = await renderTemplate(templatePath, context);
  await mkdir(path.dirname(destPath), { recursive: true });
  await writeFile(destPath, rendered, 'utf-8');

  return true;
}

/**
 * Regenerate all managed files for a single component.
 * Returns relative paths (from projectRoot) of files written.
 */
async function regenerateComponentFiles(opts: {
  projectRoot: string;
  component: { type: 'frontend' | 'worker' | 'backend' | 'd1'; name: string; path: string };
  context: TemplateContext;
}): Promise<string[]> {
  const { projectRoot, component, context } = opts;
  const componentTemplateDir = path.join(TEMPLATES_DIR, 'components', component.type);
  const componentDestDir = path.join(projectRoot, component.path);

  const files = managedFiles.components[component.type];
  const written: string[] = [];

  for (const managedFile of files) {
    // Skip directory entries (trailing slash)
    if (managedFile.endsWith('/')) continue;

    const templateBase = path.join(componentTemplateDir, managedFile);
    const destPath = path.join(componentDestDir, managedFile);

    const written_ = await regenerateFile({ templateBase, destPath, context });
    if (written_) {
      written.push(path.join(component.path, managedFile));
    }
  }

  return written;
}

/**
 * Map from the managed-files root list entry to the template source path.
 *
 * Root managed files use the following mapping:
 * - `package.json`             → templates/root/package.json.eta  (skip — manifest owns this)
 * - `.github/workflows/foo.yml` → templates/root/github/workflows/foo.yml(.eta)
 * - `other`                    → templates/root/other(.eta)
 */
function rootTemplateBase(managedFile: string): string {
  if (managedFile.startsWith('.github/')) {
    // .github/foo/bar → templates/root/github/foo/bar
    const relative = managedFile.slice('.github/'.length);
    return path.join(TEMPLATES_DIR, 'root', 'github', relative);
  }
  return path.join(TEMPLATES_DIR, 'root', managedFile);
}

/**
 * Regenerate all root managed files.
 * Returns relative paths (from projectRoot) of files written.
 */
async function regenerateRootFiles(opts: {
  projectRoot: string;
  context: TemplateContext;
}): Promise<string[]> {
  const { projectRoot, context } = opts;
  const written: string[] = [];

  for (const managedFile of managedFiles.root) {
    // Skip package.json — the manifest updater handles this separately
    if (managedFile === 'package.json') continue;
    // Skip directory entries
    if (managedFile.endsWith('/')) continue;

    const templateBase = rootTemplateBase(managedFile);
    // Template path may have .eta suffix; dest path is plain
    const templatePath = await resolveTemplatePath(templateBase);
    if (templatePath === null) continue;

    const destRelPath = stripEta(managedFile);
    const finalDestPath = path.join(projectRoot, destRelPath);

    const rendered = await renderTemplate(templatePath, context);
    await mkdir(path.dirname(finalDestPath), { recursive: true });
    await writeFile(finalDestPath, rendered, 'utf-8');

    written.push(destRelPath);
  }

  return written;
}

// ─── Main orchestrator ────────────────────────────────────────────────────────

export async function updateScaffold(opts: UpdateOptions = {}): Promise<UpdateResult> {
  const startDir = opts.cwd ?? process.cwd();

  // 1. Find project root
  const projectRoot = await findProjectRoot(startDir);

  // 2. Read manifest
  const manifest = await readManifest(projectRoot);

  // 3. Get generator version
  const generatorVersion = packageJson.version;
  const previousVersion = manifest.gcoScaffold.version;

  // 4. No-op when versions match
  // Version comparison runs before dirty-tree check: a no-op (versions already equal)
  // is always safe regardless of working tree state.
  if (previousVersion === generatorVersion) {
    console.log(`Already at version ${generatorVersion}, nothing to do.`);
    return {
      projectRoot,
      generatorVersion,
      previousVersion,
      filesRegenerated: [],
      branch: '',
    };
  }

  // 5. Dirty tree check
  await checkDirtyTree(projectRoot);

  // 6. Create update branch
  const branch = `gco-update/${generatorVersion}`;
  await git(['checkout', '-b', branch], projectRoot);

  // 7–10. Regenerate, bump version, commit — with rollback on failure
  const filesRegenerated: string[] = [];

  try {
    // 7 & 8. Regenerate managed files
    const { components } = manifest.gcoScaffold;

    // Detect whether e2e/ exists in the project root
    const hasE2e = existsSync(path.join(projectRoot, 'e2e'));

    // Build context for root-level files (no specific component)
    const rootContext: TemplateContext = {
      projectName: manifest.name,
      org: manifest.gcoScaffold.org,
      orgRepo: `${manifest.gcoScaffold.org}/${manifest.name}`,
      domain: manifest.gcoScaffold.domain,
      components,
      hasComponentType: {
        frontend: components.some((c) => c.type === 'frontend'),
        worker: components.some((c) => c.type === 'worker'),
        backend: components.some((c) => c.type === 'backend'),
        d1: components.some((c) => c.type === 'd1'),
        e2e: hasE2e,
      },
    };

    // Regenerate root managed files
    const rootFiles = await regenerateRootFiles({ projectRoot, context: rootContext });
    filesRegenerated.push(...rootFiles);

    // Regenerate each component's managed files
    for (const component of components) {
      const componentContext: TemplateContext = {
        ...rootContext,
        componentName: component.name,
        componentPath: component.path,
      };

      const componentFiles = await regenerateComponentFiles({
        projectRoot,
        component,
        context: componentContext,
      });
      filesRegenerated.push(...componentFiles);
    }

    // Regenerate e2e managed files if the e2e/ directory exists
    const e2eDir = path.join(projectRoot, 'e2e');
    if (await fileExists(e2eDir)) {
      const e2eTemplateDir = path.join(TEMPLATES_DIR, 'e2e');
      for (const managedFile of managedFiles.e2e) {
        // Skip directory entries (trailing slash)
        if (managedFile.endsWith('/')) continue;

        const templateBase = path.join(e2eTemplateDir, managedFile);
        const destPath = path.join(e2eDir, managedFile);

        const written_ = await regenerateFile({ templateBase, destPath, context: rootContext });
        if (written_) {
          filesRegenerated.push(path.join('e2e', managedFile));
        }
      }
    }

    // 9. Bump version in manifest
    const updatedManifest = {
      ...manifest,
      gcoScaffold: {
        ...manifest.gcoScaffold,
        version: generatorVersion,
      },
    };
    await writeManifest(projectRoot, updatedManifest);
    filesRegenerated.push('package.json');

    // 10. Commit — use --no-verify to bypass project hooks on scaffold-generated files
    await git(['add', '-A'], projectRoot);
    await git(
      ['commit', '--no-verify', '-m', `chore: update scaffold to create-gco-app@${generatorVersion}`],
      projectRoot,
    );
  } catch (err) {
    // Attempt rollback: switch back to original branch and delete the update branch
    try {
      await git(['checkout', '-'], projectRoot);
      await git(['branch', '-D', `gco-update/${generatorVersion}`], projectRoot);
    } catch {
      // rollback best-effort
    }
    throw err;
  }

  // 11. Summary output
  console.log(`\nScaffold updated: ${previousVersion} → ${generatorVersion}`);
  console.log(`Branch: ${branch}`);
  console.log(`\nFiles regenerated (${filesRegenerated.length}):`);
  for (const f of filesRegenerated) {
    console.log(`  ${f}`);
  }
  console.log(`\nReview changes with: git diff HEAD~1`);

  return {
    projectRoot,
    generatorVersion,
    previousVersion,
    filesRegenerated,
    branch,
  };
}
