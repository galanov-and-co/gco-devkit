/**
 * Unit coverage for the vrt-runner's devkit mounts: a `link:` whose text climbs
 * only to an ancestor the scaffold and the devkit share lands, in the container,
 * on the devkit path less that ancestor, and that is where the devkit is mounted.
 */

import { mkdir, mkdtemp, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { cleanupDir } from './workspace.js';
import { devkitMountPoint, vrtDockerExtraArgs } from './vrt-mount.js';

const LINK_PARENT = 'frontend/main/node_modules/@galanov-and-co';

describe('devkitMountPoint', () => {
  it('cuts the ancestor the link never climbed above: /private/tmp devkit, /private/var scaffold', () => {
    // The link pnpm writes when both live under /private: eight levels up to /private, then down.
    const text = '../../../../../../../../tmp/afl/wt/configs/playwright';
    expect(devkitMountPoint(LINK_PARENT, text, 'configs/playwright')).toBe('/tmp/afl/wt');
  });

  it('is the devkit path itself when the shared ancestor is /', () => {
    const text = '../../../../../../../../../../Users/dev/gco-devkit/configs/playwright';
    expect(devkitMountPoint(LINK_PARENT, text, 'configs/playwright')).toBe('/Users/dev/gco-devkit');
  });

  it('refuses a link whose container target is not the package', () => {
    expect(() => devkitMountPoint(LINK_PARENT, '../../../../../other/pkg', 'configs/playwright')).toThrow(
      /does not end in the package's devkit path configs\/playwright/,
    );
  });

  it('refuses an absolute link', () => {
    expect(() => devkitMountPoint(LINK_PARENT, '/abs/configs/playwright', 'configs/playwright')).toThrow(
      /absolute path/,
    );
  });
});

describe('vrtDockerExtraArgs', () => {
  const roots: string[] = [];
  afterAll(async () => {
    for (const root of roots) await cleanupDir(root);
  });

  /** A devkit and a project below one temp root, the frontend's package linked relatively. */
  async function layout(linked: boolean): Promise<{ devkit: string; project: string }> {
    const root = await mkdtemp(path.join(os.tmpdir(), 'vrt-mount-'));
    roots.push(root);
    const devkit = path.join(root, 'tmp', 'acc', 'wt');
    const pkg = path.join(devkit, 'configs', 'playwright');
    const project = path.join(root, 'var', 'folders', 'x', 'scenario', 'acceptance-app');
    const linkDir = path.join(project, ...LINK_PARENT.split('/'));
    await mkdir(pkg, { recursive: true });
    await mkdir(linkDir, { recursive: true });
    if (linked) await symlink(path.relative(linkDir, pkg), path.join(linkDir, 'config-playwright'));
    else await mkdir(path.join(linkDir, 'config-playwright'));
    return { devkit, project };
  }

  it('adds a mount where the link lands in the container, beside the one at the devkit path', async () => {
    const { devkit, project } = await layout(true);
    const args = await vrtDockerExtraArgs(project, 'frontend/main', devkit);
    const mounts = args.split(' -v ').map((m) => m.replace(/^-v /, ''));
    expect(mounts[0]).toBe(`${devkit}:${devkit}:ro`);
    expect(mounts).toHaveLength(2);
    const [source, point] = mounts[1]!.split(':');
    expect(source).toBe(devkit);
    // The link climbs to the temp root only, so the container sees the devkit without that prefix.
    expect(point).not.toBe(devkit);
    expect(devkit.endsWith(point!)).toBe(true);
  });

  it('mounts the devkit path alone when the package is not a link', async () => {
    const { devkit, project } = await layout(false);
    expect(await vrtDockerExtraArgs(project, 'frontend/main', devkit)).toBe(`-v ${devkit}:${devkit}:ro`);
  });
});
