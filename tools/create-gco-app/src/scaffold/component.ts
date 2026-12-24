import {
  mkdir,
  writeFile,
  copyFile,
  symlink,
  lstat,
  readlink,
  readFile,
  rm,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { renderTemplate } from '../engine/template.js';
import { websiteHost } from '../engine/website-host.js';
import { backendSpec, isBackend, isWithoutArea } from '../engine/api-prefix.js';
import type { TemplateContext, Component } from '../engine/template.js';
import { componentParts, componentTemplateFiles } from './layers.js';
import { templateDestPath } from './template-path.js';

/** The file a component's template path composes to, or throws naming `use` when its layers ship no such path. */
async function componentTemplate(component: Component, relPath: string, use: string): Promise<string> {
  const srcPath = (await componentTemplateFiles(component.type, componentParts(component))).get(relPath);
  if (srcPath === undefined) {
    throw new Error(
      `Cannot ${use} "${relPath}" for ${component.type}/${component.name}: ` +
        `no such template under templates/components/${component.type}/.`,
    );
  }
  return srcPath;
}

export interface ScaffoldResult {
  /** Files written (relative to project root) */
  componentFiles: string[];
  /** The backend's spec, when it was there already and so left untouched. */
  keptSpec?: string;
}

/**
 * A backend's template for the spec it implements. It scaffolds to the spec's own place (`backendSpec`), once: the
 * spec is the project's from then on, and one the project wrote first is kept.
 */
const SPEC_TEMPLATE = 'openapi.yaml.eta';

/** Write the spec `component` implements unless it exists; returns its path and whether it was written. */
async function writeSpec(
  projectRoot: string,
  component: Component,
  srcPath: string,
  context: TemplateContext,
): Promise<{ source: string; written: boolean }> {
  const { source } = backendSpec(component, context.components);
  const destPath = path.join(projectRoot, source);
  if (existsSync(destPath)) return { source, written: false };
  await mkdir(path.dirname(destPath), { recursive: true });
  await writeFile(destPath, await renderTemplate(srcPath, context), 'utf-8');
  return { source, written: true };
}

/**
 * Scaffold a component from its composed templates (`./layers.ts`) into `projectRoot`.
 *
 * Component files go to `<projectRoot>/<component.path>/`, but for a backend's spec (`SPEC_TEMPLATE`).
 */
export async function scaffoldComponent(
  projectRoot: string,
  component: Component,
  context: TemplateContext,
): Promise<ScaffoldResult> {
  const componentDestDir = path.join(projectRoot, component.path);

  const componentFiles: string[] = [];
  let keptSpec: string | undefined;

  for (const [relPath, srcPath] of await componentTemplateFiles(component.type, componentParts(component))) {
    if (relPath === SPEC_TEMPLATE && isBackend(component)) {
      const { source, written } = await writeSpec(projectRoot, component, srcPath, context);
      if (written) componentFiles.push(source);
      // Without an area the spec is one that several components share, so it being there says nothing.
      if (!written && !isWithoutArea(component)) keptSpec = source;
      continue;
    }
    const destRelPath = templateDestPath(relPath);
    const destPath = path.join(componentDestDir, destRelPath);

    await mkdir(path.dirname(destPath), { recursive: true });

    if (component.type === 'website' && isSoleWebsiteOnly(relPath, context)) {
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

  return { componentFiles, ...(keptSpec === undefined ? {} : { keptSpec }) };
}

/**
 * Website templates written only for a website at the root of its host: one with a `domain` of
 * its own, or the only one on the project's domain (`../engine/website-host.ts`).
 *
 * `public/_headers` holds the staging `noindex` rule, and Cloudflare reads `_headers` only at the
 * assets root. Such a website's `public/` lands there; with several on the project's domain, each
 * build emits under `dist/<name>/`, where the file would be ignored and served as a public asset,
 * so the build writes the rule instead (`src/config/staging-headers.ts`, wired in
 * `astro.config.ts.eta`). On the 1 → 2 transition the existing website's copy is removed or reported:
 * `removeUnchangedSoleWebsiteFiles`, called from `rebaseSiblingWebsites` in `src/add.ts`.
 *
 * Paths are relative to `templates/components/website/`.
 */
export const SOLE_WEBSITE_ONLY_ETA: readonly string[] = ['public/_headers.eta'];

/**
 * Deletes a website's `SOLE_WEBSITE_ONLY_ETA` files that are still exactly as the scaffold
 * rendered them, and returns their project-relative paths. One edited by hand is left in place
 * for the caller to report.
 */
export async function removeUnchangedSoleWebsiteFiles(
  projectRoot: string,
  component: Component,
  context: TemplateContext,
): Promise<string[]> {
  const removed: string[] = [];
  for (const relPath of SOLE_WEBSITE_ONLY_ETA) {
    const destRelPath = path.join(component.path, templateDestPath(relPath));
    const destPath = path.join(projectRoot, destRelPath);
    if (!existsSync(destPath)) continue;
    const scaffolded = await renderTemplate(await componentTemplate(component, relPath, 'compare'), context);
    if ((await readFile(destPath, 'utf-8')) !== scaffolded) continue;
    await rm(destPath);
    removed.push(destRelPath);
  }
  return removed;
}

/**
 * Files a website's `astro.config.ts` imports only once several websites share the project's domain.
 *
 * A website scaffolded before one of them existed lacks it, and the 1 → 2 rebase re-renders
 * its `astro.config.ts` with the import, so `rebaseSiblingWebsites` in `src/add.ts` writes any
 * that are absent (`writeMissingComponentFiles`). Paths are relative to
 * `templates/components/website/`; none is an Eta template.
 */
export const WEBSITE_MULTI_SUPPORT_FILES: readonly string[] = [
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
  const written: string[] = [];
  for (const relPath of relPaths) {
    const destRelPath = path.join(component.path, relPath);
    const destPath = path.join(projectRoot, destRelPath);
    if (existsSync(destPath)) continue;
    await mkdir(path.dirname(destPath), { recursive: true });
    await copyFile(await componentTemplate(component, relPath, 'copy'), destPath);
    written.push(destRelPath);
  }
  return written;
}

/** Whether `relPath` is a `SOLE_WEBSITE_ONLY_ETA` file and the website being rendered shares its host. */
function isSoleWebsiteOnly(relPath: string, context: TemplateContext): boolean {
  return (
    SOLE_WEBSITE_ONLY_ETA.includes(relPath) &&
    !websiteHost(context.componentName ?? '', context.components, context.domain).atRoot
  );
}

/**
 * The website templates whose rendered output depends on how many WEBSITE
 * components share the project's domain — i.e. everything that follows the
 * Astro `base`.
 *
 * The only website on the project's domain serves at `/`; two or more each
 * serve at `/<componentName>/`. A website with a `domain` of its own serves at
 * the root of that host whatever the project holds (`../engine/website-host.ts`).
 * `addComponent` renders each component against the graph as it stood at that
 * moment, so the first website on the project's domain is always rendered as
 * the only one and has to be re-rendered when a second arrives there. This
 * list is what gets re-rendered — deliberately NOT the component's whole `.eta`
 * set, which would also overwrite `package.json`, `index.astro` and
 * `BaseLayout.astro`.
 *
 * Paths are relative to `templates/components/website/`.
 *
 * DO NOT hand-maintain this against a grep. `website-base.test.ts` renders
 * every website `.eta` under a sole-website and a multi-website context and
 * asserts the set that differs is exactly this list — so a new base-dependent
 * branch in any website template fails the unit suite until it is listed here,
 * and an entry that no longer differs fails too. It runs that derivation under
 * a pseudo-declaring manifest as well as a plain one, and requires the same
 * answer from both: a pseudo-conditional branch must not make a template newly
 * base-dependent, or stop one from being so, without this list moving.
 */
export const WEBSITE_BASE_DEPENDENT_ETA: readonly string[] = [
  '.axe.json.eta',
  '.lighthouserc.cjs.eta',
  'astro.config.ts.eta',
  'playwright.vrt.config.ts.eta',
  'psi.config.json.eta',
  'public/robots.txt.eta',
  'src/config/templates/cloudflare.config.ts.eta',
  'src/config/templates/wrangler.static.template.toml.eta',
  'src/i18n/component-root.ts.eta',
  'tests/vrt/home.vrt.test.ts.eta',
  'tests/vrt/layout-inflation.vrt.test.ts.eta',
];

/** The mobile files that list the app's API clients, re-rendered when the project gains an API (`mobile-api-clients.test.ts`). */
export const MOBILE_API_CLIENTS_ETA: readonly string[] = [
  'src/utils/api-clients.ts.eta',
  'tests/api-clients.unit.test.ts.eta',
];

/**
 * The website's i18n machinery: the template files a retrofit copies into an
 * existing project to adopt it (gco-devkit#218, #221).
 * Every file under `src/i18n/` and `scripts/i18n/`, the two entries that
 * negotiate the root (`src/middleware.ts` in SSR mode, `src/locale-router.ts`
 * in static mode), and every template file those import. What `gco-i18n sync`
 * writes is not listed (`WEBSITE_I18N_SYNC_WRITTEN`): a retrofit runs `sync`.
 *
 * Paths are relative to `templates/components/website/`.
 *
 * DO NOT hand-maintain this against a grep. `i18n-closure.test.ts` derives the
 * closure from the files' imports, relative and `@/`, and fails when it differs
 * from this list.
 */
export const WEBSITE_I18N_CLOSURE: readonly string[] = [
  'scripts/i18n/assert-build.ts',
  'scripts/i18n/product-root.ts',
  'src/i18n/assets-ignore.ts',
  'src/i18n/component-root.ts.eta',
  'src/i18n/document-locale.ts',
  'src/i18n/fonts.ts',
  'src/i18n/format.ts',
  'src/i18n/indexing.ts',
  'src/i18n/locale-path.ts',
  'src/i18n/no-fallback.ts',
  'src/i18n/offer.ts',
  'src/i18n/picker-href.ts',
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
  'src/utils/deploy-check.ts',
  'src/utils/staging-noindex.ts',
];

/** The files the closure imports that `gco-i18n sync` writes, never a template. */
export const WEBSITE_I18N_SYNC_WRITTEN: readonly string[] = [
  'src/i18n/catalog.ts',
  'src/i18n/locales.ts',
  'src/i18n/picker-table.ts',
];

/**
 * The website `Dockerfile.eta` lines that copy the product's i18n inputs into
 * the image, which `dev` and `build` hand to `gco-i18n sync` (gco-devkit#221).
 * A retrofit's Dockerfile needs the same two lines.
 */
export const WEBSITE_I18N_DOCKERFILE_COPIES: readonly string[] = [
  'COPY .gco.spec.json ./',
  'COPY i18n/ ./i18n/',
];

/** The website file that lists the project's public backends, re-rendered when the project gains one. */
const WEBSITE_DEV_PROXY_ETA = 'src/config/dev-proxy.ts.eta';

/** sha256 of the dev proxy each website was given before it listed the project's backends. */
const DEV_PROXY_BEFORE_AREAS = 'b4775ab9dbd0af3d8e772ec49930b04778192e0f0991c72e0ec395e0999ab1ae';

/**
 * Re-render `website`'s dev proxy for the backends of `context`, unless it was edited: one that is not what the
 * scaffold wrote for `componentsBefore` is left as it is. Returns the file and whether it was rewritten, or undefined
 * for a website without one.
 */
export async function rescaffoldUneditedDevProxy(
  projectRoot: string,
  website: Component,
  { context, componentsBefore }: { context: TemplateContext; componentsBefore: Component[] },
): Promise<{ file: string; rewritten: boolean } | undefined> {
  const file = path.join(website.path, templateDestPath(WEBSITE_DEV_PROXY_ETA));
  const destPath = path.join(projectRoot, file);
  if (!existsSync(destPath)) return undefined;
  const current = await readFile(destPath, 'utf-8');
  const template = await componentTemplate(website, WEBSITE_DEV_PROXY_ETA, 're-render');
  const unedited =
    current === (await renderTemplate(template, { ...context, components: componentsBefore })) ||
    createHash('sha256').update(current).digest('hex') === DEV_PROXY_BEFORE_AREAS;
  if (unedited) await writeFile(destPath, await renderTemplate(template, context), 'utf-8');
  return { file, rewritten: unedited };
}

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
  const componentDestDir = path.join(projectRoot, component.path);

  const rendered: string[] = [];

  for (const relPath of templateRelPaths) {
    const srcPath = await componentTemplate(component, relPath, 're-render');
    const destRelPath = templateDestPath(relPath);
    const destPath = path.join(componentDestDir, destRelPath);

    await mkdir(path.dirname(destPath), { recursive: true });
    await writeFile(destPath, await renderTemplate(srcPath, context), 'utf-8');
    rendered.push(path.join(component.path, destRelPath));
  }

  return rendered;
}

/** The Go service's example module, which serves the example route of the spec it is scaffolded with. */
const GO_EXAMPLE_MODULE = 'modules/greeting';

/**
 * Whether a Go service already in the project still serves the example route: its spec has it only while the module is
 * there, and a service from before areas never had it. `cmd/main.go` calls the module, so a re-render follows this.
 */
function servesExample(projectRoot: string, component: Component): boolean {
  return !isWithoutArea(component) && existsSync(path.join(projectRoot, component.path, GO_EXAMPLE_MODULE));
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
  const componentDestDir = path.join(projectRoot, component.path);
  const withExample = servesExample(projectRoot, component);

  const rendered: string[] = [];

  for (const [relPath, srcPath] of await componentTemplateFiles(component.type, componentParts(component))) {
    if (!relPath.endsWith('.eta')) continue;
    if (!withExample && relPath.startsWith(`${GO_EXAMPLE_MODULE}/`)) continue;
    // The spec is the project's own once written.
    if (relPath === SPEC_TEMPLATE && isBackend(component)) continue;
    if (component.type === 'website' && isSoleWebsiteOnly(relPath, context)) continue;

    const destRelPath = templateDestPath(relPath);
    const destPath = path.join(componentDestDir, destRelPath);

    await mkdir(path.dirname(destPath), { recursive: true });
    const renderedContent = await renderTemplate(srcPath, { ...context, withoutExample: !withExample });
    await writeFile(destPath, renderedContent, 'utf-8');
    rendered.push(path.join(component.path, destRelPath));
  }

  return rendered;
}
