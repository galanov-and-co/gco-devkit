/**
 * Unit coverage for `harness/vrt-image.ts`: the image reference is read off the
 * script the scaffold runs, the build leaves the developer's local tag as it found
 * it (both paths, against a fake image store), and the ownership walk reports
 * every entry another uid owns while skipping the host install.
 */

import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { cleanupDir } from './workspace.js';
import {
  ACCEPTANCE_BUILD_LABEL,
  createVrtImageBuilder,
  type Docker,
  filesNotOwnedBy,
  frontendVrtImageRef,
  vrtRunnerImageRef,
} from './vrt-image.js';

const SCRIPT =
  'docker run --rm --platform=linux/amd64 --ipc=host --user "$(id -u):$(id -g)" -e CI ' +
  '-v "$(cd ../.. && pwd)":/work -w "/work/frontend/main" ghcr.io/galanov-and-co/vrt-runner:v2 ' +
  'pnpm exec playwright test --config=playwright.vrt.config.ts';

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await cleanupDir(root);
});

async function tree(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vrt-image-unit-'));
  roots.push(root);
  await mkdir(path.join(root, '.vrt', 'html-report'), { recursive: true });
  await writeFile(path.join(root, '.vrt', 'html-report', 'index.html'), '');
  await mkdir(path.join(root, 'tests', 'a.vrt.test.ts-snapshots'), { recursive: true });
  await writeFile(path.join(root, 'tests', 'a.vrt.test.ts-snapshots', 'home-linux.png'), '');
  // A PNG outside a snapshots directory (a site asset) is not a baseline.
  await writeFile(path.join(root, 'logo.png'), '');
  await mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'x', 'index.js'), '');
  await symlink('/nonexistent-target', path.join(root, 'dangling'));
  return root;
}

describe('vrtRunnerImageRef', () => {
  it('reads the floating major tag the script runs', () => {
    expect(vrtRunnerImageRef(SCRIPT)).toBe('ghcr.io/galanov-and-co/vrt-runner:v2');
  });

  it('reads an exact version tag whole', () => {
    expect(vrtRunnerImageRef(SCRIPT.replace(':v2', ':v2.1.1'))).toBe(
      'ghcr.io/galanov-and-co/vrt-runner:v2.1.1',
    );
  });

  it('refuses a script that names no vrt-runner image', () => {
    expect(() => vrtRunnerImageRef(SCRIPT.replace('vrt-runner:v2', 'other:v2'))).toThrow(
      /no ghcr.io/,
    );
  });

  it('reads the image off a frontend package.json script', async () => {
    const root = await tree();
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ scripts: { 'vrt:check': SCRIPT } }),
    );
    await expect(frontendVrtImageRef(root)).resolves.toBe('ghcr.io/galanov-and-co/vrt-runner:v2');
    await expect(frontendVrtImageRef(root, 'vrt:update')).rejects.toThrow(
      /has no vrt:update script/,
    );
  });
});

describe('filesNotOwnedBy', () => {
  it('finds nothing foreign in a tree this process wrote, and counts the baselines it walked', async () => {
    const root = await tree();
    const result = await filesNotOwnedBy(root, process.getuid!());
    expect(result.foreign).toEqual([]);
    expect(result.baselines).toBe(1);
    // .vrt, html-report, index.html, tests, snapshots dir, baseline, logo.png, dangling symlink — node_modules skipped.
    expect(result.checked).toBe(8);
  });

  it('reports every walked entry, without following symlinks, when another uid is expected', async () => {
    const root = await tree();
    const other = process.getuid!() + 1;
    const result = await filesNotOwnedBy(root, other);
    expect(result.foreign).toHaveLength(8);
    expect(result.foreign).toContain(`.vrt/html-report/index.html uid=${process.getuid!()}`);
    expect(result.foreign.some((entry) => entry.startsWith('node_modules'))).toBe(false);
  });
});

