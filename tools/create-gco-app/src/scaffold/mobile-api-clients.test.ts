/**
 * `MOBILE_API_CLIENTS_ETA` is the list `addComponent` re-renders in an existing mobile app when the project gains its
 * first Go service or Worker. It is asserted against the templates, not a grep: every mobile `.eta` is rendered with no
 * API and with a Go service and a Worker, and the set whose output differs must equal the list exactly.
 */

import path from 'node:path';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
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

function contextFor(components: Component[], hasComponentType: TemplateContext['hasComponentType']): TemplateContext {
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
    hasComponentType,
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

const NONE = contextFor([APP], { frontend: false, worker: false, go: false });
const BOTH = contextFor([APP, GO, WORKER], { frontend: false, worker: true, go: true });

describe('MOBILE_API_CLIENTS_ETA', () => {
  it('the two contexts differ in every way a template can read the Go services and Workers', async () => {
    // Negative control: a template that reads only the type flags must differ, or the derivation below is blind to it.
    const dir = await mkdtemp(path.join(tmpdir(), 'mobile-api-clients-'));
    try {
      const probe = path.join(dir, 'probe.ts.eta');
      await writeFile(probe, '<%= it.hasComponentType.go %> <%= it.hasComponentType.worker %>\n');
      expect(await renderTemplate(probe, NONE)).not.toBe(await renderTemplate(probe, BOTH));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('is exactly the mobile templates whose output depends on the Go services and Workers in the graph', async () => {
    const none = NONE;
    const both = BOTH;
    const differing: string[] = [];
    for (const relPath of await collectEtaTemplates(MOBILE_TEMPLATE_DIR)) {
      const srcPath = path.join(MOBILE_TEMPLATE_DIR, relPath);
      const [withNone, withBoth] = await Promise.all([renderTemplate(srcPath, none), renderTemplate(srcPath, both)]);
      if (withNone !== withBoth) differing.push(relPath);
    }
    expect(differing).toEqual([...MOBILE_API_CLIENTS_ETA].sort());
  });
});
