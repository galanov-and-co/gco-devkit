import { readdir, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderTemplate } from '../../engine/template.js';
import type { Component, TemplateContext } from '../../engine/template.js';
import { templateDestPath } from '../template-path.js';
import { resolveBoundDatabases } from '../../manifest/bindings.js';
import { hasMobileComponent } from '../../dependencies/named-catalogs.js';
import {
  RELEASE_BEGIN_MARK,
  RELEASE_END_MARK,
  WHOLE_FILE_MARK,
  isReleaseEndMark,
} from '../../generated/marks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const _candidateDeep = path.resolve(__dirname, '../../../templates');
const TEMPLATES_DIR = existsSync(_candidateDeep)
  ? _candidateDeep
  : path.resolve(__dirname, '../../templates');

type WorkflowType = Component['type'];

const COMPONENT_WORKFLOW_TYPES: WorkflowType[] = [
  'website',
  'worker',
  'go',
  'mobile',
];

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
  return results.sort();
}

function hasComponent(
  components: Component[],
  type: Component['type'],
): boolean {
  return components.some((component) => component.type === type);
}

function shouldRenderCommonWorkflow(
  fileName: string,
  components: Component[],
  databases: NonNullable<TemplateContext['databases']>,
): boolean {
  // The staging deploy release.yml dispatches: rendered exactly when release.yml's
  // `shipsArtifacts` emits its `deploy-staging` job (a non-mobile component or a Postgres
  // database ships, or no mobile app is present at all).
  if (fileName === 'deploy-staging.yml.eta') {
    const ships =
      components.some((component) => component.type !== 'mobile') ||
      databases.some((database) => database.type === 'postgres');
    return ships || !hasMobileComponent(components);
  }
  if (fileName === 'openapi-ci.yml.eta') {
    return hasComponent(components, 'go') || hasComponent(components, 'worker');
  }
  // The adoptable-SDK notifier. It reads the workspace-level `catalogs.expo`
  // block, and it belongs in `common/` rather than `mobile/` precisely because
  // that block is workspace-level: `mobile/` renders once per component, so
  // every copy would read the same catalog and reconcile the same sticky issue,
  // giving N identical issues or N racing writers on one.
  //
  // This calls `hasMobileComponent` rather than re-deriving the same test
  // locally, because the emission of `catalogs.expo` calls it too and
  // `gco-doctor`'s `expo-notifier` rule (H1) errors on any workspace where the
  // two disagree. They previously disagreed: the catalog was emitted
  // unconditionally while this arm was mobile-gated, so every non-mobile
  // scaffold was born failing a required check. Keep them on one function.
  if (fileName === 'expo-adoptable.yml.eta') {
    return hasMobileComponent(components);
  }
  return true;
}

function componentWorkflowFileName(
  component: Component,
  templateRelPath: string,
): string {
  const baseName = templateDestPath(path.basename(templateRelPath));
  return `${component.type}-${component.name}-${baseName}`;
}

function typeWorkflowFileName(
  type: WorkflowType,
  templateRelPath: string,
): string {
  const baseName = templateDestPath(path.basename(templateRelPath));
  return `${type}-${baseName}`;
}

function buildWorkflowContext(
  context: TemplateContext,
  components: Component[],
): TemplateContext {
  return {
    ...context,
    components,
    hasComponentType: {
      ...context.hasComponentType,
      website: hasComponent(components, 'website'),
      worker: hasComponent(components, 'worker'),
      go: hasComponent(components, 'go'),
    },
  };
}

/** The one workflow file whose generated part is a region, not the whole file. */
const RELEASE_WORKFLOW = 'release.yml';

/**
 * The text an existing `release.yml` holds after its end mark: a product's own jobs.
 * Empty when the file is absent or holds no end mark, so such a file is written whole.
 */
