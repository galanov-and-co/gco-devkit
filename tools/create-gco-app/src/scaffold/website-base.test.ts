/**
 * The website `base` is conditional on how many website components a project
 * has, and `WEBSITE_BASE_DEPENDENT_ETA` is the list `addComponent` re-renders
 * when a second website arrives and takes the first off the root base.
 *
 * A hand-maintained list rots silently: the day someone adds a base-dependent
 * branch to another website template, the sibling keeps a stale URL and every
 * gate stays green. So the list is not asserted against a grep — it is asserted
 * against the templates themselves. Every website `.eta` is rendered twice,
 * under a sole-website context and a two-website one, and the set of
 * templates whose output DIFFERS must equal the declared list exactly:
 *
 *  - a new base-dependent branch anywhere → an unlisted differing template → red
 *  - a listed template that stopped differing → a stale entry → red
 *
 * `base` and `outDir` are additionally asserted as a PAIR. Astro's `base` is a
 * serving prefix and `outDir` an output path; the wrangler templates point
 * `[assets] directory` at the parent `dist`, so only the pairing makes the
 * served URL and the emitted file agree. A test asserting one key alone passes
 * on the exact combination that 404s every page.
 *
 * The same derivation runs over `templates/root/`, for the base-dependent files
 * `addComponent` REPORTS instead of re-rendering
 * (`WEBSITE_BASE_STALE_AFTER_REBASE`). Those have no runtime guard at all: the
 * production path only asks whether the rendered file is present in the user's
 * project, so a renamed or split TEMPLATE turns the warning into silence with
 * every gate green. This file is where that mapping is held.
 */

import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../engine/template.js';
import type { Component, TemplateContext } from '../engine/template.js';
import { WEBSITE_BASE_STALE_AFTER_REBASE } from '../add.js';
import { WEBSITE_BASE_DEPENDENT_ETA } from './component.js';
import { templateDestPath } from './template-path.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WEBSITE_TEMPLATE_DIR = path.join(
  PACKAGE_ROOT,
  'templates',
  'components',
  'website',
);
const ROOT_TEMPLATE_DIR = path.join(PACKAGE_ROOT, 'templates', 'root');

/**
 * Every top-level export a module declares, in source order — `'default'` for
 * the default export, the binding name for a named one.
 *
 * This exists because workerd grades the Worker ENTRY module by its export map:
 * it registers every named export as an entrypoint and refuses one that is not
 * a function or an `ExportedHandler`, which is a START-UP failure no build,
 * typecheck or `astro preview` can see (gco-devkit#197). The question is
 * therefore "which names does this module export", not "does it contain this
 * string" — so the assertion is a whole-array `toEqual`, and a named export
 * nobody anticipated fails it.
 *
 * Deliberately a line scanner over the rendered source rather than a parser:
 * these two templates are a handful of lines each and carry no re-export or
 * conditional export forms. It fails CLOSED — a shape it does not recognise
 * yields no name, so an assertion expecting one goes red rather than passing
 * vacuously. The `component-root` case below is its positive control: that
 * module's one named export must come back, or this scanner is blind and both
 * assertions are worthless.
 */
function topLevelExportNames(source: string): string[] {
  const names: string[] = [];
  for (const line of source.split('\n')) {
    const named = /^export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/.exec(
      line,
    );
    if (named?.[1] !== undefined) {
      names.push(named[1]);
      continue;
    }
    if (/^export\s+default\b/.test(line)) {
      names.push('default');
      continue;
    }
    // `export { a, b }` / `export * from …` — named exports in a form this
    // scanner does not resolve. Record the raw line so the assertion fails
    // loudly instead of reporting an export-free module.
    if (/^export\b/.test(line)) names.push(line.trim());
  }
  return names;
}

