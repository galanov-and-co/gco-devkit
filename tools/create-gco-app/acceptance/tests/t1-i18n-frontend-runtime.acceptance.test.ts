/**
 * T1 structural — the frontend message runtime is wired, and wired in the one
 * order that works.
 *
 * Every assertion here guards a failure that a BUILD CANNOT SEE. That is the
 * whole reason this file exists at T1 rather than being left to T3:
 *
 *  1. **`src/middleware.ts` missing.** Astro's `i18n` config routes the request
 *     and sets `Astro.currentLocale`; it tells Paraglide nothing. Without the
 *     middleware every message resolves to `baseLocale` and the project ships a
 *     **green build of an all-English "German" site** — right URLs, right
 *     `<html lang>`, wrong copy, no warning from `astro build`, `astro check`
 *     or `seo:check`.
 *
 *  2. **`strategy` reordered.** `globalVariable` must precede `baseLocale`. A
 *     static build has no request, so `setLocale()` needs somewhere to put the
 *     locale; with `baseLocale` ahead of it, every prerendered page resolves to
 *     the default locale whatever its route says. Same silence.
 *
 *  3. **`urlPatterns` not following the base.** Paraglide's default pattern
 *     reads the locale from the FIRST path segment, which is the base on a
 *     project with two or more frontends. Green build, correct server-rendered
 *     shell, and every island hydrating in the base locale.
 *
 *  4. **An inlang plugin loaded from a CDN URL.** The documented form is a
 *     build-time fetch of executable code from outside the lockfile, outside
 *     `minimumReleaseAge` and outside `scan:osv`.
 *
 *  5. **The home page at `src/pages/index.astro`.** Under
 *     `prefixDefaultLocale: true` the authored pages live at
 *     `src/pages/<locale>/` and the root is owned by the locale router. A
 *     root-level page does not corrupt anything — measured on Astro 7.1.3, the
 *     localized pages are byte-identical with and without it — but it is the
 *     losing half of a settled choice: the former `public/index.html` redirected
 *     in `content="0"` against Astro's `content="2"`, and a route at `/` spawns
 *     localized clones that lose to the real pages and log a permanent
 *     `conflicts with higher priority route` warning that reads like a defect.
 *     The edge router replaces that asset so both deployment modes can honor
 *     the stored locale before `Accept-Language`. This stays a design guard,
 *     because a root Astro page still builds green with only a soft warning.
 *
 * Render-only (no install). Sweeps every scenario that has a frontend, on both
 * entry points, because `addComponent` renders a component against the graph as
 * it stood when it was added and `createProject` scaffolds THROUGH it.
 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaAdd,
  generateViaCreate,
  SCENARIOS,
  type GeneratedScaffold,
  type Scenario,
} from '../harness/index.js';
import { userFacingLocales } from '../../src/i18n/pseudo-locale.js';

/** The locale-resolution order Paraglide is configured with. */
const REQUIRED_STRATEGY = ['url', 'globalVariable', 'baseLocale'];

function frontendsOf(scenario: Scenario): { name: string; dir: string }[] {
  return scenario.components
    .filter((c) => c.type === 'frontend')
    .map((c) => ({ name: c.name, dir: path.join('frontend', c.name) }));
}

async function read(scaffold: GeneratedScaffold, ...parts: string[]): Promise<string> {
  return readFile(path.join(scaffold.projectDir, ...parts), 'utf-8');
}

function exists(scaffold: GeneratedScaffold, ...parts: string[]): boolean {
  return existsSync(path.join(scaffold.projectDir, ...parts));
}

/**
 * Parse the `strategy` array out of a generated `astro.config.ts`, in order.
 *
 * Throws rather than returning `undefined` for an absent key: a parser that
 * yields `undefined` turns "the template stopped emitting `strategy`" into a
 * passing test whose expectation happens to be `undefined` too.
 */
function parseStrategy(source: string, label: string): string[] {
  const match = /strategy: \[([^\]]*)\]/.exec(source);
  if (!match) throw new Error(`${label}: astro.config.ts declares no \`strategy\``);

  return match[1]!
    .split(',')
    .map((entry) => entry.trim().replace(/^'|'$/g, ''))
    .filter((entry) => entry.length > 0);
}