const REF = 'ghcr.io/galanov-and-co/vrt-runner:v2';
const RELEASE = 'sha256:release';

/**
 * A docker daemon's image store, enough for the commands the builder runs:
 * `image inspect --format`, `build --label -t`, `tag`, `image rm <ref|id>`.
 */
function fakeDocker(initial: Record<string, string> = {}, labelled: string[] = []) {
  const tags = new Map(Object.entries(initial));
  const images = new Set([...tags.values(), ...labelled]);
  const label = new Set(labelled);
  const calls: string[] = [];
  const failOn: { prefix?: string } = {};
  let next = 0;
  const ok = (stdout = '') => ({ exitCode: 0, stdout, output: stdout });
  const fail = (output: string) => ({ exitCode: 1, stdout: '', output });
  const respond = (args: string[]) => {
    const line = args.join(' ');
    calls.push(line);
    if (failOn.prefix && line.startsWith(failOn.prefix))
      return fail(`Error response from daemon: injected ${line}`);
    const [verb, sub] = args;
    if (verb === 'image' && sub === 'inspect' && args.includes('{{len .RepoTags}}')) {
      const target = args.at(-1)!;
      if (!images.has(target)) return fail(`Error response from daemon: No such image: ${target}`);
      return ok(`${[...tags.values()].filter((id) => id === target).length}\n`);
    }
    if (verb === 'image' && sub === 'inspect') {
      const id = tags.get(args.at(-1)!);
      if (!id) return fail(`Error response from daemon: No such image: ${args.at(-1)}`);
      return ok(`${id}|${label.has(id) ? 'true' : '<no value>'}\n`);
    }
    if (verb === 'build') {
      expect(args).toContain(`${ACCEPTANCE_BUILD_LABEL}=true`);
      const id = `sha256:build${(next += 1)}`;
      images.add(id);
      label.add(id);
      tags.set(args[args.indexOf('-t') + 1]!, id);
      return ok();
    }
    if (verb === 'tag') {
      if (!images.has(args[1]!))
        return fail(`Error response from daemon: No such image: ${args[1]}`);
      tags.set(args[2]!, args[1]!);
      return ok();
    }
    if (verb === 'image' && sub === 'rm') {
      const target = args[2]!;
      if (tags.has(target)) {
        const id = tags.get(target)!;
        tags.delete(target);
        if (![...tags.values()].includes(id)) images.delete(id);
        return ok();
      }
      if (!images.has(target)) return fail(`Error: No such image: ${target}`);
      if ([...tags.values()].includes(target)) return fail(`conflict: image ${target} is tagged`);
      images.delete(target);
      return ok();
    }
    return fail(`unexpected docker ${line}`);
  };
  const docker: Docker = (args) => Promise.resolve(respond(args));
  return { docker, tags, images, calls, failOn };
}

