/**
 * `MOBILE_API_CLIENTS_ETA` is the list `addComponent` re-renders in an existing mobile app when the project gains its
 * first Go service or Worker. It is asserted against the templates, not a grep: every mobile `.eta` is rendered with no
 * API and with a Go service and a Worker, and the set whose output differs must equal the list exactly.
 */

import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../engine/template.js';
import type { Component, TemplateContext } from '../engine/template.js';
import { MOBILE_API_CLIENTS_ETA } from './component.js';

const MOBILE_TEMPLATE_DIR = path.join(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'),
  'templates',
  'components',
  'mobile',
);

const APP: Component = { type: 'mobile', name: 'app', path: 'mobile/app' };
const GO: Component = { type: 'go', name: 'server', path: 'server' };
const WORKER: Component = { type: 'worker', name: 'api', path: 'edge/workers/api' };

function contextFor(components: Component[]): TemplateContext {
  return {
    projectName: 'acceptance-app',
    org: 'galanov-and-co',
    orgRepo: 'galanov-and-co/acceptance-app',
    domain: 'example.com',
    componentName: APP.name,
    componentPath: APP.path,
    components,
    databases: [],
    componentDatabases: [],
    hasComponentType: { frontend: false, worker: false, go: false },
  };
}

async function collectEtaTemplates(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await collectEtaTemplates(path.join(dir, entry.name), entryRel)));
    } else if (entry.name.endsWith('.eta')) {
      out.push(entryRel);
    }
  }
  return out.sort();
}

describe('MOBILE_API_CLIENTS_ETA', () => {
  it('is exactly the mobile templates whose output depends on the Go services and Workers in the graph', async () => {
    const none = contextFor([APP]);
    const both = contextFor([APP, GO, WORKER]);
    const differing: string[] = [];
    for (const relPath of await collectEtaTemplates(MOBILE_TEMPLATE_DIR)) {
      const srcPath = path.join(MOBILE_TEMPLATE_DIR, relPath);
      const [withNone, withBoth] = await Promise.all([renderTemplate(srcPath, none), renderTemplate(srcPath, both)]);
      if (withNone !== withBoth) differing.push(relPath);
    }
    expect(differing).toEqual([...MOBILE_API_CLIENTS_ETA].sort());
  });
});
