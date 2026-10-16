import { readdir, mkdir, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { renderTemplate } from '../engine/template.js';
import type { TemplateContext } from '../engine/template.js';
import type { DatabaseResource } from '../manifest/read.js';
import { templateDestPath } from './template-path.js';
import { emptyTablesTs } from './postgres-schemas.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const _candidateDeep = path.resolve(__dirname, '../../templates');
const TEMPLATES_DIR = existsSync(_candidateDeep)
  ? _candidateDeep
  : path.resolve(__dirname, '../templates');

/**
 * Recursively collect all file paths inside a directory.
 * Returns paths relative to `dir`. Returns an empty array if the directory
 * does not exist.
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
 * Scaffold from a template directory into a destination directory.
 *
 * - `.gitkeep` files: copied through so the empty `migrations/` directory
 *   survives `git add`. Database `migrations/` dirs start empty, so without
 *   `.gitkeep` a fresh clone would have no `migrations/` and `d1-migrate`
 *   would silently treat the schema as non-compliant.
 * - `.eta` files: rendered with `context`, written without the `.eta` extension.
 * - All other files: copied verbatim.
 *
 * Returns the list of relative file paths (relative to `projectRoot`) that
 * were written.
 */
async function scaffoldFromTemplate(
  templateDir: string,
  destDir: string,
  projectRoot: string,
  context: TemplateContext,
): Promise<string[]> {
  const allFiles = await collectFiles(templateDir);
  const written: string[] = [];

  for (const relPath of allFiles) {
    const srcPath = path.join(templateDir, relPath);
    const destRelPath = templateDestPath(relPath);
    const destPath = path.join(destDir, destRelPath);

    // Always ensure the parent directory exists.
    await mkdir(path.dirname(destPath), { recursive: true });

    if (relPath.endsWith('.eta')) {
      const rendered = await renderTemplate(srcPath, context);
      await writeFile(destPath, rendered, 'utf-8');
    } else {
      await copyFile(srcPath, destPath);
    }

    written.push(path.relative(projectRoot, destPath));
  }

  return written;
}

/**
 * Scaffold a schema sub-directory from `templates/databases/{type}-schema/`
 * into `{db.path}/{schemaName}/`.
 *
 * The template context is augmented with `schemaName` so templates can
 * reference it via `it.schemaName`.
 *
 * Returns the list of relative (to `projectRoot`) file paths that were written.
 */
export async function scaffoldSchemaDirectory(
  projectRoot: string,
  db: DatabaseResource,
  schemaName: string,
  context: TemplateContext,
): Promise<string[]> {
  const templateDir = path.join(TEMPLATES_DIR, 'databases', `${db.type}-schema`);
  const destDir = path.join(projectRoot, db.path, schemaName);
  const schemaContext = { ...context, schemaName };

  return scaffoldFromTemplate(templateDir, destDir, projectRoot, schemaContext);
}

/** A Postgres database package's generated Drizzle tables, at its root. */
export const POSTGRES_TABLES_FILE = 'tables.ts';

export interface DatabaseScaffoldResult {
  /** All files written to the database directory, relative to project root. */
  files: string[];
}

/**
 * Scaffold a database resource directory from its templates, then scaffold its
 * first schema, `db.schemas[0]`: `public` for D1, the database's own name for
 * Postgres (`firstSchemaFor`).
 *
 * Steps:
 * 1. Scaffold `templates/databases/{type}/` → `{db.path}/`
 * 2. Scaffold `templates/databases/{type}-schema/` → `{db.path}/{db.schemas[0]}/`
 * 3. Postgres: write `{db.path}/tables.ts` as `postgres-migrate generate` does
 *    before the first migration
 *
 * Returns the combined list of relative file paths that were written.
 */
export async function scaffoldDatabaseResource(
  projectRoot: string,
  db: DatabaseResource,
  context: TemplateContext,
): Promise<DatabaseScaffoldResult> {
  const [firstSchema] = db.schemas;
  if (firstSchema === undefined) {
    throw new Error(`Database "${db.type}/${db.name}" declares no schema to scaffold`);
  }
  const templateDir = path.join(TEMPLATES_DIR, 'databases', db.type);
  const destDir = path.join(projectRoot, db.path);

  const dbFiles = await scaffoldFromTemplate(templateDir, destDir, projectRoot, context);
  const schemaFiles = await scaffoldSchemaDirectory(projectRoot, db, firstSchema, context);
  const files = [...dbFiles, ...schemaFiles];

  if (db.type === 'postgres') {
    await writeFile(path.join(destDir, POSTGRES_TABLES_FILE), emptyTablesTs([firstSchema]), 'utf-8');
    files.push(path.join(db.path, POSTGRES_TABLES_FILE));
  }

  return { files };
}
