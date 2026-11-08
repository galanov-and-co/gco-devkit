import {
  readdir,
  mkdir,
  writeFile,
  copyFile,
  symlink,
  lstat,
  readlink,
  readFile,
  rm,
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

    if (component.type === 'frontend' && isSoleFrontendOnly(relPath, context)) {
      continue;
    }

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
 * Frontend templates written only while the project has one frontend.
 *
 * `public/_headers` holds the staging `noindex` rule, and Cloudflare reads `_headers` only at the
 * assets root. A sole frontend's `public/` lands there; with several, each build emits under
 * `dist/<name>/`, where the file would be ignored and served as a public asset, so the build
 * writes the rule instead (`src/config/staging-headers.ts`, wired in `astro.config.ts.eta`).
 * On the 1 → 2 transition the existing frontend's copy is removed or reported:
 * `removeUnchangedSoleFrontendFiles`, called from `rebaseSiblingFrontends` in `src/add.ts`.
 *
 * Paths are relative to `templates/components/frontend/`.
 */
export const SOLE_FRONTEND_ONLY_ETA: readonly string[] = ['public/_headers.eta'];

/**
 * Deletes a frontend's `SOLE_FRONTEND_ONLY_ETA` files that are still exactly as the scaffold
 * rendered them, and returns their project-relative paths. One edited by hand is left in place
 * for the caller to report.
 */
export async function removeUnchangedSoleFrontendFiles(
  projectRoot: string,
  component: Component,
  context: TemplateContext,
): Promise<string[]> {
  const templateDir = path.join(TEMPLATES_DIR, 'components', component.type);
  const removed: string[] = [];
  for (const relPath of SOLE_FRONTEND_ONLY_ETA) {
    const destRelPath = path.join(component.path, templateDestPath(relPath));
    const destPath = path.join(projectRoot, destRelPath);
    if (!existsSync(destPath)) continue;
    const scaffolded = await renderTemplate(path.join(templateDir, relPath), context);
    if ((await readFile(destPath, 'utf-8')) !== scaffolded) continue;
    await rm(destPath);
    removed.push(destRelPath);
  }
  return removed;
}

/**
 * Files a frontend's `astro.config.ts` imports only once the project has several frontends.
 *
 * A frontend scaffolded before one of them existed lacks it, and the 1 → 2 rebase re-renders
 * its `astro.config.ts` with the import, so `rebaseSiblingFrontends` in `src/add.ts` writes any
 * that are absent (`writeMissingComponentFiles`). Paths are relative to
 * `templates/components/frontend/`; none is an Eta template.
 */
export const FRONTEND_MULTI_SUPPORT_FILES: readonly string[] = [
  'src/config/staging-headers.ts',
  'src/config/staging-headers.unit.test.ts',
];

/**
 * Copies each of `relPaths` from the component's templates into the component when it is
 * absent, and returns the project-relative paths written. A file already present, edited or
 * not, is left alone.
 */
export async function writeMissingComponentFiles(
  projectRoot: string,
  component: Component,
  relPaths: readonly string[],
): Promise<string[]> {
  const templateDir = path.join(TEMPLATES_DIR, 'components', component.type);
  const written: string[] = [];
  for (const relPath of relPaths) {
    const destRelPath = path.join(component.path, relPath);
    const destPath = path.join(projectRoot, destRelPath);
    if (existsSync(destPath)) continue;
    await mkdir(path.dirname(destPath), { recursive: true });
    await copyFile(path.join(templateDir, relPath), destPath);
    written.push(destRelPath);
  }
  return written;
}

function isSoleFrontendOnly(relPath: string, context: TemplateContext): boolean {
  return (
    SOLE_FRONTEND_ONLY_ETA.includes(relPath) &&
    context.components.filter((c) => c.type === 'frontend').length > 1
  );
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
 * and an entry that no longer differs fails too. It runs that derivation under
 * a pseudo-declaring manifest as well as a plain one, and requires the same
 * answer from both: a pseudo-conditional branch must not make a template newly
 * base-dependent, or stop one from being so, without this list moving.
 */
/**
 * The mobile files that list the app's API clients: the first Go service and the first Worker. `add` re-renders them
 * in every existing mobile app when the project gains its first of either. Paths are relative to
 * `templates/components/mobile/`.
 */
export const MOBILE_API_CLIENTS_ETA: readonly string[] = [
  'src/utils/api-clients.ts.eta',
  'tests/api-clients.unit.test.ts.eta',
];

export const FRONTEND_BASE_DEPENDENT_ETA: readonly string[] = [
  '.axe.json.eta',
  '.lighthouserc.cjs.eta',
  'astro.config.ts.eta',
  'playwright.vrt.config.ts.eta',
  'psi.config.json.eta',
  'public/robots.txt.eta',
  'src/config/templates/wrangler.static.template.toml.eta',
  'src/config/templates/wrangler.template.toml.eta',
  'src/i18n/component-root.ts.eta',
  'tests/vrt/home.vrt.test.ts.eta',
  'tests/vrt/layout-inflation.vrt.test.ts.eta',
];

/**
 * The frontend's i18n machinery: the template files a retrofit copies into an
 * existing project to adopt it (gco-devkit#218, #221; decisions.md PD-40).
 * Every file under `src/i18n/` and `scripts/i18n/`, the two entries that
 * negotiate the root (`src/middleware.ts` in SSR mode, `src/locale-router.ts`
 * in static mode), and every template file those import. What `gco-i18n sync`
 * writes is not listed (`FRONTEND_I18N_SYNC_WRITTEN`): a retrofit runs `sync`.
 *
 * Paths are relative to `templates/components/frontend/`.
 *
 * DO NOT hand-maintain this against a grep. `i18n-closure.test.ts` derives the
 * closure from the files' imports, relative and `@/`, and fails when it differs
 * from this list.
 */
export const FRONTEND_I18N_CLOSURE: readonly string[] = [
  'scripts/i18n/assert-build.ts',
  'scripts/i18n/product-root.ts',
  'src/i18n/assets-ignore.ts',
  'src/i18n/component-root.ts.eta',
  'src/i18n/document-locale.ts',
  'src/i18n/fonts.ts',
  'src/i18n/format.ts',
  'src/i18n/indexing.ts',
  'src/i18n/language-list.ts',
  'src/i18n/locale-path.ts',
  'src/i18n/no-fallback.ts',
  'src/i18n/self-hosted-fonts.ts',
  'src/i18n/seo-thresholds.ts',
  'src/i18n/served-locale.ts',
  'src/i18n/server-t.ts',
  'src/i18n/server-t/serving-base.ts',
  'src/i18n/server-t/ssr-workers.ts',
  'src/i18n/server-t/static.ts',
  'src/i18n/server-t/time-zone.ts',
  'src/locale-router.ts',
  'src/middleware.ts',
  'src/utils/staging-noindex.ts',
];

/** The files the closure imports that `gco-i18n sync` writes, never a template. */
export const FRONTEND_I18N_SYNC_WRITTEN: readonly string[] = ['src/i18n/catalog.ts', 'src/i18n/locales.ts'];

/**
 * The frontend `Dockerfile.eta` lines that copy the product's i18n inputs into
 * the image, which `dev` and `build` hand to `gco-i18n sync` (gco-devkit#221).
 * A retrofit's Dockerfile needs the same two lines.
 */
export const FRONTEND_I18N_DOCKERFILE_COPIES: readonly string[] = [
  'COPY .gco.spec.json ./',
  'COPY i18n/ ./i18n/',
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
    if (component.type === 'frontend' && isSoleFrontendOnly(relPath, context)) continue;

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
