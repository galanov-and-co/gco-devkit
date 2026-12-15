/**
 * `prepareLiveStack` re-locks a workspace whose component lacks a peer the root depends on, under the scaffold's own
 * pnpm. That pnpm gives the component the missing peer through the root's override, whose vendored path is relative:
 * it has to resolve from the workspace root, not from the component. A release PR that bumps `@galanov-and-co/agent`
 * to an unpublished version takes this path, since `agent-claude` peers on it and the Worker gets `agent-claude`
 * through `i18n-cli`'s optional peers. All packages are local; nothing is fetched but the pnpm every scaffold pins.
 */

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { prepareLiveStack } from './live-stack.js';
import { runCommand } from './exec.js';
import { parseProjectLockfile } from './pnpm-lockfile-document.js';
import { getDependencySources } from '../../src/dependencies/sources.js';

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');
}

let base: string | undefined;

afterEach(async () => {
  if (base) await rm(base, { recursive: true, force: true });
  base = undefined;
});

describe('prepareLiveStack re-locks a component that lacks a peer the root depends on', () => {
  it('resolves the peer from the vendored copy, and the lockfile installs frozen from another directory', async () => {
    const { packageManager } = await getDependencySources();
    base = await mkdtemp(path.join(tmpdir(), 'live-stack-vendor-'));
    const project = path.join(base, 'project');
    await writeJson(path.join(base, 'devkit', 'peer', 'package.json'), { name: 'peer', version: '1.0.0' });
    await writeJson(path.join(base, 'devkit', 'needs-peer', 'package.json'), {
      name: 'needs-peer',
      version: '1.0.0',
      peerDependencies: { peer: '^1.0.0' },
    });
    await writeJson(path.join(project, 'package.json'), {
      name: 'root',
      private: true,
      packageManager,
      dependencies: { peer: '1.0.0', 'needs-peer': '1.0.0' },
    });
    await writeJson(path.join(project, 'component', 'package.json'), {
      name: 'component',
      private: true,
      dependencies: { 'needs-peer': '1.0.0' },
    });
    await writeFile(
      path.join(project, 'pnpm-workspace.yaml'),
      'packages:\n  - component\noverrides:\n  peer: link:../devkit/peer\n  needs-peer: link:../devkit/needs-peer\n',
      'utf-8',
    );
    await writeFile(path.join(project, 'compose.yaml'), 'services: {}\n', 'utf-8');

    await expect(prepareLiveStack(project)).resolves.toEqual({ vendored: ['peer', 'needs-peer'], services: [] });

    const lock = parseProjectLockfile<{
      packages: Record<string, unknown>;
    }>(await readFile(path.join(project, 'pnpm-lock.yaml'), 'utf-8'));
    expect(Object.keys(lock.packages).sort()).toEqual([
      'needs-peer@file:.devkit-vendored/needs-peer',
      'peer@file:.devkit-vendored/peer',
    ]);

    // The image builds from a copy at another path, where a lockfile locked under an absolute override is refused.
    const image = path.join(base, 'image');
    await cp(project, image, { recursive: true });
    const install = await runCommand('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--filter', './component...'], {
      cwd: image,
      timeout: 120_000,
    });
    expect(install.exitCode, install.output).toBe(0);
  }, 180_000);
});

describe('prepareLiveStack vendors a package that a scoped override also targets', () => {
  it('gives the parent the vendored copy, and keeps a scoped override of any other package', async () => {
    const { packageManager } = await getDependencySources();
    base = await mkdtemp(path.join(tmpdir(), 'live-stack-scoped-'));
    const project = path.join(base, 'project');
    await writeJson(path.join(base, 'devkit', 'lib', 'package.json'), { name: '@devkit-fixture/lib', version: '1.0.0' });
    await writeJson(path.join(base, 'devkit', 'cli', 'package.json'), {
      name: '@devkit-fixture/cli',
      version: '1.0.0',
      dependencies: { '@devkit-fixture/lib': '^1.0.0' },
    });
    // What the scoped override picks while it wins: a copy that is not the checkout's, as the registry's would be.
    await writeJson(path.join(project, 'published', 'package.json'), { name: '@devkit-fixture/lib', version: '1.0.0' });
    await writeJson(path.join(project, 'package.json'), {
      name: 'root',
      private: true,
      packageManager,
      dependencies: { '@devkit-fixture/cli': '1.0.0', '@devkit-fixture/lib': '1.0.0' },
    });
    await writeFile(
      path.join(project, 'pnpm-workspace.yaml'),
      [
        'overrides:',
        "  '@devkit-fixture/cli>@devkit-fixture/lib': 'file:./published'",
        "  '@devkit-fixture/cli@1>@devkit-fixture/lib@^1.0.0': 'file:./published'",
        "  '@devkit-fixture/cli>other': '1.0.0'",
        "  '@devkit-fixture/lib': 'link:../devkit/lib'",
        "  '@devkit-fixture/cli': 'link:../devkit/cli'",
        '',
      ].join('\n'),
      'utf-8',
    );
    await writeFile(path.join(project, 'compose.yaml'), 'services: {}\n', 'utf-8');

    await prepareLiveStack(project);

    const lock = parseProjectLockfile<{
      overrides: Record<string, string>;
      packages: Record<string, unknown>;
    }>(await readFile(path.join(project, 'pnpm-lock.yaml'), 'utf-8'));
    expect(Object.keys(lock.packages).sort()).toEqual([
      '@devkit-fixture/cli@file:.devkit-vendored/devkit-fixture__cli',
      '@devkit-fixture/lib@file:.devkit-vendored/devkit-fixture__lib',
    ]);
    expect(Object.keys(lock.overrides).sort()).toEqual([
      '@devkit-fixture/cli',
      '@devkit-fixture/cli>other',
      '@devkit-fixture/lib',
    ]);
  }, 180_000);
});
