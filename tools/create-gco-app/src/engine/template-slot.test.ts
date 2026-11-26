/**
 * `it.slot(name)`: a template's per-binding part, rendered from the binding-kind table's fragment for each of the
 * component's bindings in manifest order. A block slot indents each non-empty line; an inline slot joins the
 * fragments with a separator.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DatabaseResource } from '../manifest/read.js';
import { fixtureContext } from './template-fixture.js';
import { renderTemplate } from './template.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function render(source: string, componentDatabases: DatabaseResource[] | undefined): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cga-slot-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'probe.ts.eta');
  await writeFile(file, source, 'utf-8');
  return renderTemplate(file, { ...fixtureContext, componentDatabases });
}

const MAIN: DatabaseResource = { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public'] };
const AUDIT: DatabaseResource = { type: 'd1', name: 'audit', path: 'edge/d1/audit', schemas: ['public', 'users'] };

describe('it.slot', () => {
  it('renders a block slot once per binding, in manifest order, indenting each line', async () => {
    const out = await render("{\n<%= it.slot('test-mock-binding', { indent: '  ' }) -%>\n}\n", [AUDIT, MAIN]);
    expect(out).toBe('{\n  DB_AUDIT: createMockDbBinding(),\n  DB_MAIN: createMockDbBinding(),\n}\n');
  });

  it('runs the fragment per binding with the binding in scope', async () => {
    const out = await render("<%= it.slot('test-migrations') -%>\n", [AUDIT]);
    expect(out).toBe(
      "readD1Migrations(path.join(projectRoot, '../../d1/audit/public/migrations')),\n" +
        "readD1Migrations(path.join(projectRoot, '../../d1/audit/users/migrations')),\n",
    );
  });

  it('joins an inline slot with its separator', async () => {
    const out = await render("{ <%= it.slot('test-env-param', { separator: '; ' }) %> }\n", [MAIN, AUDIT]);
    expect(out).toBe('{ DB_MAIN: D1Database; DB_AUDIT: D1Database }\n');
  });

  it.each([[[]], [undefined]])('renders nothing for a component with no bindings (%j)', async (dbs) => {
    expect(await render("a\n<%= it.slot('test-mock-binding', { indent: '  ' }) -%>\nb\n", dbs)).toBe('a\nb\n');
  });

  it('throws on a slot name no binding kind fills', async () => {
    await expect(render("<%= it.slot('no-such-slot') %>\n", [MAIN])).rejects.toThrow(
      /no binding kind fills slot "no-such-slot"/,
    );
  });

  it('throws on a slot name even with no bindings to render', async () => {
    await expect(render("<%= it.slot('no-such-slot') %>\n", [])).rejects.toThrow(/no binding kind fills slot "no-such-slot"/);
  });

  it('throws on a bound database of a type no binding kind covers', async () => {
    const postgres: DatabaseResource = { type: 'postgres', name: 'core', path: 'server/postgres/core', schemas: [] };
    await expect(render("<%= it.slot('test-mock-binding') %>\n", [postgres])).rejects.toThrow(
      /Bound database "core" of type "postgres" has no binding kind/,
    );
  });
});
