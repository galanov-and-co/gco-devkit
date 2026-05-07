import { readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderTemplate } from '../engine/template.js';
import type { TemplateContext, Component } from '../engine/template.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '../../templates');

/**
 * Copy/render the `github-workflows/` subdirectory of a component template
 * into `<projectRoot>/.github/workflows/`.
 *
 * NOTE: `addComponent()` does not call this function — CI files are written by
 * `scaffoldComponent()` as part of the full scaffold pass. This export is
 * reserved for the future `update` command, which will need to regenerate CI
 * files independently of the full scaffold.
 */
export async function updateCI(
  projectRoot: string,
  component: Component,
  context: TemplateContext,
): Promise<string[]> {
  const workflowsTemplateDir = path.join(
    TEMPLATES_DIR,
    'components',
    component.type,
    'github-workflows',
  );

  const workflowsDestDir = path.join(projectRoot, '.github', 'workflows');
  await mkdir(workflowsDestDir, { recursive: true });

  let entries: string[];
  try {
    entries = await readdir(workflowsTemplateDir);
  } catch {
    // No github-workflows dir for this component type (e.g. d1)
    return [];
  }

  const written: string[] = [];

  for (const fileName of entries) {
    const srcPath = path.join(workflowsTemplateDir, fileName);
    const rendered = await renderTemplate(srcPath, context);

    const destFileName = fileName.endsWith('.eta') ? fileName.slice(0, -4) : fileName;
    const destPath = path.join(workflowsDestDir, destFileName);

    await writeFile(destPath, rendered, 'utf-8');
    written.push(path.join('.github', 'workflows', destFileName));
  }

  return written;
}
