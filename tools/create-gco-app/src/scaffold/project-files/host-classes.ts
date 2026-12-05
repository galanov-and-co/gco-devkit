/**
 * A host's class modules: one per class, written once, when `create-gco-app add durable-object` adds the class or
 * creates the host. After that the module is the product's: no command overwrites or deletes it, so a class removed
 * from "classes" keeps its module for the product to delete or move.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

import { renderTemplate, type TemplateContext } from '../../engine/template.js';
import { classModuleFile } from '../../manifest/classes.js';
import { TEMPLATES_DIR } from '../templates-dir.js';

/** The template of one class module, rendered with `it.className`. */
const CLASS_TEMPLATE = path.join(TEMPLATES_DIR, 'components', 'worker', 'class.ts.eta');

/**
 * The module of each class in `classNames` the host at `workerDir` lacks, as text by its path relative to the host's
 * directory. A module already on disk is left out, whatever it holds.
 */
export async function planClassModules(
  workerDir: string,
  classNames: readonly string[],
  context: TemplateContext,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const className of classNames) {
    const rel = classModuleFile(className);
    if (existsSync(path.join(workerDir, rel))) continue;
    files.set(rel, await renderTemplate(CLASS_TEMPLATE, { ...context, className }));
  }
  return files;
}
