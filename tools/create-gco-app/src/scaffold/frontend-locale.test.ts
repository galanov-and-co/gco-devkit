/**
 * Derive the exact frontend Eta set that depends on the manifest locale data.
 *
 * The comparison includes destination paths as well as rendered content: the
 * `__defaultLocale__` page token is locale-dependent even when a template's
 * bytes happen not to mention the locale. This makes both drift directions
 * fail — an undeclared dependency and a declared template that stopped
 * depending on locale.
 */

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../engine/template.js';
import type { Component, TemplateContext } from '../engine/template.js';
import { FRONTEND_LOCALE_DEPENDENT_ETA } from './component.js';
import { templateDestPath } from './template-path.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TEMPLATE_DIR = path.join(PACKAGE_ROOT, 'templates', 'components', 'frontend');
const MAIN: Component = {
  type: 'frontend',
  name: 'main',
  path: 'frontend/main',
};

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

  it('derives manifest language and direction from the default locale', async () => {
    const manifestTemplate = path.join(TEMPLATE_DIR, 'public', 'site.webmanifest.eta');
    const [ltr, rtl] = await Promise.all([
      renderTemplate(manifestTemplate, contextFor('en')),
      renderTemplate(manifestTemplate, contextFor('ar')),
    ]);

    expect(JSON.parse(ltr)).toMatchObject({ lang: 'en', dir: 'ltr' });
    expect(JSON.parse(rtl)).toMatchObject({ lang: 'ar', dir: 'rtl' });
  });
});
