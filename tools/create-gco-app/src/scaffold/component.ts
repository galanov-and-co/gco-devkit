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
import { isPseudoLocale, userFacingLocales } from '../i18n/pseudo-locale.js';
import { pseudoLocalizeCatalogJson } from '../i18n/pseudo-transform.js';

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

/**
 * Filename token marking a template that is emitted ONCE PER LOCALE THE
 * COMPONENT SHIPS.
 *
 * `messages/__locale__.json` → `messages/en.json`, `messages/de.json`, … A
 * message catalog is the one template whose emitted FILE COUNT depends on the
 * manifest, and Eta renders one file per template, so the fan-out has to live
 * here.
 *
 * Which locales a component ships is COMPONENT-TYPE DEPENDENT, and that is the
 * whole of `catalogLocales`: a frontend takes the full declared list, mobile
 * takes the user-facing view.
 *
 * The emitted catalogs start byte-identical — the default locale's copy is the
 * starting point a translator edits, exactly as `portfolio/how-to/add-a-locale.md` §3
 * prescribes (`cp messages/en.json messages/de.json`) — with ONE exception, the
 * pseudo-locale on a FRONTEND component. See `pseudoCatalogApplies`.
 */
const LOCALE_FANOUT_TOKEN = '__locale__';

/** True when `relPath` is a per-locale fan-out template. */
function isLocaleFanout(relPath: string): boolean {
  return path.basename(relPath).startsWith(`${LOCALE_FANOUT_TOKEN}.`);
}

/**
 * The locales a component's catalog fan-out emits a file for.
 *
 * A **frontend** takes the FULL declared list: the pseudo-locale routes like any
 * other locale, `BaseLayout` throws on a route whose locale it cannot find, and
 * `project.inlang/settings.json` names every declared locale — so the catalog
 * must exist or Paraglide compiles nothing for it. `gco-doctor` reconciles the
 * frontend catalog directory against the whole declaration, and that guarantee
 * is deliberately kept.
 *
 * **Mobile** takes the user-facing view and ships no pseudo catalog at all. The
 * reason is bundle shape rather than store exposure: `instance.ts.eta` imports
 * every catalog STATICALLY, with no per-locale splitting, so a pseudo catalog
 * would ride into every user's production bundle (`decisions.md`, "Mobile
 * excludes the pseudo-locale entirely").
 *
 * **This function and `instance.ts.eta`'s two loops must always agree**, and
 * nothing checks it for you: `gco-doctor` reads `app.config.ts` and `messages/`,
 * never `instance.ts`. Emit a catalog nothing imports and it is dead bundle
 * weight; import one that was not emitted and the app stops compiling with
 * `TS2307: Cannot find module '../../../messages/en-XA.json'`.
 */
function catalogLocales(
  componentType: Component['type'],
  context: TemplateContext,
): readonly string[] {
  return componentType === 'mobile'
    ? userFacingLocales(context.i18n.locales)
    : context.i18n.locales;
}

/**
 * Which fanned-out catalogs are pseudo-localized rather than copied: the
 * pseudo-locale's, on a **frontend** component only.
 *
 * The component-type half is not redundant with `catalogLocales` even though the
 * two now agree — mobile is emitted no pseudo catalog to transform. It is kept
 * because the two answer different questions (which files exist, and what is in
 * them) and collapsing them would make a future third component type inherit the
 * transform by accident.
 */
function pseudoCatalogApplies(componentType: Component['type'], locale: string): boolean {
  return componentType === 'frontend' && isPseudoLocale(locale);
}

/**
 * Path SEGMENT token replaced by the project's `i18n.defaultLocale`.
 *
 * `templates/components/frontend/src/pages/__defaultLocale__/` →
 * `src/pages/en/`. Astro's `prefixDefaultLocale: true` expects the authored
 * pages under a directory named for the default locale, and that name is a
 * manifest value, so the template tree cannot spell it.
 *
 * Distinct from `__locale__`, and deliberately so: that one is a FAN-OUT (one
 * template, N emitted files, one per declared locale) and this one is a RENAME
 * (one template, one emitted file, under a directory the manifest names). The
 * default locale's pages are the only pages that exist as source; every other
 * locale's routes come from Astro's `i18n.fallback` rewrite, so fanning pages
 * out per locale would emit N copies of a page N-1 of which nothing routes to.
 */
const DEFAULT_LOCALE_TOKEN = '__defaultLocale__';

/**
 * Substitute `__defaultLocale__` path segments with the project's default
 * locale. Segment-exact — a file merely CONTAINING the token in its name is not
 * a match, so the token can never be half-applied inside a longer name.
 */
