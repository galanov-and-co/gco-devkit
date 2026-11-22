/**
 * `prepareLiveStack` re-locks a workspace whose component lacks a peer the root depends on, under the scaffold's own
 * pnpm. That pnpm installs the missing peer in the component under the root's specifier verbatim, so a relative
 * vendored override resolved from the component and the re-lock failed (`ERR_PNPM_LINKED_PKG_DIR_NOT_FOUND`): the
 * release PR that bumped `@galanov-and-co/agent` to an unpublished version hit it, since `agent-claude` peers on it
 * and the Worker gets `agent-claude` through `i18n-cli`'s optional peers. All packages are local; nothing is fetched
 * but the pnpm the template pins.
 */

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { prepareLiveStack } from './live-stack.js';
import { runCommand } from './exec.js';

const ROOT_TEMPLATE = fileURLToPath(new URL('../../templates/root/package.json.eta', import.meta.url));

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
    const packageManager = /"packageManager": "([^"]+)"/.exec(await readFile(ROOT_TEMPLATE, 'utf-8'))?.[1];
    expect(packageManager).toBeDefined();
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

    const lock = parseYaml(await readFile(path.join(project, 'pnpm-lock.yaml'), 'utf-8')) as {
      packages: Record<string, unknown>;
    };
    expect(Object.keys(lock.packages).sort()).toEqual([
      'needs-peer@file:.devkit-vendored/needs-peer',
      'peer@file:.devkit-vendored/peer',
    ]);

    // The image builds from a copy at another path, where the override's absolute path does not exist.
    const image = path.join(base, 'image');
    await cp(project, image, { recursive: true });
    const install = await runCommand('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--filter', './component...'], {
      cwd: image,
      timeout: 120_000,
    });
    expect(install.exitCode, install.output).toBe(0);
  }, 180_000);
});
