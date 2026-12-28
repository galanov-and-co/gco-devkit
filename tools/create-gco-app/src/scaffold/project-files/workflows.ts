import { readdir, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { componentTypesPresent, renderTemplate, roleContext } from '../../engine/template.js';
import type { Component, TemplateContext } from '../../engine/template.js';
import { templateDestPath } from '../template-path.js';
import { hasUiLibrary } from './ui-library.js';
import { resolveBoundDatabases, typedBindings } from '../../manifest/bindings.js';
import { hasMobileComponent } from '../../dependencies/named-catalogs.js';
import type { DatabaseResource } from '../../manifest/read.js';
import { RELEASE_BEGIN_MARK, RELEASE_END_MARK } from '../../generated/marks.js';
import {
  RELEASE_WORKFLOW,
  mergeWorkflow,
  unmarkedWorkflowError,
  workflowMarkProblem,
} from '../../generated/workflow.js';
import { servesE2e } from './e2e-package.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const _candidateDeep = path.resolve(__dirname, '../../../templates');
const TEMPLATES_DIR = existsSync(_candidateDeep)
  ? _candidateDeep
  : path.resolve(__dirname, '../../templates');

type WorkflowType = Component['type'];

const COMPONENT_WORKFLOW_TYPES: WorkflowType[] = ['website', 'worker', 'go', 'mobile'];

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

function shouldRenderCommonWorkflow(
  fileName: string,
  components: Component[],
  databases: NonNullable<TemplateContext['databases']>,
): boolean {
  // The staging deploy release.yml dispatches: rendered exactly when release.yml's
  // `shipsArtifacts` emits its `deploy-staging` job (a non-mobile component or a Postgres
  // database ships).
  if (fileName === 'deploy-staging.yml.eta') {
    return (
      components.some((component) => component.type !== 'mobile') ||
      databases.some((database) => database.type === 'postgres')
    );
  }
  // It runs `e2e/`, which a project that serves nothing does not have.
  if (fileName === 'e2e-ci.yml.eta') return servesE2e(components);
  if (fileName === 'openapi-ci.yml.eta') {
    const present = componentTypesPresent(components);
    return present.go || present.worker;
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

function componentWorkflowFileName(component: Component, templateRelPath: string): string {
  const baseName = templateDestPath(path.basename(templateRelPath));
  return `${component.type}-${component.name}-${baseName}`;
}

function typeWorkflowFileName(type: WorkflowType, templateRelPath: string): string {
  const baseName = templateDestPath(path.basename(templateRelPath));
  return `${type}-${baseName}`;
}

function buildWorkflowContext(context: TemplateContext, components: Component[]): TemplateContext {
  return {
    ...context,
    components,
    hasComponentType: { ...context.hasComponentType, ...componentTypesPresent(components) },
  };
}

/** One workflow file `renderWorkflows` writes: its template and the context it renders with. */
interface PlannedWorkflow {
  /** The file's name under `.github/workflows/`. */
  name: string;
  templatePath: string;
  context: TemplateContext;
}

/**
 * Every workflow file create-gco-app writes for `context`'s components and databases, in write order, with the shared
 * UI library's when the project has one.
 *
 * Layout conventions:
 * - `common/` renders once (e2e/release/renovate/etc.), with a small feature
 *   gate for openapi.
 * - `{website,worker,go}/ci-like.yml.eta` renders once per component.
 * - `{worker,go}/deploy.yml.eta` renders once per component type.
 * - `{d1,postgres}/ci.yml.eta` renders once per database resource of its type.
 * - `ui-library/ci.yml.eta` renders once, for `packages/ui-library`.
 */
async function planWorkflows(context: TemplateContext, withUiLibrary: boolean): Promise<PlannedWorkflow[]> {
  const components = context.components ?? [];
  const databases = context.databases ?? [];
  const workflowContext = buildWorkflowContext(context, components);
  const workflowsTemplateDir = path.join(TEMPLATES_DIR, '.github', 'workflows');
  const planned: PlannedWorkflow[] = [];

  const commonDir = path.join(workflowsTemplateDir, 'common');
  for (const relPath of await collectFiles(commonDir)) {
    if (!shouldRenderCommonWorkflow(relPath, components, databases)) continue;
    const name = templateDestPath(relPath);
    planned.push({
      name,
      templatePath: path.join(commonDir, relPath),
      context: {
        ...workflowContext,
        workflowFileName: name,
        ...(name === RELEASE_WORKFLOW
          ? { releaseMarks: { begin: RELEASE_BEGIN_MARK, end: RELEASE_END_MARK } }
          : {}),
      },
    });
  }

  for (const type of COMPONENT_WORKFLOW_TYPES) {
    const typeComponents = components.filter((component) => component.type === type);
    if (typeComponents.length === 0) continue;

    const typeDir = path.join(workflowsTemplateDir, type);
    for (const relPath of await collectFiles(typeDir)) {
      const templatePath = path.join(typeDir, relPath);
      if (relPath === 'deploy.yml.eta') {
        const name = typeWorkflowFileName(type, relPath);
        planned.push({
          name,
          templatePath,
          context: {
            ...workflowContext,
            workflowFileName: name,
          },
        });
        continue;
      }

      for (const component of typeComponents) {
        const name = componentWorkflowFileName(component, relPath);
        planned.push({
          name,
          templatePath,
          context: {
            ...workflowContext,
            componentName: component.name,
            componentPath: component.path,
            componentDatabases: resolveBoundDatabases(component, databases),
            // The component's own bindings, never the ones an `add` context carries for the worker it changed.
            bindings: typedBindings(component),
            ...roleContext(component),
            workflowFileName: name,
          },
        });
      }
    }
  }

  // Databases: one thin-caller CI workflow per d1 or postgres resource. A
  // database is a resource, not a `component`, so it is emitted from
  // `context.databases` rather than the component loop. Filename mirrors the
  // component convention (`<type>-<name>-ci.yml`), e.g. `d1-main-ci.yml`.
  for (const dbType of ['d1', 'postgres'] as const) {
    const typeDatabases = databases.filter((db) => db.type === dbType);
    if (typeDatabases.length === 0) continue;
    const dbDir = path.join(workflowsTemplateDir, dbType);
    for (const relPath of await collectFiles(dbDir)) {
      for (const database of typeDatabases) {
        const name = `${dbType}-${database.name}-${templateDestPath(path.basename(relPath))}`;
        planned.push({
          name,
          templatePath: path.join(dbDir, relPath),
          context: {
            ...workflowContext,
            componentName: database.name,
            componentPath: database.path,
            workflowFileName: name,
          },
        });
      }
    }
  }

  if (withUiLibrary) {
    const name = 'ui-library-ci.yml';
    planned.push({
      name,
      templatePath: path.join(workflowsTemplateDir, 'ui-library', 'ci.yml.eta'),
      context: { ...workflowContext, workflowFileName: name },
    });
  }

  return planned;
}

/**
 * The name, under `.github/workflows/`, of every workflow file create-gco-app writes for these
 * components and databases, and for the shared UI library when `withUiLibrary`. A file under any other name is the product's own.
 */
export async function plannedWorkflowNames(
  components: Component[],
  databases: DatabaseResource[],
  withUiLibrary: boolean,
): Promise<string[]> {
  const context: TemplateContext = {
    projectName: 'plan',
    org: 'plan',
    orgRepo: 'plan/plan',
    domain: 'plan.invalid',
    components,
    databases,
  };
  return (await planWorkflows(context, withUiLibrary)).map((workflow) => workflow.name);
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Refuse, naming it, the first existing workflow file `context` would write that lacks its marks
 * (`src/generated/workflow.ts`). Writes nothing: `add` calls it before its first write, so a refused
 * command leaves the project as it found it. `bringsLibrary`: that `add` also writes the shared UI library.
 */
export async function assertWorkflowsWritable(
  projectRoot: string,
  context: TemplateContext,
  bringsLibrary = false,
): Promise<void> {
  for (const { name } of await planWorkflows(context, bringsLibrary || hasUiLibrary(projectRoot))) {
    const rel = path.posix.join('.github', 'workflows', name);
    const existing = await readIfExists(path.join(projectRoot, rel));
    if (existing === undefined) continue;
    const problem = workflowMarkProblem(rel, existing);
    if (problem !== undefined) throw unmarkedWorkflowError(rel, problem);
  }
}

/**
 * Render GitHub workflow templates from `templates/.github/workflows/` into
 * `<projectRoot>/.github/workflows/` (layout: `planWorkflows`).
 *
 * Each file's generated part is written by its marks (`src/generated/workflow.ts`): a missing
 * file is written; `release.yml` is generated from line 1 through its end mark and keeps what an
 * existing copy holds after it; every other file is generated whole and opens with the whole-file
 * mark. An existing file without its marks is refused, naming it, before any file is written.
 */
export async function renderWorkflows(
  projectRoot: string,
  context: TemplateContext,
): Promise<string[]> {
  const workflowsDestDir = path.join(projectRoot, '.github', 'workflows');
  const files: { rel: string; dest: string; text: string }[] = [];
  for (const workflow of await planWorkflows(context, hasUiLibrary(projectRoot))) {
    const rel = path.posix.join('.github', 'workflows', workflow.name);
    const dest = path.join(workflowsDestDir, workflow.name);
    const rendered = await renderTemplate(workflow.templatePath, workflow.context);
    files.push({ rel, dest, text: mergeWorkflow(rel, await readIfExists(dest), rendered) });
  }

  await mkdir(workflowsDestDir, { recursive: true });
  for (const file of files) {
    await writeFile(file.dest, file.text, 'utf-8');
  }
  await writeReleaseDepsScript(projectRoot);
  return files.map((file) => path.join('.github', 'workflows', path.basename(file.rel)));
}

/** The script `release-deps.yml` runs, relative to the project root and to `templates/root/`. */
export const RELEASE_DEPS_SCRIPT = 'scripts/release-deps.mjs';

/**
 * Write the script `release-deps.yml` runs, whole, as `renderWorkflows` writes that workflow: so an `add` in a project
 * scaffolded before the script existed gets the script with the workflow that would otherwise fail on its absence.
 */
async function writeReleaseDepsScript(projectRoot: string): Promise<void> {
  const dest = path.join(projectRoot, RELEASE_DEPS_SCRIPT);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(
    dest,
    await readFile(path.join(TEMPLATES_DIR, 'root', RELEASE_DEPS_SCRIPT), 'utf-8'),
    'utf-8',
  );
}