function applyDefaultLocaleToken(relPath: string, defaultLocale: string): string {
  if (!relPath.includes(DEFAULT_LOCALE_TOKEN)) return relPath;
  return relPath
    .split('/')
    .map((segment) => (segment === DEFAULT_LOCALE_TOKEN ? defaultLocale : segment))
    .join('/');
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
    const destRelPath = applyDefaultLocaleToken(
      templateDestPath(relPath),
      context.i18n.defaultLocale,
    );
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

    // Per-locale fan-out: one emitted file per locale THIS COMPONENT TYPE
    // ships, all from one template. Rendered (not copied) so a catalog can
    // interpolate context if it ever needs to; a non-`.eta` template renders
    // verbatim.
    if (isLocaleFanout(relPath)) {
      for (const locale of catalogLocales(component.type, context)) {
        const localeRelPath = destRelPath.replace(LOCALE_FANOUT_TOKEN, locale);
        const localeDestPath = path.join(componentDestDir, localeRelPath);
        const rendered = await renderTemplate(srcPath, { ...context, locale });
        const emitted = pseudoCatalogApplies(component.type, locale)
          ? pseudoLocalizeCatalogJson(rendered)
          : rendered;
        await writeFile(localeDestPath, emitted, 'utf-8');
        componentFiles.push(path.join(component.path, localeRelPath));
      }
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
 * Frontend Eta templates whose rendered content or destination path depends on
 * the manifest locale contract.
 *
 * `frontend-locale.test.ts` derives this exact set by rendering every template
 * under several locale manifests — differing in default locale, in market set,
 * and in whether a **pseudo-locale** is declared — and comparing both output and
 * destination pairwise. That last axis is not optional: without it every
 * pseudo-conditional branch renders identically in all contexts and the
 * inventory is blind to it. Keep
 * this declaration explicit: it is the reviewable inventory for changes that
 * must remain driven by `.gco.spec.json`, while the derivation prevents it from
 * becoming a stale mirror.
 */
export const FRONTEND_LOCALE_DEPENDENT_ETA: readonly string[] = [
  '.axe.json.eta',
  '.lighthouserc.cjs.eta',
  'astro.config.ts.eta',
  'project.inlang/settings.json.eta',
  'psi.config.json.eta',
  'public/site.webmanifest.eta',
  'scripts/seo/seo-validation.config.ts.eta',
  'src/i18n/locales.ts.eta',
  'src/pages/__defaultLocale__/_index.meta.ts.eta',
  'src/pages/__defaultLocale__/index.astro.eta',
  'tests/vrt/home.vrt.test.ts.eta',
  'tests/vrt/layout-inflation.vrt.test.ts.eta',
];

/**
 * Re-render a named subset of a component's `.eta` templates in place.
 *
 * Narrower than `rescaffoldComponentEta`: the caller names exactly which
 * templates to re-render, so a graph change that only affects a handful of
 * generated files does not clobber the rest of the component. Unknown template
 * paths throw rather than being skipped — a silently-ignored path is how a
 * re-render list rots into a no-op.
 *
 * Per-locale fan-out templates throw for that same reason, where its sibling
 * `rescaffoldComponentEta` skips them: that one walks the whole template tree
 * and so meets catalogs it was never asked about, while this one is handed its
 * paths BY NAME. There is no locale loop here — one path renders one file — so a
 * fan-out path is a caller bug, not a case to absorb.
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
    // Ahead of the existence check on purpose: whether the component type has a
    // catalog template yet is not what makes this a caller bug, and reporting
    // "no such template" for one sends the reader hunting a missing file
    // instead of reading the list they just wrote.
    if (isLocaleFanout(relPath)) {
      throw new Error(
        `Cannot re-render "${relPath}" for ${component.type}/${component.name}: ` +
          `it is a per-locale fan-out template, which this function does not ` +
          `expand — rendering it would write a literal "${LOCALE_FANOUT_TOKEN}" ` +
          `catalog for a locale nobody declared. Drop it from the re-render list.`,
      );
    }

    const srcPath = path.join(templateDir, relPath);
    if (!existsSync(srcPath)) {
      throw new Error(
        `Cannot re-render "${relPath}" for ${component.type}/${component.name}: ` +
          `no such template under ${templateDir}.`,
      );
    }

    const destRelPath = applyDefaultLocaleToken(
      templateDestPath(relPath),
      context.i18n.defaultLocale,
    );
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
    // This function has no fan-out: it would write the template's own
    // `__locale__` name into the project as a literal file — a catalog for a
    // locale nobody declared, which `gco-doctor --rule i18n` then reports as
    // drift. Catalogs are translated content and no binding change owns them.
    if (isLocaleFanout(relPath)) continue;
    if (component.type === 'frontend' && isSoleFrontendOnly(relPath, context)) continue;

    const srcPath = path.join(templateDir, relPath);
    const destRelPath = applyDefaultLocaleToken(
      templateDestPath(relPath),
      context.i18n.defaultLocale,
    );
    const destPath = path.join(componentDestDir, destRelPath);

    await mkdir(path.dirname(destPath), { recursive: true });
    const renderedContent = await renderTemplate(srcPath, context);
    await writeFile(destPath, renderedContent, 'utf-8');
    rendered.push(path.join(component.path, destRelPath));
  }

  return rendered;
}