/**
 * Root templates whose render differs between a one-website and a two-website
 * graph because they ENUMERATE the graph — a second website is one more entry
 * in a list — not because they follow the Astro base.
 *
 * They are the denominator's noise floor: the root derivation compares the same
 * two contexts as the website one, and those contexts necessarily differ by a
 * component, so every graph enumerator differs too. Naming them explicitly is
 * what lets the remainder be read as "base-dependent".
 *
 * Adding a root template that lists components means adding it here. Do that
 * only after answering the question this list exists to force: does the new
 * template follow the base? If it does, it belongs in
 * `WEBSITE_BASE_STALE_AFTER_REBASE` (reported) or in a rewrite list, not here.
 *
 * Known blind spot: an entry here that LATER grows a base-dependent branch
 * stays green, because it already differs for its own reason. Nothing derives
 * that apart — the base is a function of the component list, so no control
 * context isolates it.
 *
 * No worked example is given on purpose. `compose.yaml.eta` looks like the
 * candidate and is not: `create.ts` renders it with `components: []` to emit
 * the traefik-only base, and `scaffold/project-files/compose.ts` appends every
 * website service afterwards — so this template's website loop never runs
 * with a real graph, and its routing rule cannot rot in the way described.
 * Check which surface is live before naming one here.
 */
const ROOT_ETA_GRAPH_ENUMERATORS: readonly string[] = [
  '.github/release-please-manifest.json.eta',
  'compose.yaml.eta',
  'packages/openapi/config.yaml.eta',
  'pnpm-workspace.yaml.eta',
];

const MAIN: Component = { type: 'website', name: 'main', path: 'website/main' };
const ADMIN: Component = { type: 'website', name: 'admin', path: 'website/admin' };

/** The `run_worker_first` line of a rendered wrangler template. */
function workerFirstLine(rendered: string): string {
  const line = rendered.split('\n').find((l) => l.startsWith('run_worker_first'));
  if (line === undefined) throw new Error('no run_worker_first line');
  return line;
}

function contextFor(components: Component[]): TemplateContext {
  return {
    projectName: 'acceptance-app',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/acceptance-app',
    domain: 'example.com',
    componentName: MAIN.name,
    componentPath: MAIN.path,
    components,
    databases: [],
    componentDatabases: [],
    hasComponentType: { website: true, worker: false, go: false },
  };
}

async function collectEtaTemplates(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await collectEtaTemplates(path.join(dir, entry.name), entryRel)));
    } else if (entry.name.endsWith('.eta')) {
      out.push(entryRel);
    }
  }
  return out.sort();
}

/** Templates whose render differs between a sole-website and a 2-website graph. */
async function templatesThatDependOnWebsiteCount(dir: string): Promise<string[]> {
  const templates = await collectEtaTemplates(dir);
  const sole = contextFor([MAIN]);
  const multi = contextFor([MAIN, ADMIN]);

  const differing: string[] = [];
  for (const relPath of templates) {
    const srcPath = path.join(dir, relPath);
    const [asSole, asMulti] = await Promise.all([
      renderTemplate(srcPath, sole),
      renderTemplate(srcPath, multi),
    ]);
    if (asSole !== asMulti) differing.push(relPath);
  }
  return differing;
}

describe('website base — the re-render list is derived from the templates', () => {
  it('every base-dependent website template is declared, and no stale entry is', async () => {
    const differing = await templatesThatDependOnWebsiteCount(WEBSITE_TEMPLATE_DIR);

    // Denominator: an empty diff would satisfy `toEqual([])` against an empty
    // list, and an empty list is what a broken renderer produces.
    expect(differing.length).toBeGreaterThan(0);
    expect(differing).toEqual([...WEBSITE_BASE_DEPENDENT_ETA].sort());
  });

  it('the declared list names templates that exist', async () => {
    const templates = await collectEtaTemplates(WEBSITE_TEMPLATE_DIR);
    for (const relPath of WEBSITE_BASE_DEPENDENT_ETA) {
      expect(templates, `${relPath} is declared but is not a website template`).toContain(
        relPath,
      );
    }
  });
});

/**
 * The reported-not-rewritten half of the same transition.
 *
 * `staleAfterRebase` asks only `existsSync(projectRoot/<path>)`, so it cannot
 * tell "the user deleted their smoke test" from "the template that emits it was
 * renamed" — and must not, because the first is legitimate and throwing on it
 * would crash `gco add` over a file the user owns. The devkit-side half of that
 * question is answered here instead, where a rename reddens the unit suite.
 */
