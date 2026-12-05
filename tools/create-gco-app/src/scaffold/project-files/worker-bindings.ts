/**
 * What `add binding` writes for a worker, and nothing else (RFC D4): the generated file
 * `src/worker.generated.ts`, written whole; the marked bindings region of `wrangler.toml`, keeping
 * each hand-filled `database_id`; and `package.json`'s entries by key. Every byte of the worker
 * outside those is the product's and is left as it is.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { renderTemplate, workerRole } from '../../engine/template.js';
import type { Component, TemplateContext } from '../../engine/template.js';
import { keepIds, replaceRegion, splitRegion } from '../../generated/region.js';
import { componentTemplateFiles } from '../layers.js';
import { templateDestPath } from '../template-path.js';
import { CLASSES_FILE } from '../../manifest/classes.js';
import { setI18nWranglerKeys } from './wrangler.js';

/** The worker files `add binding` writes, relative to the worker's directory. */
export const GENERATED_FILE = 'src/worker.generated.ts';
export const WRANGLER_FILE = 'wrangler.toml';
export const PACKAGE_FILE = 'package.json';

/** The `package.json` sections whose entries `add binding` writes by key. */
const KEYED_SECTIONS = ['scripts', 'dependencies', 'devDependencies'] as const;

type PackageJson = Record<string, unknown>;
type Section = Record<string, string>;

async function renderWorkerTemplate(rel: string, context: TemplateContext): Promise<string> {
  const parts = { role: context.role ?? 'http', i18n: context.i18n === true };
  const template = (await componentTemplateFiles('worker', parts)).get(`${rel}.eta`);
  if (template === undefined) throw new Error(`The worker templates hold no ${rel}.eta: this is a create-gco-app bug.`);
  return renderTemplate(template, context);
}

/** The text the template file at `source` gives `rel`: rendered for an `.eta` template, as it is otherwise. */
async function renderPart(rel: string, source: string, context: TemplateContext): Promise<string> {
  return rel.endsWith('.eta') ? renderTemplate(source, context) : readFile(source, 'utf-8');
}

function sectionOf(pkg: PackageJson, key: string): Section {
  const value = pkg[key];
  return value !== null && typeof value === 'object' ? (value as Section) : {};
}

/**
 * `existing` with each entry `next` adds or changes against `previous` set, at the place `next`
 * renders it, and each entry `next` drops removed where `existing` still holds `previous`'s value.
 * An entry the product added or edited is left alone. With `onlyAbsent`, only the entries `existing`
 * lacks are added: none is changed or removed.
 */
function mergeSection(existing: Section, previous: Section, next: Section, onlyAbsent: boolean): Section {
  const merged = Object.entries(existing);
  const at = (key: string): number => merged.findIndex(([name]) => name === key);
  const nextKeys = Object.keys(next);
  nextKeys.forEach((key, index) => {
    if (previous[key] === next[key]) return;
    const value = next[key]!;
    const found = at(key);
    if (found !== -1) {
      if (!onlyAbsent) merged[found] = [key, value];
      return;
    }
    // After the nearest key `next` renders before this one that `existing` holds; first when none.
    const before = nextKeys.slice(0, index).reverse().map(at).find((position) => position !== -1);
    merged.splice(before === undefined ? 0 : before + 1, 0, [key, value]);
  });
  for (const key of Object.keys(previous)) {
    if (onlyAbsent || key in next) continue;
    const found = at(key);
    if (found !== -1 && merged[found]![1] === previous[key]) merged.splice(found, 1);
  }
  return Object.fromEntries(merged);
}

/**
 * The worker's `package.json` text with `next`'s changes against `previous` written by key; with `onlyAbsent`, only
 * the entries it lacks.
 */