/** The `basePrefix` handed to `localeUrlPatterns`, or throw. */
function parseBasePrefix(source: string, label: string): string {
  const match = /basePrefix: '([^']*)'/.exec(source);
  if (!match) {
    throw new Error(
      `${label}: astro.config.ts passes no \`basePrefix\` to localeUrlPatterns — ` +
        'Paraglide is then reading the locale from the base segment',
    );
  }
  return match[1]!;
}

/** The Astro `base`, or throw. */
function parseBase(source: string, label: string): string {
  const match = /^\s*base: '([^']*)',$/m.exec(source);
  if (!match) throw new Error(`${label}: astro.config.ts declares no \`base\``);
  return match[1]!;
}

/** The explicit locale map passed to sitemap(), or throw. */
function parseSitemapI18n(
  source: string,
  label: string,
): { defaultLocale: string; locales: Record<string, string> } {
  const sitemapAt = source.indexOf('sitemap({');
  if (sitemapAt === -1) throw new Error(`${label}: astro.config.ts does not call sitemap()`);

  const sitemapSource = source.slice(sitemapAt);
  const match =
    /i18n:\s*\{\s*defaultLocale:\s*([^,\n]+),\s*locales:\s*\{([\s\S]*?)\n\s*\},\s*\}/m.exec(
      sitemapSource,
    );
  if (!match) {
    throw new Error(
      `${label}: sitemap() has no explicit i18n locale object (an array cannot emit hreflang mappings)`,
    );
  }

  const locales: Record<string, string> = {};
  const entries = match[2]!.matchAll(
    /^\s*(?:'([^']+)'|([A-Za-z_$][A-Za-z0-9_$]*)):\s*'([^']+)',\s*$/gm,
  );
  for (const entry of entries) locales[entry[1] ?? entry[2]!] = entry[3]!;

  return { defaultLocale: match[1]!.trim(), locales };
}

/** The manifest-derived locale identity carried by the live SEO config. */
function parseSeoConfigLocales(
  source: string,
  label: string,
): { defaultLocale: string; overrideLocales: string[] } {
  const defaultMatch = /defaultLocale:\s*'([^']+)'/.exec(source);
  // Prettier keeps a single-MARKET scaffold's empty map inline (`overrides:
  // {},`) — the map is keyed on USER-FACING non-default locales, of which such a
  // project has none — and expands a populated map over multiple lines. Match
  // both shapes;
  // requiring a newline before the overrides close made every default scaffold
  // look as though it had lost its manifest-derived SEO declaration.
  const overridesMatch = /overrides:\s*\{([\s\S]*?)\},\s*\n\s*\},/m.exec(source);
  if (!defaultMatch || !overridesMatch) {
    throw new Error(`${label}: SEO threshold config is not derived from the locale manifest`);
  }

  return {
    defaultLocale: defaultMatch[1]!,
    overrideLocales: [
      ...overridesMatch[1]!.matchAll(
        /^\s*(?:'([^']+)'|([A-Za-z_$][A-Za-z0-9_$]*)):\s*DEFAULT_SEO_THRESHOLDS,/gm,
      ),
    ].map((entry) => entry[1] ?? entry[2]!),
  };
}

interface SpecI18n {
  defaultLocale: string;
  locales: string[];
}

interface DockerInstallInputAudit {
  installStages: string[];
  violations: string[];
}

/**
 * Audit compile-input availability at every `pnpm install` in a Dockerfile.
 *
 * State follows named-stage inheritance, so inputs copied in `base` remain
 * available to `dev` and `build`, while a new stage starting from an image is
 * correctly treated as empty. Joining continuations keeps the check tied to
 * Docker instructions rather than this template's current line wrapping.
 */
