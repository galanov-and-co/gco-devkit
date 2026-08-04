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
import { fileURLToPath } from 'node:url';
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

function contextFor(defaultLocale: string): TemplateContext {
  return {
    projectName: 'acceptance-app',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/acceptance-app',
    domain: 'example.com',
    i18n: {
      defaultLocale,
      locales: [defaultLocale, defaultLocale === 'en' ? 'de' : 'en'],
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

async function localeDependentTemplates(): Promise<string[]> {
  const templates = await collectEtaTemplates(TEMPLATE_DIR);
  const en = contextFor('en');
  const de = contextFor('de');
  const differing: string[] = [];

  for (const template of templates) {
    const source = path.join(TEMPLATE_DIR, template);
    const [enOutput, deOutput] = await Promise.all([
      renderTemplate(source, en),
      renderTemplate(source, de),
    ]);
    if (
      enOutput !== deOutput ||
      destinationFor(template, 'en') !== destinationFor(template, 'de')
    ) {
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
