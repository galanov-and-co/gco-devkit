/**
 * The frontend `base` is conditional on how many frontend components a project
 * has, and `FRONTEND_BASE_DEPENDENT_ETA` is the list `addComponent` re-renders
 * when a second frontend arrives and takes the first off the root base.
 *
 * A hand-maintained list rots silently: the day someone adds a base-dependent
 * branch to another frontend template, the sibling keeps a stale URL and every
 * gate stays green. So the list is not asserted against a grep — it is asserted
 * against the templates themselves. Every frontend `.eta` is rendered twice,
 * under a sole-frontend context and a two-frontend one, and the set of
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
 * (`FRONTEND_BASE_STALE_AFTER_REBASE`). Those have no runtime guard at all: the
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
import { FRONTEND_BASE_STALE_AFTER_REBASE } from '../add.js';
import { FRONTEND_BASE_DEPENDENT_ETA } from './component.js';
import { templateDestPath } from './template-path.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FRONTEND_TEMPLATE_DIR = path.join(
  PACKAGE_ROOT,
  'templates',
  'components',
  'frontend',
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
 * Root templates whose render differs between a one-frontend and a two-frontend
 * graph because they ENUMERATE the graph — a second frontend is one more entry
 * in a list — not because they follow the Astro base.
 *
 * They are the denominator's noise floor: the root derivation compares the same
 * two contexts as the frontend one, and those contexts necessarily differ by a
 * component, so every graph enumerator differs too. Naming them explicitly is
 * what lets the remainder be read as "base-dependent".
 *
 * Adding a root template that lists components means adding it here. Do that
 * only after answering the question this list exists to force: does the new
 * template follow the base? If it does, it belongs in
 * `FRONTEND_BASE_STALE_AFTER_REBASE` (reported) or in a rewrite list, not here.
 *
 * Known blind spot: an entry here that LATER grows a base-dependent branch
 * stays green, because it already differs for its own reason. Nothing derives
 * that apart — the base is a function of the component list, so no control
 * context isolates it.
 *
 * No worked example is given on purpose. `compose.yaml.eta` looks like the
 * candidate and is not: `create.ts` renders it with `components: []` to emit
 * the traefik-only base, and `scaffold/project-files/compose.ts` appends every
 * frontend service afterwards — so this template's frontend loop never runs
 * with a real graph, and its routing rule cannot rot in the way described.
 * Check which surface is live before naming one here.
 */
const ROOT_ETA_GRAPH_ENUMERATORS: readonly string[] = [
  '.github/release-please-config.json.eta',
  '.github/release-please-manifest.json.eta',
  'compose.yaml.eta',
  'packages/openapi/config.yaml.eta',
  'pnpm-workspace.yaml.eta',
];

const MAIN: Component = { type: 'frontend', name: 'main', path: 'frontend/main' };
const ADMIN: Component = { type: 'frontend', name: 'admin', path: 'frontend/admin' };

/**
 * The locale declarations the base-dependence derivation is run under.
 *
 * Two, not one, and the second is why: without a pseudo-declaring manifest this
 * inventory is derived entirely from templates rendered under a declaration
 * that carries no pseudo-locale, so every pseudo-conditional branch is
 * unreachable and the inventory cannot see whether one of them made a template
 * newly base-dependent — or stopped one from being so. The two are compared, so
 * the answer must be the same set under both.
 */
const LOCALE_DECLARATIONS: readonly { label: string; locales: string[] }[] = [
  { label: 'no pseudo-locale', locales: ['en'] },
  { label: 'a declared pseudo-locale', locales: ['en', 'en-XA'] },
];

/** The `run_worker_first` line of a rendered wrangler template. */
function workerFirstLine(rendered: string): string {
  const line = rendered.split('\n').find((l) => l.startsWith('run_worker_first'));
  if (line === undefined) throw new Error('no run_worker_first line');
  return line;
}