export function mergePackageJson(existing: string, previous: string, next: string, onlyAbsent = false): string {
  const pkg = JSON.parse(existing) as PackageJson;
  const before = JSON.parse(previous) as PackageJson;
  const after = JSON.parse(next) as PackageJson;
  for (const key of KEYED_SECTIONS) {
    const merged = mergeSection(sectionOf(pkg, key), sectionOf(before, key), sectionOf(after, key), onlyAbsent);
    if (key in pkg || Object.keys(merged).length > 0) pkg[key] = merged;
  }
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

export interface WorkerBindingWrite {
  /** The worker's directory, absolute. */
  workerDir: string;
  /** The worker's render context before the binding. */
  previous: TemplateContext;
  /** The worker's render context with the binding. */
  next: TemplateContext;
}

/**
 * The generated parts of a worker as `context` renders them, as text: the generated file, a host's classes module,
 * both written whole, and `wrangler.toml` with its bindings region rewritten, keeping each hand-filled
 * `database_id`. Refuses before any write a `wrangler.toml` whose region is missing or unclosed (naming it).
 */
export async function planWorkerGeneratedFiles(
  workerDir: string,
  workerPath: string,
  context: TemplateContext,
): Promise<Map<string, string>> {
  const wranglerName = path.posix.join(workerPath, WRANGLER_FILE);
  const wrangler = await readFile(path.join(workerDir, WRANGLER_FILE), 'utf-8');
  const { region: oldRegion } = splitRegion(wrangler, wranglerName);
  const { region: newRegion } = splitRegion(await renderWorkerTemplate(WRANGLER_FILE, context), wranglerName);
  const files = new Map([[GENERATED_FILE, await renderWorkerTemplate(GENERATED_FILE, context)]]);
  if (context.role === 'durable-object') files.set(CLASSES_FILE, await renderWorkerTemplate(CLASSES_FILE, context));
  files.set(WRANGLER_FILE, replaceRegion(wrangler, keepIds(oldRegion, newRegion), wranglerName));
  return files;
}

/**
 * The files `add binding` will write for a worker, as text: its generated parts (`planWorkerGeneratedFiles`) and
 * `package.json`'s entries by key.
 */
export async function planWorkerBindingFiles(
  write: WorkerBindingWrite,
  workerPath: string,
): Promise<Map<string, string>> {
  const files = await planWorkerGeneratedFiles(write.workerDir, workerPath, write.next);
  const pkg = await readFile(path.join(write.workerDir, PACKAGE_FILE), 'utf-8');
  const [previousPkg, nextPkg] = await Promise.all([
    renderWorkerTemplate(PACKAGE_FILE, write.previous),
    renderWorkerTemplate(PACKAGE_FILE, write.next),
  ]);
  files.set(PACKAGE_FILE, mergePackageJson(pkg, previousPkg, nextPkg));
  return files;
}

/** Write the planned files under the worker's directory. */
export async function writeWorkerBindingFiles(workerDir: string, files: Map<string, string>): Promise<void> {
  for (const [rel, text] of files) {
    await mkdir(path.dirname(path.join(workerDir, rel)), { recursive: true });
    await writeFile(path.join(workerDir, rel), text, 'utf-8');
  }
}

/**
 * The files `add i18n` will write for a worker, as text: the i18n part's own files, rendered, but for a file only the
 * part has that the worker holds already, which is the product's; the generated file; `package.json`'s entries by
 * key; and `wrangler.toml` with the part's keys set by key outside the bindings region (`setI18nWranglerKeys`),
 * refusing before any write a file it cannot edit (naming it). `write.previous` renders the worker without the part,
 * `write.next` with it. When `filling` in a part the worker has the flag or a piece of, a file the part ships in place
 * of the worker's is kept where the product changed it from the role's render (`write.previous`), and named in `kept`
 * where it differs from the part's render too; `package.json` gains only the entries it lacks.
 */
export async function planWorkerI18nFiles(
  write: WorkerBindingWrite,
  worker: Pick<Component, 'name' | 'path' | 'role'>,
  filling: boolean,
): Promise<{ files: Map<string, string>; kept: string[] }> {
  const files = new Map<string, string>();
  const kept: string[] = [];
  // The part's files for the worker's role: each template the part adds, or ships in place of the worker's own.
  const role = workerRole(worker);
  const without = await componentTemplateFiles('worker', { role, i18n: false });
  for (const [rel, source] of await componentTemplateFiles('worker', { role, i18n: true })) {
    const plain = without.get(rel);
    if (plain === source) continue;
    const dest = path.join(write.workerDir, templateDestPath(rel));
    if (existsSync(dest)) {
      // A file only the part has is the product's; one the part replaces is, when filling, if it differs from the
      // role's render. It is named only if it differs from the part's render too.
      if (plain === undefined) continue;
      if (filling) {
        const held = await readFile(dest, 'utf-8');
        if (held !== (await renderPart(rel, plain, write.previous))) {
          if (held !== (await renderPart(rel, source, write.next))) kept.push(templateDestPath(rel));
          continue;
        }
      }
    }
    files.set(templateDestPath(rel), await renderPart(rel, source, write.next));
  }

  const wranglerName = path.posix.join(worker.path, WRANGLER_FILE);
  const wrangler = await readFile(path.join(write.workerDir, WRANGLER_FILE), 'utf-8');
  const pkg = await readFile(path.join(write.workerDir, PACKAGE_FILE), 'utf-8');
  const [previousPkg, nextPkg] = await Promise.all([
    renderWorkerTemplate(PACKAGE_FILE, write.previous),
    renderWorkerTemplate(PACKAGE_FILE, write.next),
  ]);
  files.set(GENERATED_FILE, await renderWorkerTemplate(GENERATED_FILE, write.next));
  files.set(PACKAGE_FILE, mergePackageJson(pkg, previousPkg, nextPkg, filling));
  files.set(WRANGLER_FILE, setI18nWranglerKeys(wrangler, wranglerName, worker.name));
  return { files, kept };
}
