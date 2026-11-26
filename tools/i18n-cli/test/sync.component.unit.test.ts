/**
 * `gco-i18n sync --component <name>`: what an image runs on a build context that holds its own component alone
 * (decisions.md PD-114). The Versions row checks the named components, sync writes and prunes theirs and the
 * product-level files, and the lock keeps every other component's recorded hashes.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { readLock } from '../src/lock/format.js';
import { textHash } from '../src/lock/hash.js';
import { DATA_PACKAGES } from '../src/preflight/versions.js';
import { LOCK_FILE, SETS_FILE } from '../src/product.js';
import { FROM_TOOL, copyFixture, omitAllBut, read, readJson, runSync, write, writeJson } from './helpers.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const run = (...args: string[]): { status: number | null; stdout: string; stderr: string } => {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

const contexts: string[] = [];
afterEach(() => {
  for (const dir of contexts.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The siblings of `web` (path `website`) in the web-mobile-worker fixture. */
const SIBLINGS = ['workers/api', 'mobile/app'];
const isSibling = (file: string): boolean => SIBLINGS.some((dir) => file.startsWith(`${dir}/`));

/** The website's package.json as the template writes it: the FormatJS packages declared, none installed (PD-110). */
function declareFormatJs(root: string): void {
  writeJson(root, 'website/package.json', {
    name: '@website/web',
    devDependencies: Object.fromEntries(DATA_PACKAGES.map(({ pkg, version }) => [pkg, `^${version}`])),
  });
}

/** A key added since the last full sync, so the scoped run changes the website's types and their recorded hash. */
function addKey(root: string): void {
  const en = readJson(root, 'i18n/en.json');
  writeJson(root, 'i18n/en.json', { ...en, 'home.added': { message: 'Added', context: 'A key added after the last sync.' } });
}

/**
 * The fixture at tier 1, as the Phase 11 product was: the Worker then ships languages workerd has no data for (az, hy
 * and more), so it needs FormatJS packages. az and hy are the tier-1 languages it keeps, so sync stays fast. The mobile
 * app stays at tier 0, as in the narrowed-mobile fixture.
 */
function tierOne(root: string): void {
  const spec = readJson<{ i18n: Record<string, unknown>; components: Record<string, unknown>[] }>(root, '.gco.spec.json');
  writeJson(root, '.gco.spec.json', {
    ...spec,
    i18n: { ...spec.i18n, maxTier: 1, omit: omitAllBut(1, 'az', 'hy') },
    components: spec.components.map((c) => (c['type'] === 'mobile' ? { ...c, i18n: { maxTier: 0 } } : c)),
  });
}

/** A fixture synced whole, as a checkout commits it, with nothing installed. */
function syncedCheckout(): string {
  const root = copyFixture('web-mobile-worker');
  tierOne(root);
  runSync(root);
  rmSync(path.join(root, 'node_modules'), { recursive: true });
  declareFormatJs(root);
  return root;
}

/** The api Worker's FormatJS refusals: its directory, and so its package.json, is absent. */
const apiRefusals = (stderr: string): string[] => stderr.split('\n').filter((line) => line.startsWith('  workers/api/package.json'));

