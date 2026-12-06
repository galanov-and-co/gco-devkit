import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WORKER_ROLES } from '../engine/template.js';
import { BINDING_KIND_NAMES } from '../manifest/bindings.js';
import { BINDING_KINDS, bindingFragmentPath } from './binding-kinds.js';
import { TEMPLATES_DIR } from './templates-dir.js';

async function filesUnder(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await filesUnder(dir, entryRel)));
    else out.push(entryRel);
  }
  return out.sort();
}

/** Every slot name a worker template calls with `it.slot('<name>'`. */
async function slotsCalled(): Promise<Set<string>> {
  const root = path.join(TEMPLATES_DIR, 'components', 'worker');
  const called = new Set<string>();
  for (const rel of await filesUnder(root)) {
    const source = await readFile(path.join(root, rel), 'utf-8');
    for (const match of source.matchAll(/it\.slot\('([^']+)'/g)) called.add(match[1]!);
  }
  return called;
}

describe('BINDING_KINDS', () => {
  it('has an entry for every binding kind the manifest accepts, and no other', () => {
    for (const kind of BINDING_KIND_NAMES) expect(BINDING_KINDS[kind], `no table entry for "${kind}"`).toBeDefined();
    expect(Object.keys(BINDING_KINDS).sort()).toEqual([...BINDING_KIND_NAMES].sort());
  });

  it.each(BINDING_KIND_NAMES)('lists exactly the fragment files under templates/bindings/ for "%s"', async (kind) => {
    const listed = Object.values(BINDING_KINDS[kind].fragments).sort();
    expect(await filesUnder(path.join(TEMPLATES_DIR, 'bindings', BINDING_KINDS[kind].dir))).toEqual(listed);
    for (const slot of Object.keys(BINDING_KINDS[kind].fragments)) {
      expect(bindingFragmentPath(kind, slot)).toBe(
        path.join(TEMPLATES_DIR, 'bindings', BINDING_KINDS[kind].dir, BINDING_KINDS[kind].fragments[slot]!),
      );
    }
  });

  it('fills, across its kinds, every slot the worker templates call; no kind lists a slot they never call', async () => {
    const called = await slotsCalled();
    expect(called.size).toBeGreaterThan(0);
    const filled = new Set(BINDING_KIND_NAMES.flatMap((kind) => Object.keys(BINDING_KINDS[kind].fragments)));
    expect([...filled].sort()).toEqual([...called].sort());
    for (const kind of BINDING_KIND_NAMES) {
      for (const slot of Object.keys(BINDING_KINDS[kind].fragments)) expect(called, `"${kind}" fills "${slot}"`).toContain(slot);
    }
  });

  it("fills each part a kind's binding has: a D1's package and blocks, an object's class type, a service's blocks", () => {
    expect(Object.keys(BINDING_KINDS.d1.fragments)).not.toContain('generated-bound-class');
    expect(Object.keys(BINDING_KINDS['durable-object'].fragments)).toContain('generated-bound-class');
    expect(Object.keys(BINDING_KINDS['durable-object'].fragments)).toContain('package-dev-dependency');
    expect(Object.keys(BINDING_KINDS.worker.fragments).sort()).toEqual([
      'generated-binding',
      'wrangler-bindings',
      'wrangler-production',
      'wrangler-staging',
    ]);
  });

  it('lets a worker of either role bind a Durable Object or call an HTTP worker', () => {
    expect([...BINDING_KINDS['durable-object'].roles].sort()).toEqual(['durable-object', 'http']);
    expect([...BINDING_KINDS.worker.roles].sort()).toEqual(['durable-object', 'http']);
  });

  it.each(BINDING_KIND_NAMES)('names the roles that may bind "%s", each a role a worker takes', (kind) => {
    expect(BINDING_KINDS[kind].roles.length).toBeGreaterThan(0);
    for (const role of BINDING_KINDS[kind].roles) expect(WORKER_ROLES).toContain(role);
  });

  it('lets a worker of either role bind a D1 database', () => {
    expect([...BINDING_KINDS.d1.roles].sort()).toEqual(['durable-object', 'http']);
  });

  it('throws on a slot a kind does not fill', () => {
    expect(() => bindingFragmentPath('d1', 'no-such-slot')).toThrow(/binding kind "d1" fills no slot "no-such-slot"/);
  });
});
