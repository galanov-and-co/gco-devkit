/**
 * `packages/openapi/` — the shared OpenAPI spec package.
 *
 * `packages/openapi` is a static root package (like `e2e/`): it is emitted
 * whenever the project gains an OpenAPI *consumer* — a worker (orval codegen)
 * or a go service (oapi-codegen). `createProject()` renders it inline in
 * `scaffoldRoot()`; the incremental `add` path needs the SAME package emitted
 * the moment the first worker/go is added, otherwise the `openapi-ci.yml`
 * workflow and the `openapi-codegen-check` lefthook hook (both already emitted
 * on the first worker/go) reference a package whose files do not exist.
 *
 * This module is the single, create/add-shared renderer for that package so
 * the two entry points cannot drift.
 */

import { mkdir, readdir, writeFile, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderTemplate } from '../../engine/template.js';
import type { TemplateContext } from '../../engine/template.js';
import { updateWorkspacePackage } from './workspace.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const _candidateDeep = path.resolve(__dirname, '../../../templates');
const TEMPLATES_DIR = existsSync(_candidateDeep)
  ? _candidateDeep
  : path.resolve(__dirname, '../../templates');

/** Project-relative directory of the OpenAPI spec package. */
export const OPENAPI_PACKAGE_DIR = 'packages/openapi';

/** Recursively collect template-relative file paths under a directory. */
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

/** Strip a trailing `.eta` extension. */
function stripEta(filePath: string): string {
  return filePath.endsWith('.eta') ? filePath.slice(0, -4) : filePath;
}

/**
 * Project-relative path of the component-graph manifest. This is the ONE file
 * under `packages/openapi/` whose contents depend on the live component list
 * — `@galanov-and-co/openapi-toolkit` reads it to decide which per-surface
 * specs to bundle (`server.yaml` only when ≥1 go consumer; `edge.yaml` only
 * when ≥1 worker consumer) and which `frontend → api` `calls` edges to wire.
 * Every other template under `packages/openapi/` is a static stub.
 */
const CONFIG_YAML_REL = 'config.yaml';

/**
 * Render `templates/root/packages/openapi/**` into `<projectRoot>/packages/
 * openapi/` and register the package in `pnpm-workspace.yaml`.
 *
 * Component-graph-aware re-render: `config.yaml` (the only file whose contents
 * depend on the component list) is rendered EVERY call, so each subsequent
 * worker/go `add` re-enrolls the full updated graph. The other templates
 * (`server.yaml`, `edge.yaml`, `common.yaml`, `package.json`, README,
 * redocly.yaml, `.prettierignore`) are component-graph-INDEPENDENT stubs and
 * are written only on the first call — the package-root presence of
 * `config.yaml` is the sentinel.
 *
 * Returns the project-relative paths written (just `config.yaml` on
 * subsequent calls, the full package on the first).
 */
export async function renderOpenapiPackage(
  projectRoot: string,
  context: TemplateContext,
): Promise<string[]> {
  const destDir = path.join(projectRoot, OPENAPI_PACKAGE_DIR);
  const alreadyRendered = existsSync(destDir);

  const templateDir = path.join(
    TEMPLATES_DIR,
    'root',
    'packages',
    'openapi',
  );
  const written: string[] = [];
  for (const relPath of await collectFiles(templateDir)) {
    if (path.basename(relPath) === '.gitkeep') continue;
    const destRelPath = stripEta(relPath);
    // On re-renders, only `config.yaml` is re-emitted; every other file is a
    // component-graph-independent stub and stays untouched.
    if (alreadyRendered && destRelPath !== CONFIG_YAML_REL) continue;

    const srcPath = path.join(templateDir, relPath);
    const destPath = path.join(destDir, destRelPath);
    await mkdir(path.dirname(destPath), { recursive: true });
    if (relPath.endsWith('.eta')) {
      const rendered = await renderTemplate(srcPath, context);
      await writeFile(destPath, rendered, 'utf-8');
    } else {
      await copyFile(srcPath, destPath);
    }
    written.push(path.join(OPENAPI_PACKAGE_DIR, destRelPath));
  }

  // Join the pnpm workspace so `pnpm --filter @packages/openapi …` and the
  // `openapi:*` scripts resolve — mirrors the create-path workspace seed.
  // `updateWorkspacePackage` is idempotent so subsequent worker/go adds are
  // safe no-ops.
  await updateWorkspacePackage(projectRoot, OPENAPI_PACKAGE_DIR);

  return written;
}
