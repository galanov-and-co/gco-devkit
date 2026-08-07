/**
 * Derive the exact frontend Eta set that depends on the manifest locale data.
 *
 * The comparison includes destination paths as well as rendered content: the
 * `__defaultLocale__` page token is locale-dependent even when a template's
 * bytes happen not to mention the locale. This makes both drift directions
 * fail — an undeclared dependency and a declared template that stopped
 * depending on locale.
 */

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getFileInfo } from 'prettier';
import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../engine/template.js';
import type { Component, TemplateContext } from '../engine/template.js';
import {
  FRONTEND_LOCALE_DEPENDENT_ETA,
  scaffoldComponent,
} from './component.js';
import { templateDestPath } from './template-path.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TEMPLATE_DIR = path.join(PACKAGE_ROOT, 'templates', 'components', 'frontend');
const MAIN: Component = {
  type: 'frontend',
  name: 'main',
  path: 'frontend/main',
};

/**
 * Independent coverage anchor for every current-use RTL script the frontend
 * runtime and install manifest promise to recognize. Keep this table explicit:
 * deriving it from either production set would let a coordinated deletion from
 * both mirrors shrink the test without a failure.
 */
const REQUIRED_RTL_LOCALES = [
  ['Adlm', 'ff-Adlm'],
  ['Arab', 'ar'],
  ['Aran', 'ur-Aran'],
  ['Hebr', 'he'],
  ['Mand', 'myz-Mand'],
  ['Mend', 'men-Mend'],
  ['Nkoo', 'nqo'],
  ['Rohg', 'rhg'],
  ['Samr', 'smp'],
  ['Syrc', 'syr'],
  ['Thaa', 'dv'],
  ['Yezi', 'ku-Yezi'],
] as const;

async function collectEtaTemplates(dir: string, rel = ''): Promise<string[]> {
  const templates: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      templates.push(...(await collectEtaTemplates(path.join(dir, entry.name), entryRel)));
    } else if (entry.name.endsWith('.eta')) {
      templates.push(entryRel);
    }
  }
  return templates.sort();
}

function contextFor(defaultLocale: string, locales?: string[]): TemplateContext {
  return {
    projectName: 'acceptance-app',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/acceptance-app',
    domain: 'example.com',
    i18n: {
      defaultLocale,
      locales: locales ?? [defaultLocale, defaultLocale === 'en' ? 'de' : 'en'],
    },
    componentName: MAIN.name,
    componentPath: MAIN.path,
    components: [MAIN],
    databases: [],
    componentDatabases: [],
    hasComponentType: { frontend: true, worker: false, go: false },
  };
}

function destinationFor(template: string, defaultLocale: string): string {
  return templateDestPath(template)
    .split('/')
    .map((segment) => (segment === '__defaultLocale__' ? defaultLocale : segment))
    .join('/');
}

/**
 * The contexts the inventory is derived across, pairwise.
 *
 * The first two differ in DEFAULT LOCALE and market set. The third differs from
 * the second by exactly one thing: it declares a **pseudo-locale**. Without it
 * the whole inventory is blind to every pseudo-conditional branch this template
 * tree carries — the narrowed `USER_FACING_LOCALES` literal, the sitemap
 * `filter`, the switcher's mount guard and the SEO threshold map are all
 * invisible under two manifests that declare none, and the inventory would keep
 * passing while that logic went untested.
 *
 * Pairwise across all three, not first-vs-last: a template that differs only
 * between `en+de` and `en+de+en-XA` must be caught even when its `de` and `en`
 * renders happen to agree.
 */
const DERIVATION_CONTEXTS: readonly { defaultLocale: string; locales: string[] }[] = [
  { defaultLocale: 'en', locales: ['en', 'de'] },
  { defaultLocale: 'de', locales: ['de', 'en'] },
  { defaultLocale: 'en', locales: ['en', 'de', 'en-XA'] },
];