describe('createVrtImageBuilder — the local tag is left as it was found', () => {
  it('retags the recorded ID and deletes the build when the tag existed', async () => {
    const fake = fakeDocker({ [REF]: RELEASE });
    const builder = createVrtImageBuilder(fake.docker, '/devkit');
    await builder.build(REF);
    await builder.build(REF); // memoized: one record, one build
    expect(fake.tags.get(REF)).toBe('sha256:build1');
    expect(fake.calls.filter((c) => c.startsWith('build'))).toHaveLength(1);

    await builder.restore();
    expect(fake.tags.get(REF)).toBe(RELEASE);
    expect([...fake.images]).toEqual([RELEASE]);
  });

  it('removes the tag when there was none', async () => {
    const fake = fakeDocker();
    const builder = createVrtImageBuilder(fake.docker, '/devkit');
    await builder.build(REF);
    expect(fake.tags.has(REF)).toBe(true);

    await builder.restore();
    expect(fake.tags.has(REF)).toBe(false);
    expect(fake.images.size).toBe(0);
  });

  it('is idempotent: a second restore changes nothing', async () => {
    const fake = fakeDocker({ [REF]: RELEASE });
    const builder = createVrtImageBuilder(fake.docker, '/devkit');
    await builder.build(REF);
    await builder.restore();
    const calls = fake.calls.length;
    await builder.restore();
    expect(fake.calls.length).toBe(calls);
  });

  it('touches nothing when the build failed before tagging', async () => {
    const fake = fakeDocker({ [REF]: RELEASE });
    fake.failOn.prefix = 'build';
    const builder = createVrtImageBuilder(fake.docker, '/devkit');
    await expect(builder.build(REF)).rejects.toThrow(/docker build .* failed/);
    fake.failOn.prefix = undefined;
    await builder.restore();
    expect(fake.tags.get(REF)).toBe(RELEASE);
    expect(fake.calls.some((c) => c.startsWith('tag') || c.startsWith('image rm'))).toBe(false);
  });

  it('records a labelled tag left by a killed run as none, so restore removes it', async () => {
    const fake = fakeDocker({ [REF]: 'sha256:killed' }, ['sha256:killed']);
    const builder = createVrtImageBuilder(fake.docker, '/devkit');
    await builder.build(REF);
    await builder.restore();
    expect(fake.tags.has(REF)).toBe(false);
  });

  it('leaves a tag the developer moved mid-run (docker pull) alone, and deletes the build it untagged', async () => {
    const fake = fakeDocker({ [REF]: RELEASE });
    const builder = createVrtImageBuilder(fake.docker, '/devkit');
    await builder.build(REF);
    fake.images.add('sha256:newer');
    fake.tags.set(REF, 'sha256:newer');
    await builder.restore();
    expect(fake.tags.get(REF)).toBe('sha256:newer');
    expect(fake.images.has('sha256:build1')).toBe(false);
  });

  it('restores two references to one build, deleting the build once', async () => {
    const OTHER = 'ghcr.io/galanov-and-co/vrt-runner:v2.1.1';
    const fake = fakeDocker({ [REF]: RELEASE });
    const builder = createVrtImageBuilder(fake.docker, '/devkit');
    await builder.build(REF);
    // The second build gets its own ID in the fake; point both tags at one build, as a cached rebuild would.
    await builder.build(OTHER);
    fake.tags.set(OTHER, 'sha256:build1');
    fake.images.delete('sha256:build2');
    await builder.restore();
    expect(fake.tags.get(REF)).toBe(RELEASE);
    expect(fake.tags.has(OTHER)).toBe(false);
    expect([...fake.images]).toEqual([RELEASE]);
  });

  it('takes the engine turn before it touches docker', async () => {
    const fake = fakeDocker();
    const order: string[] = [];
    const builder = createVrtImageBuilder(
      (args, timeout) => {
        order.push(args[0]!);
        return fake.docker(args, timeout);
      },
      '/devkit',
      () => {
        order.push('turn');
        return Promise.resolve();
      },
    );
    await builder.build(REF);
    expect(order[0]).toBe('turn');
    await builder.restore();
  });

  it('throws naming the reference when the retag fails, and keeps it for a retry', async () => {
    const fake = fakeDocker({ [REF]: RELEASE });
    const builder = createVrtImageBuilder(fake.docker, '/devkit');
    await builder.build(REF);
    fake.failOn.prefix = 'tag';
    await expect(builder.restore()).rejects.toThrow(`${REF} (to ${RELEASE})`);
    fake.failOn.prefix = undefined;
    await builder.restore();
    expect(fake.tags.get(REF)).toBe(RELEASE);
  });

  it('refuses to build when the record step cannot read the daemon', async () => {
    const fake = fakeDocker({ [REF]: RELEASE });
    fake.failOn.prefix = 'image inspect';
    const builder = createVrtImageBuilder(fake.docker, '/devkit');
    await expect(builder.build(REF)).rejects.toThrow(/docker image inspect .* failed/);
    expect(fake.calls.some((c) => c.startsWith('build'))).toBe(false);
  });
});
