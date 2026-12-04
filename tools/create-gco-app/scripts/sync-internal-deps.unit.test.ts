import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyUpdates, npmViewFinds, syncInternalDeps } from './sync-internal-deps.js';

const CATALOG = [
  'catalog:',
  "  '@galanov-and-co/eslint-rules': ^3.0.0",
  "  '@galanov-and-co/issues': ^3.2.1",
  "  '@galanov-and-co/start-stack': 2.1.2",
  "  '@galanov-and-co/retired': ^1.0.0",
  '  zod: ^4.1.0',
  '',
].join('\n');

const VERSIONS = new Map([
  ['@galanov-and-co/eslint-rules', '3.1.0'],
  ['@galanov-and-co/issues', '3.2.1'],
  ['@galanov-and-co/start-stack', '2.1.2'],
  ['@galanov-and-co/unlisted', '1.0.0'],
]);

describe('applyUpdates', () => {
  it('writes the exact workspace version for every first-party entry, eslint-rules included', () => {
    const { result, changes } = applyUpdates(CATALOG, VERSIONS);

    expect(result).toBe(
      [
        'catalog:',
        "  '@galanov-and-co/eslint-rules': 3.1.0",
        "  '@galanov-and-co/issues': 3.2.1",
        "  '@galanov-and-co/start-stack': 2.1.2",
        "  '@galanov-and-co/retired': ^1.0.0",
        '  zod: ^4.1.0',
        '',
      ].join('\n'),
    );
    expect(changes).toEqual([
      { name: '@galanov-and-co/eslint-rules', from: '^3.0.0', to: '3.1.0' },
      { name: '@galanov-and-co/issues', from: '^3.2.1', to: '3.2.1' },
    ]);
  });
});

describe('sync:internal-deps', () => {
  let dir = '';
  let file = '';
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'cga-sync-internal-'));
    file = path.join(dir, 'pnpm-workspace.yaml');
    await writeFile(file, CATALOG, 'utf-8');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it('--check reports a caret first-party entry as drift, even one on the workspace version, and writes nothing', async () => {
    const lookup = vi.fn(() => Promise.resolve(true));

    const code = await syncInternalDeps({ checkOnly: true, lookup, workspaceFile: file, versions: VERSIONS });

    expect(code).toBe(1);
    const reported = vi.mocked(console.error).mock.calls.flat().join('\n');
    expect(reported).toContain('@galanov-and-co/issues: ^3.2.1 → 3.2.1');
    expect(reported).toContain('@galanov-and-co/eslint-rules: ^3.0.0 → 3.1.0');
    expect(lookup).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf-8')).toBe(CATALOG);
  });

  it('--check passes a catalog of exact workspace versions', async () => {
    const exact = applyUpdates(CATALOG, VERSIONS).result;
    await writeFile(file, exact, 'utf-8');

    expect(await syncInternalDeps({ checkOnly: true, workspaceFile: file, versions: VERSIONS })).toBe(0);
  });

  it('writes the exact versions once the registry holds each', async () => {
    const lookup = vi.fn(() => Promise.resolve(true));

    const code = await syncInternalDeps({ checkOnly: false, lookup, workspaceFile: file, versions: VERSIONS });

    expect(code).toBe(0);
    expect(lookup.mock.calls).toEqual([
      ['@galanov-and-co/eslint-rules', '3.1.0'],
      ['@galanov-and-co/issues', '3.2.1'],
    ]);
    expect(await readFile(file, 'utf-8')).toBe(applyUpdates(CATALOG, VERSIONS).result);
  });

  it('refuses to write a version the registry does not hold, naming the package, and writes nothing', async () => {
    const lookup = vi.fn((name: string) => Promise.resolve(name !== '@galanov-and-co/eslint-rules'));

    const code = await syncInternalDeps({ checkOnly: false, lookup, workspaceFile: file, versions: VERSIONS });

    expect(code).toBe(1);
    const reported = vi.mocked(console.error).mock.calls.flat().join('\n');
    expect(reported).toContain('the registry does not hold @galanov-and-co/eslint-rules@3.1.0');
    expect(reported).not.toContain('@galanov-and-co/issues@');
    expect(await readFile(file, 'utf-8')).toBe(CATALOG);
  });
});

describe('npmViewFinds', () => {
  it('asks npm view for the exact version and holds it found only when npm prints that version', async () => {
    const run = vi.fn(() => Promise.resolve({ stdout: '3.1.0\n' }));

    expect(await npmViewFinds('@galanov-and-co/eslint-rules', '3.1.0', run)).toBe(true);
    expect(run).toHaveBeenCalledWith('npm', ['view', '@galanov-and-co/eslint-rules@3.1.0', 'version'], {
      cwd: expect.any(String) as string,
    });
  });

  it('holds a version not found when npm prints nothing or fails with E404', async () => {
    expect(await npmViewFinds('@galanov-and-co/eslint-rules', '3.1.0', () => Promise.resolve({ stdout: '' }))).toBe(false);
    expect(
      await npmViewFinds('@galanov-and-co/eslint-rules', '3.1.0', () =>
        Promise.reject(new Error('npm error code E404')),
      ),
    ).toBe(false);
  });

  it('throws any other npm failure instead of calling the release unpublished', async () => {
    const outage = Object.assign(new Error('Command failed: npm view'), {
      stderr: 'npm error code ECONNREFUSED\nnpm error errno ECONNREFUSED',
    });
    await expect(npmViewFinds('@galanov-and-co/eslint-rules', '3.1.0', () => Promise.reject(outage))).rejects.toBe(
      outage,
    );
  });
});