describe('website base — the reported-not-rewritten list is derived from the templates', () => {
  it('every base-dependent root template is either reported or a known graph enumerator', async () => {
    const differing = await templatesThatDependOnWebsiteCount(ROOT_TEMPLATE_DIR);

    // Denominator: an empty diff satisfies set equality against an empty
    // expectation, and an empty diff is what a broken renderer produces.
    expect(differing.length).toBeGreaterThan(0);

    const reportedSources = WEBSITE_BASE_STALE_AFTER_REBASE.map((p) => `${p}.eta`);
    expect(differing).toEqual(
      [...reportedSources, ...ROOT_ETA_GRAPH_ENUMERATORS].sort(),
    );
  });

  it('every reported path is the rendered name of a root template that exists', async () => {
    const rendered = (await collectEtaTemplates(ROOT_TEMPLATE_DIR)).map(templateDestPath);

    expect(WEBSITE_BASE_STALE_AFTER_REBASE.length).toBeGreaterThan(0);
    for (const relPath of WEBSITE_BASE_STALE_AFTER_REBASE) {
      expect(
        rendered,
        `${relPath} is reported as stale after a rebase, but no root template emits it — ` +
          `renaming or splitting the template turns the warning into silence`,
      ).toContain(relPath);
    }
  });
});

describe('website base — base and outDir move in lockstep', () => {
  async function renderAstroConfig(components: Component[]): Promise<string> {
    return renderTemplate(
      path.join(WEBSITE_TEMPLATE_DIR, 'astro.config.ts.eta'),
      contextFor(components),
    );
  }

  it('a sole website serves at the root and emits at the root', async () => {
    const rendered = await renderAstroConfig([MAIN]);
    expect(rendered).toContain("base: '/',");
    expect(rendered).toContain("outDir: 'dist/',");
    // The pairing, stated negatively: neither key may carry the prefixed form.
    expect(rendered).not.toContain("base: '/main'");
    expect(rendered).not.toContain("outDir: 'dist/main/'");
  });

  it('one of two websites serves under its name and emits under its name', async () => {
    const rendered = await renderAstroConfig([MAIN, ADMIN]);
    expect(rendered).toContain("base: '/main',");
    expect(rendered).toContain("outDir: 'dist/main/',");
    expect(rendered).not.toContain("base: '/',");
    expect(rendered).not.toContain("outDir: 'dist/',");
  });

  it('a website added to a project that has none is still the sole one', async () => {
    // `addComponent` renders against the graph INCLUDING the component being
    // added, so a first website always sees exactly one.
    const rendered = await renderAstroConfig([MAIN]);
    expect(rendered).toContain("base: '/',");
  });
});

describe('website base — locale router mounts only at the component root', () => {
  async function renderWrangler(
    template: 'wrangler.static.template.toml.eta' | 'cloudflare.config.ts.eta',
    components: Component[],
  ): Promise<string> {
    return renderTemplate(
      path.join(WEBSITE_TEMPLATE_DIR, 'src/config/templates', template),
      contextFor(components),
    );
  }

  it('renders the static router at / for a sole website, with ASSETS bound', async () => {
    const rendered = await renderWrangler('wrangler.static.template.toml.eta', [MAIN]);
    expect(rendered).toContain('main = "src/locale-router.ts"');
    expect(rendered).toContain('binding = "ASSETS"');
    expect(rendered).toContain('run_worker_first = ["/"]');
    expect(rendered).toContain('not_found_handling = "404-page"');
    // The env `routes` carry `/*` by design; the Worker-first list must not.
    expect(workerFirstLine(rendered)).not.toContain('*');
    expect(rendered).not.toContain('/main/');
  });

  it('renders the component root constant with the same exact value', async () => {
    const templatePath = path.join(
      WEBSITE_TEMPLATE_DIR,
      'src/i18n/component-root.ts.eta',
    );
    const sole = await renderTemplate(templatePath, contextFor([MAIN]));
    const multi = await renderTemplate(templatePath, contextFor([MAIN, ADMIN]));

    // The root is a NAMED export, because a test driving the Worker entry has to
    // ask for the one address it negotiates at — and a probe that hardcoded `/`
    // passes on a sole website while negotiating nothing on a multi-website
    // one. It lives in its OWN module rather than beside the handler: workerd
    // registers every named export of the entry module as an entrypoint and
    // rejects one that is not a function or an `ExportedHandler`, so a constant
    // exported there stops the Worker STARTING (gco-devkit#197).
    expect(topLevelExportNames(sole)).toEqual(['COMPONENT_ROOT']);
    expect(sole).toContain("export const COMPONENT_ROOT = '/'");
    expect(multi).toContain("export const COMPONENT_ROOT = '/main/'");
  });

  it('renders a Worker entry whose only export is the default handler', async () => {
    // The regression guard for gco-devkit#197. `toEqual` on the whole export
    // set, not a `not.toContain` on one name: any named export at all is the
    // defect, whatever it is called.
    const entry = await renderTemplate(
      path.join(WEBSITE_TEMPLATE_DIR, 'src/locale-router.ts'),
      contextFor([MAIN, ADMIN]),
    );

    expect(topLevelExportNames(entry)).toEqual(['default']);
    expect(entry).toContain('componentRoot: COMPONENT_ROOT');
    expect(entry).toContain("from './i18n/component-root.ts'");
    expect(entry).toContain('export default createLocaleRouter');
  });

  it('renders both mode templates at the named root for a multi-website project', async () => {
    const staticMode = await renderWrangler('wrangler.static.template.toml.eta', [MAIN, ADMIN]);
    expect(staticMode).toContain('run_worker_first = ["/main", "/main/"]');
    expect(staticMode).not.toContain('run_worker_first = ["/"]');
    expect(workerFirstLine(staticMode)).not.toContain('*');

    const ssr = await renderWrangler('cloudflare.config.ts.eta', [MAIN, ADMIN]);
    expect(ssr).toContain("const base = '/main';");
    expect(ssr).toContain('assets: { runWorkerFirst: [base, `${base}/`] }');
    expect(ssr).not.toContain("runWorkerFirst: ['/']");
  });

  it('renders the SSR config with the Worker first at / for a sole website', async () => {
    const ssr = await renderWrangler('cloudflare.config.ts.eta', [MAIN]);
    expect(ssr).toContain("assets: { runWorkerFirst: ['/'] }");
    expect(ssr).toContain('ASSETS: bindings.assets()');
  });
});

