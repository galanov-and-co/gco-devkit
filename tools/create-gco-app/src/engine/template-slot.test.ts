/**
 * `it.slot(name)`: a template's per-binding part, rendered from the binding-kind table's fragment for each of the
 * component's bindings in manifest order. A block slot indents each non-empty line; an inline slot joins the
 * fragments with a separator.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Binding } from '../manifest/bindings.js';
import type { DatabaseResource } from '../manifest/read.js';
import { TEMPLATES_DIR } from '../scaffold/templates-dir.js';
import { fixtureContext } from './template-fixture.js';
import { renderTemplate } from './template.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const MAIN_DB: DatabaseResource = { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public'] };
const AUDIT_DB: DatabaseResource = { type: 'd1', name: 'audit', path: 'edge/d1/audit', schemas: ['public', 'users'] };
/** A Postgres database sharing a D1's name: a d1 binding must never resolve to it. */
const CORE_PG: DatabaseResource = { type: 'postgres', name: 'core', path: 'server/postgres/core', schemas: [] };
const DATABASES = [MAIN_DB, AUDIT_DB, CORE_PG];

const MAIN: Binding = { kind: 'd1', to: 'main' };
const AUDIT: Binding = { kind: 'd1', to: 'audit' };

async function render(
  source: string,
  bindings: Binding[] | undefined,
  extra: { componentDatabases?: DatabaseResource[] } = {},
): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cga-slot-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'probe.ts.eta');
  await writeFile(file, source, 'utf-8');
  return renderTemplate(file, { ...fixtureContext, databases: DATABASES, bindings, ...extra });
}

