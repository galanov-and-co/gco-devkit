/**
 * A host's class files: per class, its module, its drizzle config, its migrations directory and, for a class `add`
 * adds, a schema with no table and the class's test. Each file is written once, when `create-gco-app add
 * durable-object` adds the class or creates the host; after that it is the product's: no command overwrites or deletes
 * it, so a class removed from "classes" keeps its files for the product to delete or move.
 */
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { renderTemplate, type TemplateContext } from '../../engine/template.js';
import { classModuleFile, classModuleStem } from '../../manifest/classes.js';
import { TEMPLATES_DIR } from '../templates-dir.js';

/** The class file sets: the example class a host is created with, and the class `add --class` adds. */
const CLASS_TEMPLATES = path.join(TEMPLATES_DIR, 'components', 'worker', 'class');

export interface PlanClassFilesOptions {
  /** The class is the one a new host is created with, which holds the example module and its two migrations. */
  example?: boolean;
}

/**
 * The files of each class in `classNames` the host at `workerDir` lacks, as text by its path relative to the host's
 * directory. A file already on disk is left out, whatever it holds. In a template path `__Class__` is the class name
 * and `__stem__` its module's stem; a `.eta` file is rendered with `it.className` and `it.stem`.
 */
export async function planClassModules(
  workerDir: string,
  classNames: readonly string[],
  context: TemplateContext,
  options: PlanClassFilesOptions = {},
): Promise<Map<string, string>> {
  const templateDir = path.join(CLASS_TEMPLATES, options.example === true ? 'example' : 'new');
  const templates = (await readdir(templateDir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(templateDir, path.join(entry.parentPath, entry.name)))
    .sort();
  const files = new Map<string, string>();
  for (const className of classNames) {
    const stem = classModuleStem(className);
    for (const template of templates) {
      const rel = template
        .split(path.sep)
        .join('/')
        .replaceAll('__Class__', className)
        .replaceAll('__stem__', stem)
        .replace(/\.eta$/, '');
      if (existsSync(path.join(workerDir, rel))) continue;
      files.set(rel, await renderTemplate(path.join(templateDir, template), { ...context, className, stem }));
    }
  }
  return files;
}

/** Whether a class's module is among `files`, so the class's module was written rather than kept. */
export function writesClassModule(files: ReadonlyMap<string, string>, className: string): boolean {
  return files.has(classModuleFile(className));
}
