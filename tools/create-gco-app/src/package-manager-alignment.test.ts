/**
 * pnpm pin alignment guard.
 *
 * A scaffold's root `package.json` names its pnpm in `packageManager`, and its
 * CI (`setup-node-pnpm`) and images (corepack) install exactly that version.
 * The template once carried the pin as a literal in an `.eta` file, which no
 * Renovate manager parses, so it sat on one pnpm while this repository moved
 * on to another.
 *
 * The pin now lives in `dependencies/package-manager/package.json`, a real
 * `package.json` that Renovate's npm manager reads and moves, sha512 included,
 * in the same pull request as this repository's root pin; the scaffolder reads
 * it at scaffold time. These tests hold both ends together: the source
 * equals the root pin, and the template renders the source and carries no pin of
 * its own.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getDependencySources, parsePackageManager } from './dependencies/sources.js';
import { renderTemplate } from './engine/template.js';
import { fixtureContext } from './engine/template-fixture.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CREATE_GCO_APP_ROOT = path.resolve(__dirname, '..');
const DEVKIT_ROOT = path.resolve(CREATE_GCO_APP_ROOT, '../..');
const SOURCE_PATH = path.join(CREATE_GCO_APP_ROOT, 'dependencies/package-manager/package.json');
const ROOT_TEMPLATE = path.join(CREATE_GCO_APP_ROOT, 'templates/root/package.json.eta');

async function readPackageManager(file: string): Promise<unknown> {
  return (JSON.parse(await readFile(file, 'utf-8')) as { packageManager?: unknown }).packageManager;
}

describe('the scaffold pnpm pin', () => {
  it('is the pin this repository runs, hash included', async () => {
    const source = await readPackageManager(SOURCE_PATH);
    const root = await readPackageManager(path.join(DEVKIT_ROOT, 'package.json'));
    expect(source).toBe(root);
  });

  it('is what the root template renders, and the template holds no pin of its own', async () => {
    const template = await readFile(ROOT_TEMPLATE, 'utf-8');
    expect(template).not.toMatch(/pnpm@\d/);

    const rendered = JSON.parse(await renderTemplate(ROOT_TEMPLATE, fixtureContext)) as {
      packageManager?: unknown;
    };
    expect(rendered.packageManager).toBe(await readPackageManager(SOURCE_PATH));
    expect(rendered.packageManager).toBe((await getDependencySources()).packageManager);
  });
});

describe('parsePackageManager', () => {
  const HASH = 'a'.repeat(128);
  const read = (packageManager: unknown) =>
    parsePackageManager(JSON.stringify({ packageManager }), 'fixture/package.json');

  it('returns an exact pnpm pin with its sha512', () => {
    expect(read(`pnpm@12.27.0+sha512.${HASH}`)).toBe(`pnpm@12.27.0+sha512.${HASH}`);
  });

  it.each([
    ['no hash', 'pnpm@12.27.0'],
    ['a range', `pnpm@^12.27.0+sha512.${HASH}`],
    ['another package manager', `npm@11.6.0+sha512.${HASH}`],
    ['a leading zero', `pnpm@012.27.0+sha512.${HASH}`],
    ['a short hash', `pnpm@12.27.0+sha512.${'a'.repeat(127)}`],
    ['a sha256 hash', `pnpm@12.27.0+sha256.${'a'.repeat(64)}`],
    ['no field', undefined],
  ])('refuses %s, naming the file', (_label, packageManager) => {
    expect(() => read(packageManager)).toThrow(/fixture\/package\.json/);
  });
});