describe('it.slot', () => {
  it('renders a block slot once per binding, in manifest order, indenting each line', async () => {
    const out = await render("[\n<%= it.slot('generated-binding', { indent: '  ' }) -%>\n]\n", [AUDIT, MAIN]);
    expect(out).toBe(
      "[\n  { name: 'DB_AUDIT', kind: 'd1', to: 'audit', package: '@d1/audit' },\n" +
        "  { name: 'DB_MAIN', kind: 'd1', to: 'main', package: '@d1/main' },\n]\n",
    );
  });

  it('runs the fragment per binding with the binding in scope', async () => {
    const out = await render("<%= it.slot('wrangler-staging') -%>", [AUDIT]);
    expect(out).toBe(
      '[[env.staging.d1_databases]]\nbinding = "DB_AUDIT"\ndatabase_name = "audit-db-staging"\n' +
        'database_id = "placeholder-replace-with-staging-id"\n\n',
    );
  });

  it("gives each bound database its own local database_id, the one its D1 package's wrangler.toml holds", async () => {
    // Miniflare keys a local D1 by its id: two bindings sharing one id share one database in tests and in dev.
    const localId = (toml: string, binding: string): string | undefined =>
      new RegExp(`\\[\\[d1_databases\\]\\]\\nbinding = "${binding}"\\n[^\\[]*?database_id = "([^"]+)"`).exec(toml)?.[1];
    const worker = await render("<%= it.slot('wrangler-bindings') -%>", [MAIN, AUDIT]);
    const [mainId, auditId] = [localId(worker, 'DB_MAIN'), localId(worker, 'DB_AUDIT')];
    expect(mainId).toBeDefined();
    expect(auditId).not.toBe(mainId);
    for (const [dbName, id] of [['main', mainId], ['audit', auditId]] as const) {
      const pkg = await renderTemplate(path.join(TEMPLATES_DIR, 'databases', 'd1', 'wrangler.toml.eta'), {
        ...fixtureContext,
        dbName,
      });
      expect(localId(pkg, 'DB_PUBLIC')).toBe(id);
    }
  });

  it('joins an inline slot with its separator', async () => {
    const out = await render("{ <%= it.slot('package-dev-dependency', { separator: ' ' }) %> }\n", [MAIN, AUDIT]);
    expect(out).toBe('{ "@d1/main": "workspace:*", "@d1/audit": "workspace:*", }\n');
  });

  it.each([[[]], [undefined]])('renders nothing for a component with no bindings (%j)', async (bindings) => {
    expect(await render("a\n<%= it.slot('generated-binding', { indent: '  ' }) -%>\nb\n", bindings)).toBe('a\nb\n');
  });

  it("renders from the component's typed bindings, not its resolved database list", async () => {
    const out = await render("<%= it.slot('package-dev-dependency', { separator: ' ' }) %>\n", [AUDIT], {
      componentDatabases: [MAIN_DB],
    });
    expect(out).toBe('"@d1/audit": "workspace:*",\n');
  });

  it('throws on a slot name no binding kind fills', async () => {
    await expect(render("<%= it.slot('no-such-slot') %>\n", [MAIN])).rejects.toThrow(
      /no binding kind fills slot "no-such-slot"/,
    );
  });

  it('throws on a slot name even with no bindings to render', async () => {
    await expect(render("<%= it.slot('no-such-slot') %>\n", [])).rejects.toThrow(/no binding kind fills slot "no-such-slot"/);
  });

  describe('cross-script bindings', () => {
    const TENANT: Binding = { kind: 'durable-object', to: 'tenant', class: 'Tenant' };
    const CALLS_GATEWAY: Binding = { kind: 'worker', to: 'gateway' };
    const components = [
      ...fixtureContext.components,
      { name: 'tenant', type: 'worker' as const, path: 'edge/workers/tenant', role: 'durable-object' as const, classes: ['Tenant'] },
      { name: 'gateway', type: 'worker' as const, path: 'edge/workers/gateway' },
    ];
    const renderWith = async (source: string, bindings: Binding[]) => {
      const dir = await mkdtemp(path.join(tmpdir(), 'cga-slot-'));
      tempDirs.push(dir);
      const file = path.join(dir, 'probe.eta');
      await writeFile(file, source, 'utf-8');
      return renderTemplate(file, { ...fixtureContext, components, databases: DATABASES, bindings });
    };

    it("names the host's script per env: its worker name, -staging and -production", async () => {
      const out = await renderWith(
        "<%= it.slot('wrangler-bindings') -%><%= it.slot('wrangler-staging') -%><%= it.slot('wrangler-production') -%>",
        [TENANT],
      );
      expect(out).toBe(
        '[[durable_objects.bindings]]\nname = "TENANT"\nclass_name = "Tenant"\nscript_name = "test-project-tenant"\n\n' +
          '[[env.staging.durable_objects.bindings]]\nname = "TENANT"\nclass_name = "Tenant"\n' +
          'script_name = "test-project-tenant-staging"\n\n' +
          '[[env.production.durable_objects.bindings]]\nname = "TENANT"\nclass_name = "Tenant"\n' +
          'script_name = "test-project-tenant-production"\n\n',
      );
    });

    it("names the called worker's script per env in a service binding", async () => {
      const out = await renderWith(
        "<%= it.slot('wrangler-bindings') -%><%= it.slot('wrangler-staging') -%><%= it.slot('wrangler-production') -%>",
        [CALLS_GATEWAY],
      );
      expect(out).toBe(
        '[[services]]\nbinding = "GATEWAY"\nservice = "test-project-gateway"\n\n' +
          '[[env.staging.services]]\nbinding = "GATEWAY"\nservice = "test-project-gateway-staging"\n\n' +
          '[[env.production.services]]\nbinding = "GATEWAY"\nservice = "test-project-gateway-production"\n\n',
      );
    });

    it('renders each kind only into the slots it fills, in manifest order', async () => {
      const out = await renderWith(
        "<%= it.slot('generated-binding', { indent: '  ' }) -%>---\n<%= it.slot('generated-bound-class') -%>---\n" +
          "<%= it.slot('package-dev-dependency', { separator: ' ' }) %>\n",
        [CALLS_GATEWAY, MAIN, TENANT],
      );
      expect(out).toBe(
        "  { name: 'GATEWAY', kind: 'worker', to: 'gateway' },\n" +
          "  { name: 'DB_MAIN', kind: 'd1', to: 'main', package: '@d1/main' },\n" +
          "  { name: 'TENANT', kind: 'durable-object', to: 'tenant', class: 'Tenant', package: '@worker/tenant' },\n" +
          '---\nreadonly TENANT: Tenant;\n---\n' +
          '"@d1/main": "workspace:*", "@worker/tenant": "workspace:*",\n',
      );
    });

    it('throws on a class the host does not hold, and on a worker binding to a host', async () => {
      await expect(
        renderWith("<%= it.slot('generated-binding') %>", [{ kind: 'durable-object', to: 'tenant', class: 'Room' }]),
      ).rejects.toThrow(/binds durable-object "tenant" Room, which names no host holding that class/);
      await expect(renderWith("<%= it.slot('generated-binding') %>", [{ kind: 'worker', to: 'tenant' }])).rejects.toThrow(
        /binds worker "tenant", which names no HTTP worker/,
      );
    });
  });

  it("throws on a binding whose target is no database of the binding's kind", async () => {
    await expect(render("<%= it.slot('generated-binding') %>\n", [{ kind: 'd1', to: 'core' }])).rejects.toThrow(
      /binds d1 "core", which names no D1 database/,
    );
  });
});