function contextFor(components: Component[], locales: string[] = ['en']): TemplateContext {
  return {
    projectName: 'acceptance-app',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/acceptance-app',
    domain: 'example.com',
    i18n: { defaultLocale: 'en', locales },
    componentName: MAIN.name,
    componentPath: MAIN.path,
    components,
    databases: [],
    componentDatabases: [],
    hasComponentType: { frontend: true, worker: false, go: false },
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

/** Templates whose render differs between a sole-frontend and a 2-frontend graph. */
async function templatesThatDependOnFrontendCount(
  dir: string,
  locales: string[] = ['en'],
): Promise<string[]> {
  const templates = await collectEtaTemplates(dir);
  const sole = contextFor([MAIN], locales);
  const multi = contextFor([MAIN, ADMIN], locales);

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

describe('frontend base — the re-render list is derived from the templates', () => {
  for (const { label, locales } of LOCALE_DECLARATIONS) {
    it(`every base-dependent frontend template is declared, and no stale entry is — under ${label}`, async () => {
      const differing = await templatesThatDependOnFrontendCount(FRONTEND_TEMPLATE_DIR, locales);

      // Denominator: an empty diff would satisfy `toEqual([])` against an empty
      // list, and an empty list is what a broken renderer produces.
      expect(differing.length).toBeGreaterThan(0);
      expect(differing).toEqual([...FRONTEND_BASE_DEPENDENT_ETA].sort());
    });
  }

  it('the declared list names templates that exist', async () => {
    const templates = await collectEtaTemplates(FRONTEND_TEMPLATE_DIR);
    for (const relPath of FRONTEND_BASE_DEPENDENT_ETA) {
      expect(templates, `${relPath} is declared but is not a frontend template`).toContain(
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
describe('frontend base — the reported-not-rewritten list is derived from the templates', () => {
  it('every base-dependent root template is either reported or a known graph enumerator', async () => {
    const differing = await templatesThatDependOnFrontendCount(ROOT_TEMPLATE_DIR);

    // Denominator: an empty diff satisfies set equality against an empty
    // expectation, and an empty diff is what a broken renderer produces.
    expect(differing.length).toBeGreaterThan(0);

    const reportedSources = FRONTEND_BASE_STALE_AFTER_REBASE.map((p) => `${p}.eta`);
    expect(differing).toEqual(
      [...reportedSources, ...ROOT_ETA_GRAPH_ENUMERATORS].sort(),
    );
  });

  it('every reported path is the rendered name of a root template that exists', async () => {
    const rendered = (await collectEtaTemplates(ROOT_TEMPLATE_DIR)).map(templateDestPath);

    expect(FRONTEND_BASE_STALE_AFTER_REBASE.length).toBeGreaterThan(0);
    for (const relPath of FRONTEND_BASE_STALE_AFTER_REBASE) {
      expect(
        rendered,
        `${relPath} is reported as stale after a rebase, but no root template emits it — ` +
          `renaming or splitting the template turns the warning into silence`,
      ).toContain(relPath);
    }
  });
});

describe('frontend base — base and outDir move in lockstep', () => {
  async function renderAstroConfig(components: Component[]): Promise<string> {
    return renderTemplate(
      path.join(FRONTEND_TEMPLATE_DIR, 'astro.config.ts.eta'),
      contextFor(components),
    );
  }

  it('a sole frontend serves at the root and emits at the root', async () => {
    const rendered = await renderAstroConfig([MAIN]);
    expect(rendered).toContain("base: '/',");
    expect(rendered).toContain("outDir: 'dist/',");
    // The pairing, stated negatively: neither key may carry the prefixed form.
    expect(rendered).not.toContain("base: '/main'");
    expect(rendered).not.toContain("outDir: 'dist/main/'");
  });

  it('one of two frontends serves under its name and emits under its name', async () => {
    const rendered = await renderAstroConfig([MAIN, ADMIN]);
    expect(rendered).toContain("base: '/main',");
    expect(rendered).toContain("outDir: 'dist/main/',");
    expect(rendered).not.toContain("base: '/',");
    expect(rendered).not.toContain("outDir: 'dist/',");
  });

  it('a frontend added to a project that has none is still the sole one', async () => {
    // `addComponent` renders against the graph INCLUDING the component being
    // added, so a first frontend always sees exactly one.
    const rendered = await renderAstroConfig([MAIN]);
    expect(rendered).toContain("base: '/',");
  });

  /**
   * The THIRD key on the same value: Paraglide's `urlPatterns`.
   *
   * Its `url` strategy reads the locale from the first path segment, which is
   * the BASE once a project has two frontends. A base-blind pattern list fails
   * in complete silence — green build, zero warnings, a clean `astro check`, a
   * correct server-rendered shell, and every island hydrating in the base
   * locale. Only a post-hydration assertion in a browser sees it, and only on a
   * multi-frontend project.
   *
   * Astro exposes no hook that could keep a hand-written pattern in sync with
   * `base`, so the scaffolder derives both from one value and this is where
   * they are held together.
   */
  it('the Paraglide base prefix follows the base, in both branches', async () => {
    const sole = await renderAstroConfig([MAIN]);
    expect(sole).toContain("base: '/',");
    expect(sole).toContain("basePrefix: '',");

    const multi = await renderAstroConfig([MAIN, ADMIN]);
    expect(multi).toContain("base: '/main',");
    // With the trailing slash, and without a leading one: `localeUrlPatterns`
    // throws on either mistake rather than emitting a pattern matching nothing.
    expect(multi).toContain("basePrefix: 'main/',");
    expect(multi).not.toContain("basePrefix: '',");
  });

  it('the strategy order survives both branches', async () => {
    // `globalVariable` must precede `baseLocale`, or a build with no request has
    // nowhere to put the locale and every prerendered page resolves to the
    // default one. Nothing about the base should ever touch this.
    for (const components of [[MAIN], [MAIN, ADMIN]]) {
      const rendered = await renderAstroConfig(components);
      expect(rendered).toContain("strategy: ['url', 'globalVariable', 'baseLocale'],");
    }
  });
});

describe('frontend base — locale router mounts only at the component root', () => {
  async function renderWrangler(
    template: 'wrangler.static.template.toml.eta' | 'wrangler.template.toml.eta',
    components: Component[],
  ): Promise<string> {
    return renderTemplate(
      path.join(FRONTEND_TEMPLATE_DIR, 'src/config/templates', template),
      contextFor(components),
    );
  }

  it('renders the static router at / for a sole frontend, with ASSETS bound', async () => {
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
      FRONTEND_TEMPLATE_DIR,
      'src/i18n/component-root.ts.eta',
    );
    const sole = await renderTemplate(templatePath, contextFor([MAIN]));
    const multi = await renderTemplate(templatePath, contextFor([MAIN, ADMIN]));

    // The root is a NAMED export, because a test driving the Worker entry has to
    // ask for the one address it negotiates at — and a probe that hardcoded `/`
    // passes on a sole frontend while negotiating nothing on a multi-frontend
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
      path.join(FRONTEND_TEMPLATE_DIR, 'src/locale-router.ts'),
      contextFor([MAIN, ADMIN]),
    );

    expect(topLevelExportNames(entry)).toEqual(['default']);
    expect(entry).toContain('componentRoot: COMPONENT_ROOT');
    expect(entry).toContain("from './i18n/component-root.ts'");
    expect(entry).toContain('export default createLocaleRouter');
  });

  it('renders both mode templates at the named root for a multi-frontend project', async () => {
    for (const template of ['wrangler.static.template.toml.eta', 'wrangler.template.toml.eta'] as const) {
      const rendered = await renderWrangler(template, [MAIN, ADMIN]);
      expect(rendered).toContain('run_worker_first = ["/main", "/main/"]');
      expect(rendered).not.toContain('run_worker_first = ["/"]');
      expect(workerFirstLine(rendered)).not.toContain('*');
    }
  });
});