async function localeDependentTemplates(): Promise<string[]> {
  const templates = await collectEtaTemplates(TEMPLATE_DIR);
  const contexts = DERIVATION_CONTEXTS.map((c) => ({
    defaultLocale: c.defaultLocale,
    context: contextFor(c.defaultLocale, c.locales),
  }));
  const differing: string[] = [];

  for (const template of templates) {
    const source = path.join(TEMPLATE_DIR, template);
    const rendered = await Promise.all(contexts.map((c) => renderTemplate(source, c.context)));
    const destinations = contexts.map((c) => destinationFor(template, c.defaultLocale));

    const contentDiffers = rendered.some((output) => output !== rendered[0]);
    const destinationDiffers = destinations.some((dest) => dest !== destinations[0]);
    if (contentDiffers || destinationDiffers) {
      differing.push(template);
    }
  }

  return differing;
}

describe('frontend locale — the dependent-template inventory is derived', () => {
  it('declares every locale-dependent Eta template and no stale entry', async () => {
    const differing = await localeDependentTemplates();

    expect(differing.length).toBeGreaterThan(0);
    expect(differing).toEqual([...FRONTEND_LOCALE_DEPENDENT_ETA].sort());
  });

  it('the pseudo-declaring context is load-bearing, not decorative', async () => {
    // Without this, the third context could be deleted and every assertion above
    // would keep passing — an inventory blind to exactly the branches this
    // template tree grew for the pseudo-locale, which is the state the fixture
    // was in before it was extended.
    //
    // Named templates would be a stale enumeration. What is asserted is the
    // PROPERTY: adding a pseudo-locale to a manifest, changing nothing else,
    // changes what at least one template renders.
    const withoutPseudo = contextFor('en', ['en', 'de']);
    const withPseudo = contextFor('en', ['en', 'de', 'en-XA']);
    const templates = await collectEtaTemplates(TEMPLATE_DIR);

    const pseudoSensitive: string[] = [];
    for (const template of templates) {
      const source = path.join(TEMPLATE_DIR, template);
      const [plain, pseudo] = await Promise.all([
        renderTemplate(source, withoutPseudo),
        renderTemplate(source, withPseudo),
      ]);
      if (plain !== pseudo) pseudoSensitive.push(template);
    }

    expect(pseudoSensitive.length).toBeGreaterThan(0);
    // Every one of them is already inventoried — a pseudo-conditional branch in
    // an unlisted template is exactly the drift this file exists to fail on.
    expect(FRONTEND_LOCALE_DEPENDENT_ETA).toEqual(expect.arrayContaining(pseudoSensitive));
  });
});