function auditDockerInstallInputs(source: string, componentPath: string): DockerInstallInputAudit {
  const stageInputs = new Map<string, Set<'messages' | 'project'>>();
  const installStages: string[] = [];
  const violations: string[] = [];
  let currentStage = '<before FROM>';
  let available = new Set<'messages' | 'project'>();

  const instructions = source.replace(/\\\r?\n\s*/g, ' ').split(/\r?\n/);
  for (const rawInstruction of instructions) {
    const instruction = rawInstruction.trim();
    if (instruction.length === 0 || instruction.startsWith('#')) continue;

    const from = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?$/i.exec(instruction);
    if (from) {
      available = new Set(stageInputs.get(from[1]!) ?? []);
      currentStage = from[2] ?? from[1]!;
      if (from[2]) stageInputs.set(from[2], available);
      continue;
    }

    if (/^COPY\s+/i.test(instruction)) {
      const [, sourcePath, destinationPath] = instruction.split(/\s+/);
      const copiesComponent =
        sourcePath === `${componentPath}/` && destinationPath === `./${componentPath}/`;
      if (
        copiesComponent ||
        (sourcePath === `${componentPath}/project.inlang/` &&
          destinationPath === `./${componentPath}/project.inlang/`)
      ) {
        available.add('project');
      }
      if (
        copiesComponent ||
        (sourcePath === `${componentPath}/messages/` &&
          destinationPath === `./${componentPath}/messages/`)
      ) {
        available.add('messages');
      }
    }

    if (/^RUN\s+/i.test(instruction) && /\bpnpm\s+install\b/.test(instruction)) {
      installStages.push(currentStage);
      const missing = (['project', 'messages'] as const).filter((input) => !available.has(input));
      if (missing.length > 0) {
        violations.push(`${currentStage}: pnpm install precedes ${missing.join(' and ')}`);
      }
    }
  }

  return { installStages, violations };
}

async function readDeclaredLocales(scaffold: GeneratedScaffold): Promise<SpecI18n> {
  const spec = JSON.parse(await read(scaffold, '.gco.spec.json')) as {
    i18n: SpecI18n;
  };
  return spec.i18n;
}

