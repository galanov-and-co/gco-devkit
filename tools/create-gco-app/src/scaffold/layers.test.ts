/**
 * Template layers: a component's templates composed from a base and overlays.
 *
 * An overlay replaces a base file only where it declares the path, so two layers writing one path by accident
 * is an error rather than a silent last-writer-wins.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { COMPONENT_LAYERS, componentParts, componentTemplateFiles, composeLayers, layerChain, takesI18n } from './layers.js';
import type { TemplateLayer } from './layers.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A template root holding `files` (layer-relative paths, each prefixed by its layer directory). */
async function fixtureRoot(files: string[]): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'cga-layers-'));
  tempDirs.push(root);
  for (const file of files) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), file, 'utf-8');
  }
  return root;
}

const BASE: TemplateLayer = { dir: 'base' };

describe('composeLayers', () => {
  it('maps each composed path to the layer file that supplies it', async () => {
    const root = await fixtureRoot(['base/a.ts', 'base/src/b.ts.eta', 'http/src/c.ts']);
    const files = await composeLayers(root, [BASE, { dir: 'http' }]);
    expect([...files.entries()]).toEqual([
      ['a.ts', path.join(root, 'base/a.ts')],
      ['src/b.ts.eta', path.join(root, 'base/src/b.ts.eta')],
      ['src/c.ts', path.join(root, 'http/src/c.ts')],
    ]);
  });

  it('lets an overlay replace a base file it declares', async () => {
    const root = await fixtureRoot(['base/src/index.ts', 'http/src/index.ts']);
    const files = await composeLayers(root, [BASE, { dir: 'http', replaces: ['src/index.ts'] }]);
    expect(files.get('src/index.ts')).toBe(path.join(root, 'http/src/index.ts'));
  });

  it('refuses two layers writing one path undeclared', async () => {
    const root = await fixtureRoot(['base/src/index.ts', 'http/src/index.ts']);
    await expect(composeLayers(root, [BASE, { dir: 'http' }])).rejects.toThrow(
      /Scaffold path "src\/index\.ts" is written by layers "base" and "http"/,
    );
  });

  it.each([
    ['src/x.ts.eta', 'src/x.ts'],
    ['gitignore', '.gitignore'],
  ])('refuses two layers writing one scaffold path undeclared: base/%s beside http/%s', async (earlier, later) => {
    const root = await fixtureRoot([`base/${earlier}`, `http/${later}`]);
    await expect(composeLayers(root, [BASE, { dir: 'http' }])).rejects.toThrow(
      /is written by layers "base" and "http"/,
    );
  });

  it.each([
    ['src/x.ts.eta', 'src/x.ts'],
    ['gitignore', '.gitignore'],
  ])('composes a declared replacement of base/%s by http/%s to one entry', async (earlier, later) => {
    const root = await fixtureRoot([`base/${earlier}`, `http/${later}`]);
    const files = await composeLayers(root, [BASE, { dir: 'http', replaces: [later] }]);
    expect([...files.entries()]).toEqual([[later, path.join(root, `http/${later}`)]]);
  });

  it('refuses a declared replacement of a path no earlier layer writes', async () => {
    const root = await fixtureRoot(['base/a.ts', 'http/src/index.ts']);
    await expect(composeLayers(root, [BASE, { dir: 'http', replaces: ['src/index.ts'] }])).rejects.toThrow(
      /"http" declares it replaces "src\/index\.ts", which no earlier layer writes/,
    );
  });

  it('refuses a declared replacement the layer does not ship', async () => {
    const root = await fixtureRoot(['base/src/index.ts', 'http/other.ts']);
    await expect(composeLayers(root, [BASE, { dir: 'http', replaces: ['src/index.ts'] }])).rejects.toThrow(
      /"http" declares it replaces "src\/index\.ts", which it does not ship/,
    );
  });

  it.each([
    { file: 'http/.prettierignore', replaces: [] },
    { file: 'http/tests/.prettierignore', replaces: [] },
    { file: 'http/tests/.prettierignore.eta', replaces: [] },
    { file: 'http/.prettierignore.eta', replaces: ['.prettierignore.eta'] },
  ])('refuses a .prettierignore outside the base layer: $file', async ({ file, replaces }) => {
    const root = await fixtureRoot(['base/.prettierignore', file]);
    await expect(composeLayers(root, [BASE, { dir: 'http', replaces }])).rejects.toThrow(
      /\.prettierignore belongs to the base layer only/,
    );
  });

  it('refuses a layer directory that does not exist', async () => {
    const root = await fixtureRoot(['base/a.ts']);
    await expect(composeLayers(root, [BASE, { dir: 'http' }])).rejects.toThrow(/Template layer "http" has no directory/);
  });
});