async function textAfterReleaseEnd(destPath: string): Promise<string> {
  let existing: string;
  try {
    existing = await readFile(destPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
  const lines = existing.split('\n');
  const end = lines.findIndex(isReleaseEndMark);
  if (end === -1) return '';
  return lines.slice(end + 1).join('\n');
}

/**
 * Write one rendered workflow file with its mark: the whole-file mark on line 1, or, for
 * `release.yml`, whose template renders its own begin and end marks, the existing file's
 * text after its end mark appended unchanged.
 */
async function writeWorkflow(destPath: string, destRelPath: string, rendered: string): Promise<void> {
  await mkdir(path.dirname(destPath), { recursive: true });
  if (destRelPath === RELEASE_WORKFLOW) {
    const kept = await textAfterReleaseEnd(destPath);
    await writeFile(destPath, rendered + kept, 'utf-8');
    return;
  }
  await writeFile(destPath, `${WHOLE_FILE_MARK}\n${rendered}`, 'utf-8');
}

/**
 * Render GitHub workflow templates from `templates/.github/workflows/` into
 * `<projectRoot>/.github/workflows/`.
 *
 * Layout conventions:
 * - `common/` renders once (e2e/release/renovate/etc.), with a small feature
 *   gate for openapi.
 * - `{website,worker,go}/ci-like.yml.eta` renders once per component.
 * - `{worker,go}/deploy.yml.eta` renders once per component type.
 * - `{d1,postgres}/ci.yml.eta` renders once per database resource of its type.
 *
 * Every file carries its mark (`src/generated/marks.ts`): `release.yml` is generated
 * from line 1 through its end mark, and keeps what an existing copy holds after it;
 * every other file opens with the whole-file mark.
 */
export async function renderWorkflows(
  projectRoot: string,
  context: TemplateContext,
): Promise<string[]> {
  const components = context.components ?? [];
  const workflowContext = buildWorkflowContext(context, components);
  const workflowsTemplateDir = path.join(TEMPLATES_DIR, '.github', 'workflows');
  const workflowsDestDir = path.join(projectRoot, '.github', 'workflows');

  await mkdir(workflowsDestDir, { recursive: true });

  const written: string[] = [];

  const commonDir = path.join(workflowsTemplateDir, 'common');
  for (const relPath of await collectFiles(commonDir)) {
    if (!shouldRenderCommonWorkflow(relPath, components, context.databases ?? [])) {
      continue;
    }

    const srcPath = path.join(commonDir, relPath);
    const destRelPath = templateDestPath(relPath);
    const destPath = path.join(workflowsDestDir, destRelPath);
    const rendered = await renderTemplate(srcPath, {
      ...workflowContext,
      workflowFileName: destRelPath,
      ...(destRelPath === RELEASE_WORKFLOW
        ? { releaseMarks: { begin: RELEASE_BEGIN_MARK, end: RELEASE_END_MARK } }
        : {}),
    });

    await writeWorkflow(destPath, destRelPath, rendered);
    written.push(path.join('.github', 'workflows', destRelPath));
  }

  for (const type of COMPONENT_WORKFLOW_TYPES) {
    const typeComponents = components.filter((component) => component.type === type);
    if (typeComponents.length === 0) continue;

    const typeDir = path.join(workflowsTemplateDir, type);
    for (const relPath of await collectFiles(typeDir)) {
      if (relPath === 'deploy.yml.eta') {
        const destRelPath = typeWorkflowFileName(type, relPath);
        const srcPath = path.join(typeDir, relPath);
        const destPath = path.join(workflowsDestDir, destRelPath);
        const rendered = await renderTemplate(srcPath, {
          ...workflowContext,
          workflowFileName: destRelPath,
        });

        await writeWorkflow(destPath, destRelPath, rendered);
        written.push(path.join('.github', 'workflows', destRelPath));
        continue;
      }

      for (const component of typeComponents) {
        const destRelPath = componentWorkflowFileName(component, relPath);
        const srcPath = path.join(typeDir, relPath);
        const destPath = path.join(workflowsDestDir, destRelPath);
        const rendered = await renderTemplate(srcPath, {
          ...workflowContext,
          componentName: component.name,
          componentPath: component.path,
          componentDatabases: resolveBoundDatabases(component, context.databases ?? []),
          workflowFileName: destRelPath,
        });

        await writeWorkflow(destPath, destRelPath, rendered);
        written.push(path.join('.github', 'workflows', destRelPath));
      }
    }
  }

  // Databases: one thin-caller CI workflow per d1 or postgres resource. A
  // database is a resource, not a `component`, so it is emitted from
  // `context.databases` rather than the component loop. Filename mirrors the
  // component convention (`<type>-<name>-ci.yml`), e.g. `d1-main-ci.yml`.
  for (const dbType of ['d1', 'postgres'] as const) {
    const typeDatabases = (context.databases ?? []).filter((db) => db.type === dbType);
    if (typeDatabases.length === 0) continue;
    const dbDir = path.join(workflowsTemplateDir, dbType);
    for (const relPath of await collectFiles(dbDir)) {
      for (const database of typeDatabases) {
        const baseName = templateDestPath(path.basename(relPath));
        const destRelPath = `${dbType}-${database.name}-${baseName}`;
        const srcPath = path.join(dbDir, relPath);
        const destPath = path.join(workflowsDestDir, destRelPath);
        const rendered = await renderTemplate(srcPath, {
          ...workflowContext,
          componentName: database.name,
          componentPath: database.path,
          workflowFileName: destRelPath,
        });

        await writeWorkflow(destPath, destRelPath, rendered);
        written.push(path.join('.github', 'workflows', destRelPath));
      }
    }
  }

  return written;
}