describe('T1 — the frontend message runtime is wired, in the order that works [T1]', () => {
  const created = new Map<string, GeneratedScaffold>();
  const added = new Map<string, GeneratedScaffold>();

  beforeAll(async () => {
    for (const scenario of SCENARIOS) {
      if (frontendsOf(scenario).length === 0) continue;
      created.set(scenario.slug, await generateViaCreate(scenario, { generateLockfile: false }));
      added.set(scenario.slug, await generateViaAdd(scenario, { generateLockfile: false }));
    }
  }, 900_000);

  afterAll(async () => {
    for (const scaffold of [...created.values(), ...added.values()]) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SCENARIOS) {
    const frontends = frontendsOf(scenario);
    if (frontends.length === 0) continue;

    for (const mode of ['create', 'add'] as const) {
      it(`${scenario.slug} (${mode}): every frontend has middleware, in-order strategy, and base-aware patterns`, async () => {
        const scaffold = (mode === 'create' ? created : added).get(scenario.slug)!;
        expect(scaffold.mode).toBe(mode);
        const { defaultLocale, locales } = await readDeclaredLocales(scaffold);

        const asserted: string[] = [];
        for (const frontend of frontends) {
          const label = `${scenario.slug} (${mode}) ${frontend.dir}`;

          // 1. The middleware exists and is the Paraglide one.
          expect(
            exists(scaffold, frontend.dir, 'src', 'middleware.ts'),
            `${label}: no src/middleware.ts — every message would resolve to the base locale, with a green build`,
          ).toBe(true);
          expect(
            await read(scaffold, frontend.dir, 'src', 'middleware.ts'),
            `${label}: middleware.ts does not call paraglideMiddleware`,
          ).toContain('paraglideMiddleware');

          const config = await read(scaffold, frontend.dir, 'astro.config.ts');

          // 2. Strategy order, asserted as an ORDERED array. A membership check
          //    would pass on the reordering this exists to catch.
          const strategy = parseStrategy(config, label);
          expect(strategy, `${label}: strategy order`).toEqual(REQUIRED_STRATEGY);
          expect(
            strategy.indexOf('globalVariable'),
            `${label}: globalVariable must precede baseLocale`,
          ).toBeLessThan(strategy.indexOf('baseLocale'));

          // 3. `urlPatterns` follows the base — the third key of the base
          //    lockstep, alongside `base` and `outDir`.
          const base = parseBase(config, label);
          const expectedPrefix = base === '/' ? '' : `${base.replace(/^\//, '')}/`;
          expect(parseBasePrefix(config, label), `${label}: basePrefix follows base`).toBe(
            expectedPrefix,
          );

          // Sitemap's i18n API requires a segment -> hreflang object. Assert
          // the exact manifest-derived map so an array, a missing locale, or a
          // second hardcoded locale declaration all fail structurally.
          const sitemapI18n = parseSitemapI18n(config, label);
          expect(sitemapI18n.defaultLocale, `${label}: sitemap default locale source`).toBe(
            'DEFAULT_LOCALE',
          );
          expect(sitemapI18n.locales, `${label}: sitemap locale map`).toEqual(
            Object.fromEntries(locales.map((declaredLocale) => [declaredLocale, declaredLocale])),
          );
          expect(
            Object.prototype.hasOwnProperty.call(sitemapI18n.locales, defaultLocale),
            `${label}: sitemap locale map omits the default locale`,
          ).toBe(true);

          const seoConfig = parseSeoConfigLocales(
            await read(
              scaffold,
              frontend.dir,
              'scripts',
              'seo',
              'seo-validation.config.ts',
            ),
            label,
          );
          expect(seoConfig.defaultLocale, `${label}: SEO default locale`).toBe(defaultLocale);
          // USER-FACING, not declared: the SEO threshold map asserts a locale is
          // a MARKET whose copy length is calibrated separately, and a
          // pseudo-locale is not one. Two lines above, the sitemap locale map is
          // compared against the FULL declared list — the two surfaces take
          // different views on purpose, and deriving both from the same list is
          // how one of them silently stops being checked.
          expect(seoConfig.overrideLocales.sort(), `${label}: SEO locale override keys`).toEqual(
            userFacingLocales(locales)
              .filter((declaredLocale) => declaredLocale !== defaultLocale)
              .sort(),
          );

          // Every page-level quality tool must measure the authored locale
          // page, never the component root's redirect stub. Assert all four
          // independently so a hardcoded sole- or multi-frontend answer fails
          // one half of this scenario sweep.
          const localeLanding = base === '/' ? `/${defaultLocale}/` : `${base}/${defaultLocale}/`;
          const axe = JSON.parse(await read(scaffold, frontend.dir, '.axe.json')) as {
            urls: { path: string }[];
          };
          expect(
            axe.urls.map(({ path: target }) => target),
            `${label}: axe targets`,
          ).toEqual([localeLanding]);
          expect(
            await read(scaffold, frontend.dir, '.lighthouserc.cjs'),
            `${label}: Lighthouse target`,
          ).toContain(`url: ['http://localhost${localeLanding}']`);
          const psi = JSON.parse(await read(scaffold, frontend.dir, 'psi.config.json')) as {
            urls: { url: string }[];
          };
          expect(
            psi.urls.map(({ url }) => new URL(url).pathname),
            `${label}: PSI targets`,
          ).toEqual([localeLanding]);
          expect(
            await read(scaffold, frontend.dir, 'tests', 'vrt', 'home.vrt.test.ts'),
            `${label}: VRT target`,
          ).toContain(`page.goto('${localeLanding}')`);

          // 4. inlang plugins come from node_modules, never a CDN.
          const settings = JSON.parse(
            await read(scaffold, frontend.dir, 'project.inlang', 'settings.json'),
          ) as { baseLocale: string; locales: string[]; modules: string[] };

          expect(
            settings.modules.length,
            `${label}: settings.json loads no plugin`,
          ).toBeGreaterThan(0);
          for (const module of settings.modules) {
            expect(module, `${label}: inlang module must be a local path, not a URL`).toMatch(
              /^\.\/node_modules\//,
            );
          }

          // 5. The locale declaration is the manifest's, not a second opinion.
          expect(settings.baseLocale, `${label}: settings.json baseLocale`).toBe(defaultLocale);
          expect([...settings.locales].sort(), `${label}: settings.json locales`).toEqual(
            [...locales].sort(),
          );

          // 6. One catalog per declared locale, at the component root.
          for (const locale of locales) {
            expect(
              exists(scaffold, frontend.dir, 'messages', `${locale}.json`),
              `${label}: no messages/${locale}.json`,
            ).toBe(true);
          }

          // The common formatting boundary is a runtime dependency, never a
          // literal version in an individual component. A presence-only check
          // would let a hand-pinned package silently drift from the catalog.
          const pkg = JSON.parse(await read(scaffold, frontend.dir, 'package.json')) as {
            dependencies?: Record<string, string>;
          };
          expect(
            pkg.dependencies?.['@galanov-and-co/i18n'],
            `${label}: @galanov-and-co/i18n must use the shared catalog`,
          ).toBe('catalog:');
          expect(
            exists(scaffold, frontend.dir, 'src', 'i18n', 'format.ts'),
            `${label}: frontend format boundary is missing`,
          ).toBe(true);

          // The package's prepare hook compiles those catalogs. Docker must
          // therefore make both compile inputs available before EVERY install,
          // including the first install in the shared base stage.
          const dockerfile = await read(scaffold, frontend.dir, 'Dockerfile');
          const dockerAudit = auditDockerInstallInputs(dockerfile, frontend.dir);
          expect(
            dockerAudit.installStages.length,
            `${label}: Dockerfile audit found no dependency-install stage`,
          ).toBeGreaterThan(0);
          expect(
            dockerAudit.violations,
            `${label}: i18n compile inputs must precede every Docker pnpm install`,
          ).toEqual([]);

          // 7. Pages live under the default locale, and NOT at the pages root.
          expect(
            exists(scaffold, frontend.dir, 'src', 'pages', defaultLocale, 'index.astro'),
            `${label}: no src/pages/${defaultLocale}/index.astro`,
          ).toBe(true);
          expect(
            exists(scaffold, frontend.dir, 'src', 'pages', defaultLocale, '_index.meta.ts'),
            `${label}: the localized page lost its co-located OG metadata`,
          ).toBe(true);
          expect(
            exists(scaffold, frontend.dir, 'src', 'pages', 'index.astro'),
            `${label}: src/pages/index.astro is back — Astro localizes route "/" into every ` +
              'locale and those routes win, so every locale would serve this file',
          ).toBe(false);

          // 8. No static root asset may shadow the locale router.
          expect(
            exists(scaffold, frontend.dir, 'public', 'index.html'),
            `${label}: public/index.html shadows root locale negotiation`,
          ).toBe(false);

          asserted.push(frontend.dir);
        }

        // Denominator: the loop is vacuous if the scenario lost its frontends.
        expect(asserted).toHaveLength(frontends.length);
      });
    }
  }

  it('the sweep covers both base branches', () => {
    // A base-blind `urlPatterns` is only reproducible where the base is not the
    // root, so a matrix edit that dropped every multi-frontend scenario would
    // quietly reduce assertion 3 to a tautology.
    expect(SCENARIOS.filter((s) => frontendsOf(s).length === 1).map((s) => s.slug)).toContain(
      'frontend-only',
    );
    expect(SCENARIOS.filter((s) => frontendsOf(s).length >= 2).map((s) => s.slug)).toContain(
      'multi-frontend',
    );
  });

  it('the Docker audit rejects compile inputs copied after dependency installation', () => {
    const componentPath = 'frontend/web';
    const invertedDockerfile = `
      FROM node:26-slim AS base
      RUN pnpm install --frozen-lockfile --filter ./${componentPath}...
      COPY ${componentPath}/project.inlang/ ./${componentPath}/project.inlang/
      COPY ${componentPath}/messages/ ./${componentPath}/messages/
      FROM base AS build
      RUN pnpm install --frozen-lockfile --filter ./${componentPath}...
    `;

    expect(auditDockerInstallInputs(invertedDockerfile, componentPath)).toEqual({
      installStages: ['base', 'build'],
      violations: ['base: pnpm install precedes project and messages'],
    });
  });

  it('the SEO locale parser accepts Prettier canonical empty overrides', () => {
    const singleLocaleConfig = `
      export const defaultConfig = {
        defaultLocale: 'en',
        thresholds: {
          default: DEFAULT_SEO_THRESHOLDS,
          overrides: {},
        },
      };
    `;

    expect(parseSeoConfigLocales(singleLocaleConfig, 'single-locale fixture')).toEqual({
      defaultLocale: 'en',
      overrideLocales: [],
    });
  });
});

/**
 * T1 — the per-argument classification, on rendered source.
 *
 * Render-only, and deliberately so: everything asserted here is a property of
 * WHICH EXPORT AN ARGUMENT NAMES, which is visible in the emitted file and needs
 * no install. The consequences — a double-prefixed hreflang, a pseudo-locale in
 * a sitemap, a negotiated pseudo redirect — are rendered-page facts and live at
 * T3, in `t3-i18n-frontend-runtime.acceptance.test.ts`.
 *
 * The classification is PER ARGUMENT, not per file. Two components pass a
 * locale list twice with opposite requirements, and in both the second argument
 * must stay on the full declared list. Both failures are silent: no throw, no
 * build failure, no red gate. This file is the cheapest thing that fails when
 * someone "tidies" one of them.
 */
describe('T1 — the pseudo-locale narrowing is per-argument [T1]', () => {
  const I18N = { defaultLocale: 'en', locales: ['en', 'de', 'en-XA'] };
  const PSEUDO = 'en-XA';

  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    scaffold = await generateViaCreate(
      SCENARIOS.find((s) => s.slug === 'frontend-only')!,
      { generateLockfile: false, i18n: I18N },
    );
  }, 6 * 60_000);

  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  const FE = 'frontend/main';

  it('exports both views, with the pseudo-locale in the declared one only', async () => {
    const source = await read(scaffold, FE, 'src', 'i18n', 'locales.ts');

    expect(source).toContain("export const LOCALES = ['en', 'de', 'en-XA'] as const;");
    expect(source).toContain("export const USER_FACING_LOCALES = ['en', 'de'] as const;");
  });

  it('BaseLayout narrows the hreflang set and keeps stripLocalePrefix FULL', async () => {
    const source = await read(scaffold, FE, 'src', 'layouts', 'BaseLayout.astro');

    // The two arguments sit inside ONE `alternateLinks` call.
    expect(source).toContain('locales: USER_FACING_LOCALES,');
    expect(source).toContain('path: stripLocalePrefix(Astro.originPathname, LOCALES),');
    // …and the narrow export must not have reached the second one. Asserted as
    // the exact wrong call rather than by counting occurrences, so the message
    // names the defect.
    expect(
      source,
      'stripLocalePrefix was narrowed — every hreflang on the pseudo page is now double-prefixed, silently',
    ).not.toContain('stripLocalePrefix(Astro.originPathname, USER_FACING_LOCALES)');
  });

  it('the page narrows the switcher choices and the switcher keeps swapLocaleInPath FULL', async () => {
    const source = await read(
      scaffold,
      FE,
      'src',
      'modules',
      'locale-switcher',
      'components',
      'LocaleSwitcher.svelte',
    );

    // The page narrows the choices at build and passes them in (PD-99); the
    // island resolves none itself.
    const page = await read(scaffold, FE, 'src', 'pages', 'en', 'index.astro');
    expect(page).toContain('choices={localeChoices(USER_FACING_LOCALES)}');
    expect(source).not.toContain('localeChoices(');
    // `swapLocaleInPath`'s guard validates only the TARGET locale, so omitting
    // the CURRENT page's locale returns `/de/en-XA/about/` and the surrounding
    // try/catch cannot see it — nothing was thrown.
    expect(source).toMatch(/swapLocaleInPath\(\{[\s\S]*?locales: LOCALES,/);
    expect(source).not.toMatch(/swapLocaleInPath\(\{[\s\S]*?locales: USER_FACING_LOCALES,/);
  });

  it('both negotiator entry points take the user-facing view', async () => {
    // Not the shared function — it has one `locales` argument and both the
    // cookie path and the header path go through it. What can be wrong is which
    // list each CALLER hands it, and a deployment runs one of the two.
    const middleware = await read(scaffold, FE, 'src', 'middleware.ts');
    const worker = await read(scaffold, FE, 'src', 'locale-router.ts');

    expect(middleware).toContain('locales: USER_FACING_LOCALES,');
    expect(middleware).not.toContain('locales: LOCALES,');
    expect(worker).toContain('locales: USER_FACING_LOCALES,');
    expect(worker).not.toContain('locales: LOCALES,');
  });

  it('routing, the OG endpoints and the URL patterns stay on the FULL list', async () => {
    // The complement, and it is not decorative: an implementation that had
    // swapped the export globally would satisfy every narrowing assertion above
    // and break the pseudo route outright — `BaseLayout` throws on a route whose
    // locale is absent from the list it was given.
    const config = await read(scaffold, FE, 'astro.config.ts');
    expect(config).toContain('locales: [...LOCALES],');
    expect(config).toContain('locales: LOCALES,'); // localeUrlPatterns
    expect(config).toContain('assertOGFontCoverage(LOCALES);');

    for (const endpoint of ['ssr-workers.ts', 'static.ts']) {
      const source = await read(scaffold, FE, 'src', 'og', 'endpoints', endpoint);
      expect(source, `${endpoint}: the OG endpoints stay on the full list by decision`).toContain(
        'LOCALES',
      );
      expect(source).not.toContain('USER_FACING_LOCALES');
    }
  });

  it('project.inlang stays on the FULL list, so Paraglide compiles the pseudo catalog', async () => {
    // Narrowing this raises NO error. Paraglide simply compiles no pseudo
    // messages, and every downstream pseudo assertion then passes against an
    // empty catalog — three phases before anything would notice.
    const settings = JSON.parse(
      await read(scaffold, FE, 'project.inlang', 'settings.json'),
    ) as { locales: string[] };

    expect(settings.locales).toEqual(I18N.locales);
  });

  it('the sitemap keeps every declared locale in its map and excludes the route by filter', async () => {
    const config = await read(scaffold, FE, 'astro.config.ts');

    // The map must NOT lose the entry: the integration walks its route set
    // unconditionally, so removing it strips that route's alternates and leaves
    // the `<loc>` published.
    const sitemapI18n = parseSitemapI18n(config, 'pseudo-declaring sitemap');
    expect(sitemapI18n.locales).toEqual(
      Object.fromEntries(I18N.locales.map((locale) => [locale, locale])),
    );
    // Exclusion is the `filter` option.
    expect(config).toContain(`const EXCLUDED_SEGMENTS = new Set(['${PSEUDO}']);`);
  });

  it('the SEO threshold map carries the markets and not the pseudo-locale', async () => {
    const parsed = parseSeoConfigLocales(
      await read(scaffold, FE, 'scripts', 'seo', 'seo-validation.config.ts'),
      'pseudo-declaring SEO config',
    );

    expect(parsed.overrideLocales.sort()).toEqual(['de']);
  });

  it('the frontend still ships the pseudo catalog, transformed', async () => {
    // The frontend exclusion is at the SURFACES, not at the catalog: the
    // catalog is what Paraglide compiles, and the pseudo page's whole purpose is
    // to render it.
    const catalog = JSON.parse(
      await read(scaffold, FE, 'messages', `${PSEUDO}.json`),
    ) as Record<string, unknown>;
    const defaultCatalog = JSON.parse(
      await read(scaffold, FE, 'messages', `${I18N.defaultLocale}.json`),
    ) as Record<string, unknown>;

    expect(Object.keys(catalog).sort()).toEqual(Object.keys(defaultCatalog).sort());
    // Asserted on VALUES, not on the file existing: an untransformed English
    // copy has the same key set.
    const changed = Object.keys(defaultCatalog).filter(
      (key) => !key.startsWith('$') && catalog[key] !== defaultCatalog[key],
    );
    expect(changed.length, 'the pseudo catalog is an untransformed English copy').toBeGreaterThan(
      0,
    );
  });
});