describe('sync --component', () => {
  it('syncs one component when its siblings are absent; the lock keeps their hashes', () => {
    const root = syncedCheckout();
    const before = readLock(path.join(root, LOCK_FILE)).files;
    const kept = Object.keys(before).filter(isSibling);
    expect(kept.length).toBeGreaterThan(0);
    for (const dir of ['workers', 'mobile']) rmSync(path.join(root, dir), { recursive: true });
    rmSync(path.join(root, 'website/public/_i18n'), { recursive: true });
    addKey(root);

    const result = run('sync', '--component', 'web', '--root', root);
    expect(result).toMatchObject({ status: 0, stderr: '', stdout: expect.stringMatching(/^i18n sync: [1-9]\d* written, 0 removed\n/) as string });
    expect(result.stdout).toContain(FROM_TOOL('web'));
    for (const dir of ['workers', 'mobile']) expect(existsSync(path.join(root, dir)), dir).toBe(false);
    for (const tag of ['en', 'fr', 'az', 'en-XA', 'ar-XB']) {
      expect(existsSync(path.join(root, `website/public/_i18n/${tag}.json`)), tag).toBe(true);
    }
    expect(read(root, 'website/src/i18n/messages.d.ts')).toContain('home.added');

    const after = readLock(path.join(root, LOCK_FILE)).files;
    expect(Object.fromEntries(Object.entries(after).filter(([file]) => isSibling(file)))).toEqual(
      Object.fromEntries(kept.map((file) => [file, before[file]])),
    );
    const types = 'website/src/i18n/messages.d.ts';
    expect(after[types]).toBe(textHash(read(root, types)));
    expect(after[types]).not.toBe(before[types]);
    expect(after[SETS_FILE]).toBe(textHash(read(root, SETS_FILE)));
  });

  it('control: the same tree without the flag refuses the absent Worker and changes nothing', () => {
    const root = syncedCheckout();
    for (const dir of ['workers', 'mobile']) rmSync(path.join(root, dir), { recursive: true });
    addKey(root);
    const types = read(root, 'website/src/i18n/messages.d.ts');

    const result = run('sync', '--root', root);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^i18n: 4 problems, nothing was changed\n/);
    expect(apiRefusals(result.stderr)).toEqual(DATA_PACKAGES.map(({ pkg }) => `  workers/api/package.json  ${pkg}`));
    expect(read(root, 'website/src/i18n/messages.d.ts')).toBe(types);
    for (const dir of ['workers', 'mobile']) expect(existsSync(path.join(root, dir)), dir).toBe(false);
  });

  it("an image's COPY set: exit 0 with the flag, exit 1 without it", () => {
    const checkout = syncedCheckout();
    // The template website Dockerfile's COPY lines before `RUN pnpm i18n:sync`: the manifests, the spec, i18n/ and the
    // component's own directory (the fixture has no root manifests).
    const copySet = ['.gco.spec.json', 'i18n', 'website/package.json', 'website'];
    const image = (): string => {
      const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-image-'));
      contexts.push(dir);
      for (const entry of copySet) {
        mkdirSync(path.dirname(path.join(dir, entry)), { recursive: true });
        cpSync(path.join(checkout, entry), path.join(dir, entry), { recursive: true });
      }
      return dir;
    };

    const scopedImage = image();
    expect(run('sync', '--component', 'web', '--root', scopedImage)).toMatchObject({ status: 0, stderr: '' });
    for (const dir of ['workers', 'mobile']) expect(existsSync(path.join(scopedImage, dir)), dir).toBe(false);

    const wholeImage = image();
    const refused = run('sync', '--root', wholeImage);
    expect(refused.status).toBe(1);
    expect(apiRefusals(refused.stderr)).toHaveLength(DATA_PACKAGES.length);
  });

  it('prunes only the named components’ built directories', () => {
    const root = copyFixture('web-mobile-worker');
    runSync(root);
    for (const dir of ['website', 'workers/api']) write(root, `${dir}/public/_i18n/zz.json`, '{}');
    expect(run('sync', '--component', 'web', '--root', root)).toEqual({
      status: 0,
      stdout: `i18n sync: 0 written, 1 removed\n${FROM_TOOL('web')}`,
      stderr: '',
    });
    expect(existsSync(path.join(root, 'website/public/_i18n/zz.json'))).toBe(false);
    expect(existsSync(path.join(root, 'workers/api/public/_i18n/zz.json'))).toBe(true);
  });

  it('keeps a nested or prefix-sharing sibling’s hashes: a file belongs to the innermost component whose folder holds it', () => {
    const root = copyFixture('web-mobile-worker');
    const spec = readJson<{ components: unknown[] }>(root, '.gco.spec.json');
    const siblings = [
      { name: 'admin', type: 'worker', path: 'website/admin', i18n: true },
      // Its path starts with `website` but is not inside it.
      { name: 'web-admin', type: 'worker', path: 'website-admin', i18n: true },
    ];
    writeJson(root, '.gco.spec.json', { ...spec, components: [...spec.components, ...siblings] });
    runSync(root);
    const before = readLock(path.join(root, LOCK_FILE)).files;
    for (const { path: dir } of siblings) {
      const held = Object.keys(before).filter((file) => file.startsWith(`${dir}/`));
      expect(held.length, dir).toBeGreaterThan(0);
      rmSync(path.join(root, dir), { recursive: true });
    }
    addKey(root);
    expect(run('sync', '--component', 'web', '--root', root).status).toBe(0);
    const after = readLock(path.join(root, LOCK_FILE)).files;
    for (const { path: dir } of siblings) {
      for (const file of Object.keys(before).filter((f) => f.startsWith(`${dir}/`))) expect(after[file], file).toBe(before[file]);
      expect(existsSync(path.join(root, dir)), dir).toBe(false);
    }
    expect(after['website/src/i18n/messages.d.ts']).not.toBe(before['website/src/i18n/messages.d.ts']);
  });

  it("drops a named component's stale hash: a website turned Worker loses its Astro routing file's", () => {
    const root = copyFixture('web-mobile-worker');
    const spec = readJson<{ components: unknown[] }>(root, '.gco.spec.json');
    const admin = { name: 'admin', type: 'website', path: 'admin' };
    writeJson(root, '.gco.spec.json', { ...spec, components: [...spec.components, admin] });
    runSync(root);
    const astro = (dir: string): string => `${dir}/src/i18n/astro-i18n.ts`;
    const before = readLock(path.join(root, LOCK_FILE)).files;
    expect(before[astro('admin')]).toBeDefined();
    expect(before[astro('website')]).toBeDefined();
    writeJson(root, '.gco.spec.json', { ...spec, components: [...spec.components, { ...admin, type: 'worker', i18n: true }] });
    expect(run('sync', '--component', 'admin', '--root', root)).toMatchObject({ status: 0, stderr: '' });
    const after = readLock(path.join(root, LOCK_FILE)).files;
    expect(after[astro('admin')]).toBeUndefined();
    expect(after[astro('website')]).toBe(before[astro('website')]);
  });

  it("accepts a sibling's merged sync output and leaves its recorded hash to a whole sync (#700)", () => {
    // A branch ran a whole sync after adding a key and merged: every component's types carry it, while the lock kept
    // the other side's hashes. The Owned row accepts a file equal to what sync writes now, scoped or not, since it
    // judges the whole product; the scoped run leaves the sibling's hash as recorded, and a whole sync records it.
    const root = copyFixture('web-mobile-worker');
    runSync(root);
    const stale = read(root, LOCK_FILE);
    const before = readLock(path.join(root, LOCK_FILE)).files;
    addKey(root);
    runSync(root);
    write(root, LOCK_FILE, stale);
    const sibling = 'workers/api/src/i18n/messages.d.ts';
    const merged = read(root, sibling);
    expect(textHash(merged)).not.toBe(before[sibling]);

    expect(run('sync', '--component', 'web', '--root', root)).toMatchObject({ status: 0, stderr: '' });
    expect(read(root, sibling)).toBe(merged);
    expect(readLock(path.join(root, LOCK_FILE)).files[sibling]).toBe(before[sibling]);
    expect(run('sync', '--root', root)).toMatchObject({ status: 0, stderr: '' });
    expect(readLock(path.join(root, LOCK_FILE)).files[sibling]).toBe(textHash(merged));
  });

  it('lets the Spec row report an unreadable spec rather than call every name unknown', () => {
    const root = copyFixture('web-mobile-worker');
    write(root, '.gco.spec.json', '{ "name": ');
    const result = run('sync', '--component', 'web', '--root', root);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^i18n: 1 problem, nothing was changed\n\n {2}\.gco\.spec\.json\n {4}not valid JSON: /);
    expect(result.stderr).not.toContain('has no component');
  });

  it('exits 2 on an unknown component, and on --component outside sync', () => {
    const root = copyFixture('web-mobile-worker');
    expect(run('sync', '--component', 'web', '--component', 'nope', '--root', root)).toEqual({
      status: 2,
      stdout: '',
      stderr: 'gco-i18n sync: .gco.spec.json has no component "nope"; its components are web, app, api.\n',
    });
    expect(existsSync(path.join(root, SETS_FILE))).toBe(false);
    for (const command of ['check', 'preflight']) {
      const result = run(command, '--component', 'web', '--root', root);
      expect(result.status, command).toBe(2);
      expect(result.stderr, command).toMatch(/^usage: gco-i18n sync \[--component <name>\]… \| check/);
    }
  });
});