describe('frontend locale — the pseudo-locale narrowing, at render time', () => {
  const PSEUDO_MARKETS = contextFor('en', ['en', 'de', 'en-XA']);
  const PSEUDO_SOLO = contextFor('en', ['en', 'en-XA']);

  async function render(context: TemplateContext, template: string): Promise<string> {
    return renderTemplate(path.join(TEMPLATE_DIR, template), context);
  }

  it('emits USER_FACING_LOCALES beside LOCALES, with the pseudo-locale only in the latter', async () => {
    const output = await render(PSEUDO_MARKETS, 'src/i18n/locales.ts.eta');

    expect(output).toContain("export const LOCALES = ['en', 'de', 'en-XA'] as const;");
    expect(output).toContain("export const USER_FACING_LOCALES = ['en', 'de'] as const;");
  });

  it('keeps project.inlang on the FULL declared list, so Paraglide compiles the pseudo catalog', async () => {
    // Step 18's site: this must NOT be narrowed, and narrowing it raises no
    // error at all — Paraglide simply compiles no pseudo messages, and every
    // downstream pseudo assertion then passes against an empty catalog. There
    // is nothing between this line and the leak sweep three phases away.
    const settings = JSON.parse(await render(PSEUDO_MARKETS, 'project.inlang/settings.json.eta')) as {
      locales: string[];
    };

    expect(settings.locales).toEqual(['en', 'de', 'en-XA']);
  });

  it('keeps the Astro routing list full and excludes the pseudo route from the sitemap', async () => {
    const output = await render(PSEUDO_MARKETS, 'astro.config.ts.eta');

    // Routing takes every declared locale — a pseudo-locale that does not route
    // makes `BaseLayout` throw on its own page.
    expect(output).toContain('locales: [...LOCALES],');
    // …and the sitemap `filter` is what excludes it, not a missing entry in the
    // integration's `i18n.locales` map, which must still carry every tag.
    expect(output).toContain("const EXCLUDED_SEGMENTS = new Set(['en-XA']);");
    expect(output).toContain("'en-XA': 'en-XA',");
  });

  it('emits no sitemap filter when nothing declares a pseudo-locale', async () => {
    const output = await render(contextFor('en', ['en', 'de']), 'astro.config.ts.eta');

    expect(output).not.toContain('filter:');
    expect(output).not.toContain('EXCLUDED_SEGMENTS');
  });

  it('the emitted sitemap filter matches a whole SEGMENT, not a substring', async () => {
    // The predicate is EXECUTED, not read. Its comment claims segment matching,
    // and without this the claim is untestable prose: swapping
    // `.split('/').some(…)` for `.includes('en-XA')` keeps every other gate
    // green until someone authors a page at `/en/en-XA-guide/` and silently
    // loses it from the sitemap.
    //
    // Executed by importing the emitted lines as a real module rather than
    // through `new Function` — the scaffolder's own lint bans implied eval, and
    // a module import runs the same text under the same parser the build uses.
    const output = await render(PSEUDO_MARKETS, 'astro.config.ts.eta');

    const segments = /^const EXCLUDED_SEGMENTS = new Set\(\[[^\]]*\]\);$/m.exec(output);
    expect(segments, 'no EXCLUDED_SEGMENTS declaration was emitted').not.toBeNull();
    const predicate = /^\s*filter: (\(page\) => .*),$/m.exec(output);
    expect(predicate, 'no sitemap filter was emitted').not.toBeNull();

    const dir = await mkdtemp(path.join(tmpdir(), 'gco-sitemap-filter-'));
    try {
      const modulePath = path.join(dir, 'filter.mjs');
      await writeFile(
        modulePath,
        `${segments![0]}\nexport const filter = ${predicate![1]!};\n`,
        'utf-8',
      );
      const { filter } = (await import(pathToFileURL(modulePath).href)) as {
        filter: (page: string) => boolean;
      };

      expect(filter('https://example.com/en/'), 'a market route').toBe(true);
      expect(filter('https://example.com/en-XA/'), 'the pseudo route').toBe(false);
      expect(filter('https://example.com/en-XA/about/'), 'a pseudo subpage').toBe(false);
      // The substring cases the segment split exists for.
      expect(filter('https://example.com/en/en-XA-guide/'), 'tag as a path prefix').toBe(true);
      expect(filter('https://example.com/de/guide-en-XA/'), 'tag as a path suffix').toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('never emits a robots.txt Disallow for the pseudo-locale', async () => {
    // `noindex` is the mechanism and a `Disallow` DEFEATS it: a disallowed URL
    // is never fetched, so its `noindex` is never read, and the line publishes
    // the otherwise unlinked path in a world-readable file. Step 12 recorded
    // that as a comment, which no gate can see — this is the gate.
    const output = await render(PSEUDO_MARKETS, 'public/robots.txt.eta');

    expect(output).not.toMatch(/^\s*Disallow:/mi);
    expect(output).not.toContain('en-XA');
    // Denominator: the file still says something.
    expect(output).toMatch(/^\s*Allow: \/$/m);
  });

  it('emits no SEO threshold override for the pseudo-locale', async () => {
    // The map asserts a locale is a MARKET whose translated metadata gets
    // calibrated. A pseudo page is `noindex` and carries the default's
    // byte-identical metadata, so an entry for it could never differ.
    const output = await render(PSEUDO_MARKETS, 'scripts/seo/seo-validation.config.ts.eta');

    expect(output).toContain('de: DEFAULT_SEO_THRESHOLDS,');
    expect(output).not.toContain('en-XA');
  });

  it('mounts no switcher on a single-market project that declares a pseudo-locale', async () => {
    // The scaffold-time mount guard. It counts USER-FACING locales, so this
    // project lands on the else-branch — a rail with one name on it is not a
    // control, and an island that is imported but unmounted still costs 2.2 kB
    // gzip because its code joins the chunk the Counter island loads.
    const output = await render(PSEUDO_SOLO, 'src/pages/__defaultLocale__/index.astro.eta');

    // Asserted on the IMPORT, not on the mount, and that is the load-bearing
    // half: the 2.2 kB is paid by importing the module, which pulls its code
    // into the chunk the other island loads, whether or not anything renders
    // it. Asserted as a whole statement because the else-branch's comment
    // legitimately names the component while telling the reader how to add it.
    expect(output).not.toContain("import { LocaleSwitcher } from '@/modules/locale-switcher';");
  });

  it('still mounts the switcher when a second MARKET is declared alongside a pseudo-locale', async () => {
    // The inversion of the case above, so a guard that had been narrowed into
    // never mounting anything fails here rather than passing both.
    const output = await render(PSEUDO_MARKETS, 'src/pages/__defaultLocale__/index.astro.eta');

    expect(output).toContain("import { LocaleSwitcher } from '@/modules/locale-switcher';");
  });

  it('declares only frontend Eta templates that exist', async () => {
    const templates = await collectEtaTemplates(TEMPLATE_DIR);

    for (const template of FRONTEND_LOCALE_DEPENDENT_ETA) {
      expect(templates, `${template} is declared but is not a frontend Eta template`).toContain(
        template,
      );
    }
  });

  it.each(REQUIRED_RTL_LOCALES)(
    'renders the manifest right-to-left for required %s locale %s',
    async (_script, locale) => {
      const manifestTemplate = path.join(TEMPLATE_DIR, 'public', 'site.webmanifest.eta');
      const manifest = JSON.parse(
        await renderTemplate(manifestTemplate, contextFor(locale)),
      ) as Record<string, unknown>;

      expect(manifest).toMatchObject({ lang: locale, dir: 'rtl' });
    },
  );

  it('renders the manifest left-to-right for an LTR default locale', async () => {
    const manifestTemplate = path.join(TEMPLATE_DIR, 'public', 'site.webmanifest.eta');
    const manifest = JSON.parse(
      await renderTemplate(manifestTemplate, contextFor('en')),
    ) as Record<string, unknown>;

    expect(manifest).toMatchObject({ lang: 'en', dir: 'ltr' });
  });

  it('emits a Prettier ignore contract that checks inlang settings only', async () => {
    const projectRoot = await mkdtemp(path.join(tmpdir(), 'cga-inlang-ignore-'));
    try {
      await scaffoldComponent(projectRoot, MAIN, contextFor('en'));
      const componentRoot = path.join(projectRoot, MAIN.path);
      const inlangDir = path.join(componentRoot, 'project.inlang');
      const ignorePath = path.join(componentRoot, '.prettierignore');
      const settingsPath = path.join(inlangDir, 'settings.json');
      const generatedSiblingPath = path.join(inlangDir, 'README.md');
      await writeFile(generatedSiblingPath, '# generated by inlang\n', 'utf8');

      const [settings, generatedSibling] = await Promise.all([
        getFileInfo(settingsPath, { ignorePath }),
        getFileInfo(generatedSiblingPath, { ignorePath }),
      ]);

      expect(settings.ignored, 'project.inlang/settings.json must stay formatted').toBe(false);
      expect(
        generatedSibling.ignored,
        'generated project.inlang siblings must stay excluded',
      ).toBe(true);
    } finally {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });
});
