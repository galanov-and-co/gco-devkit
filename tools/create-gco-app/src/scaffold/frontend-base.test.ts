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
 */

import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../engine/template.js';
import type { Component, TemplateContext } from '../engine/template.js';
import { FRONTEND_BASE_DEPENDENT_ETA } from './component.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FRONTEND_TEMPLATE_DIR = path.join(
  PACKAGE_ROOT,
  'templates',
  'components',
  'frontend',
);

const MAIN: Component = { type: 'frontend', name: 'main', path: 'frontend/main' };
const ADMIN: Component = { type: 'frontend', name: 'admin', path: 'frontend/admin' };

function contextFor(components: Component[]): TemplateContext {
  return {
    projectName: 'acceptance-app',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/acceptance-app',
    domain: 'example.com',
    i18n: { defaultLocale: 'en', locales: ['en'] },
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
async function templatesThatDependOnFrontendCount(): Promise<string[]> {
  const templates = await collectEtaTemplates(FRONTEND_TEMPLATE_DIR);
  const sole = contextFor([MAIN]);
  const multi = contextFor([MAIN, ADMIN]);

  const differing: string[] = [];
  for (const relPath of templates) {
    const srcPath = path.join(FRONTEND_TEMPLATE_DIR, relPath);
    const [asSole, asMulti] = await Promise.all([
      renderTemplate(srcPath, sole),
      renderTemplate(srcPath, multi),
    ]);
    if (asSole !== asMulti) differing.push(relPath);
  }
  return differing;
}

describe('frontend base — the re-render list is derived from the templates', () => {
  it('every base-dependent frontend template is declared, and no stale entry is', async () => {
    const differing = await templatesThatDependOnFrontendCount();

    // Denominator: an empty diff would satisfy `toEqual([])` against an empty
    // list, and an empty list is what a broken renderer produces.
    expect(differing.length).toBeGreaterThan(0);
    expect(differing).toEqual([...FRONTEND_BASE_DEPENDENT_ETA].sort());
  });

  it('the declared list names templates that exist', async () => {
    const templates = await collectEtaTemplates(FRONTEND_TEMPLATE_DIR);
    for (const relPath of FRONTEND_BASE_DEPENDENT_ETA) {
      expect(templates, `${relPath} is declared but is not a frontend template`).toContain(
        relPath,
      );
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
});