/**
 * A website whose manifest entry records a `domain` is alone on that host, so it must render as the sole website of a
 * project on that domain does, whatever the project's own domain holds: every website template, not a chosen few.
 */
describe('website base — a website with a domain of its own renders as the only one on its host', () => {
  const OWN: Component = { ...MAIN, domain: 'main.example.org' };

  async function differingTemplates(own: TemplateContext, sole: TemplateContext): Promise<string[]> {
    const differing: string[] = [];
    for (const relPath of await collectEtaTemplates(WEBSITE_TEMPLATE_DIR)) {
      const srcPath = path.join(WEBSITE_TEMPLATE_DIR, relPath);
      const [asOwn, asSole] = await Promise.all([renderTemplate(srcPath, own), renderTemplate(srcPath, sole)]);
      if (asOwn !== asSole) differing.push(relPath);
    }
    return differing;
  }

  it('beside two websites on the project domain, it renders as the sole website of its own domain', async () => {
    const own = contextFor([ADMIN, OWN, { type: 'website', name: 'docs', path: 'website/docs' }]);
    const sole = { ...contextFor([MAIN]), domain: 'main.example.org' };
    expect(await differingTemplates(own, sole)).toEqual([]);
    // Denominator: the same graph with no domain on `main` must differ, or the comparison sees nothing.
    const shared = contextFor([ADMIN, MAIN, { type: 'website', name: 'docs', path: 'website/docs' }]);
    expect(await differingTemplates(shared, sole)).toEqual(
      expect.arrayContaining([...WEBSITE_BASE_DEPENDENT_ETA, 'package.json.eta']),
    );
  });

  it('a subdomain of the project domain renders as its own root, routed through the project zone', async () => {
    const sub: Component = { ...MAIN, domain: 'console.example.com' };
    const rendered = await renderTemplate(
      path.join(WEBSITE_TEMPLATE_DIR, 'src/config/templates/wrangler.static.template.toml.eta'),
      contextFor([ADMIN, sub, { type: 'website', name: 'docs', path: 'website/docs' }]),
    );
    expect(rendered).toContain('run_worker_first = ["/"]');
    expect(rendered).toContain('routes = [ { pattern = "staging.console.example.com/*", zone_name = "example.com" } ]');
    expect(rendered).toContain('routes = [ { pattern = "console.example.com/*", zone_name = "example.com" } ]');
  });

  it('leaves the other website on the project domain at its root', async () => {
    const rendered = await renderTemplate(
      path.join(WEBSITE_TEMPLATE_DIR, 'astro.config.ts.eta'),
      contextFor([MAIN, { ...ADMIN, domain: 'admin.example.org' }]),
    );
    expect(rendered).toContain("base: '/',");
    expect(rendered).toContain("outDir: 'dist/',");
  });
});