describe('the worker template layers', () => {
  it('compose base, the role overlays and the i18n part, in that order', () => {
    expect(COMPONENT_LAYERS.worker?.map((layer) => layer.dir)).toEqual([
      'base',
      'http',
      'durable-object',
      'i18n/http',
      'i18n/durable-object',
    ]);
  });

  it('give a host the durable-object overlay alone: its plain entry and its classes module, no HTTP file', async () => {
    const host = await componentTemplateFiles('worker', { role: 'durable-object', i18n: false });
    const http = await componentTemplateFiles('worker', { role: 'http', i18n: false });
    expect(host.get('src/index.ts')).toMatch(/components\/worker\/durable-object\/src\/index\.ts$/);
    expect(host.get('src/classes.generated.ts.eta')).toMatch(/components\/worker\/durable-object\/src\/classes\.generated\.ts\.eta$/);
    expect([...host.values()].filter((source) => source.includes('/components/worker/http/'))).toEqual([]);
    expect(http.has('src/classes.generated.ts.eta')).toBe(false);
  });

  it('chain a layer with the role-free layers and those of its own role only', () => {
    const layers = COMPONENT_LAYERS.worker!;
    const dirs = (index: number) => layerChain(layers, index).map((layer) => layer.dir);
    expect(dirs(0)).toEqual(['base']);
    expect(dirs(1)).toEqual(['base', 'http']);
    expect(dirs(2)).toEqual(['base', 'durable-object']);
    expect(dirs(3)).toEqual(['base', 'http', 'i18n/http']);
    expect(dirs(4)).toEqual(['base', 'durable-object', 'i18n/durable-object']);
  });

  it('compose without an undeclared overlap and keep .prettierignore in base', async () => {
    const files = await componentTemplateFiles('worker');
    expect(files.size).toBe(66);
    expect(files.get('src/worker.generated.ts.eta')).toMatch(/components\/worker\/base\/src\/worker\.generated\.ts\.eta$/);
    expect(files.get('.prettierignore')).toMatch(/components\/worker\/base\/\.prettierignore$/);
    expect(files.get('src/index.ts.eta')).toMatch(/components\/worker\/http\/src\/index\.ts\.eta$/);
    expect(files.get('src/i18n/negotiate.ts')).toMatch(/components\/worker\/i18n\/http\/src\/i18n\/negotiate\.ts$/);
  });

  it('take the i18n part only with it: the http overlay ships the no-op localized-message hook the part replaces', async () => {
    const plain = await componentTemplateFiles('worker', { role: 'http', i18n: false });
    const localized = await componentTemplateFiles('worker', { role: 'http', i18n: true });
    expect([...plain.keys()].filter((rel) => rel.startsWith('src/i18n/') || rel.startsWith('tests/i18n/'))).toEqual([]);
    expect(plain.get('src/i18n-message.ts')).toMatch(/components\/worker\/http\/src\/i18n-message\.ts$/);
    expect(localized.get('src/i18n-message.ts')).toMatch(/components\/worker\/i18n\/http\/src\/i18n-message\.ts$/);
    expect(localized.get('src/i18n/negotiate.ts')).toMatch(/components\/worker\/i18n\/http\/src\/i18n\/negotiate\.ts$/);
    expect(await componentTemplateFiles('worker')).toEqual(localized);
  });

  it('give the i18n part to a worker that records "i18n": true, and no other component', () => {
    expect(takesI18n({ type: 'worker', i18n: true })).toBe(true);
    expect(componentParts({ type: 'worker', i18n: true })).toEqual({ role: 'http', i18n: true });
    expect(takesI18n({ type: 'worker' })).toBe(false);
    expect(componentParts({ type: 'worker' })).toEqual({ role: 'http', i18n: false });
    expect(componentParts({ type: 'worker', role: 'durable-object' })).toEqual({ role: 'durable-object', i18n: false });
    expect(takesI18n({ type: 'website', i18n: true })).toBe(false);
  });

  it('leave an unlayered component type to its own directory', async () => {
    expect(COMPONENT_LAYERS.go).toBeUndefined();
    const files = await componentTemplateFiles('go');
    expect(files.get('Makefile.eta')).toMatch(/components\/go\/Makefile\.eta$/);
  });
});
