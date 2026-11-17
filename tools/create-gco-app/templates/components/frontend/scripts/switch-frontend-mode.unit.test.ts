import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MODE_BUILD_ARTIFACTS, removeStaleModeArtifacts } from './mode-artifacts.ts';
import { dependencyPnpmArgs } from './dependency-install.ts';
import { compatibilityDateFor, renderWranglerTomlTemplate } from './wrangler-template.ts';

describe('renderWranglerTomlTemplate', () => {
  it.each(['static', 'ssr'])('substitutes every mode-template token for %s', (mode) => {
    const template = [
      `# ${mode}`,
      'name = "{{WORKER_NAME}}"',
      'compatibility_date = "{{COMPATIBILITY_DATE}}"',
    ].join('\n');

    const rendered = renderWranglerTomlTemplate(template, {
      workerName: 'acceptance-main',
      compatibilityDate: '2026-08-04',
    });

    expect(rendered).toContain('name = "acceptance-main"');
    expect(rendered).toContain('compatibility_date = "2026-08-04"');
    expect(rendered).not.toContain('{{');
  });
});

describe('dependencyPnpmArgs', () => {
  it('installs catalog specs without a frozen lockfile, which CI would impose', () => {
    // The static set as the switch writes it (getDependencyChanges('static')).
    const install = ['satori@catalog:', 'satori-html@catalog:', '@resvg/resvg-js@catalog:'];
    const remove = ['workers-og', '@astrojs/cloudflare', '@cloudflare/workers-types'];
    expect(dependencyPnpmArgs(install, remove)).toEqual(['install', '--no-frozen-lockfile']);
  });

  it('installs a removal-only change without a frozen lockfile too', () => {
    expect(dependencyPnpmArgs([], ['satori'])).toEqual(['install', '--no-frozen-lockfile']);
  });

  it('adds a spec with no version by name, and runs nothing when nothing changed', () => {
    expect(dependencyPnpmArgs(['satori', 'workers-og@^0.0.27'], [])).toEqual([
      'add',
      '--save-dev',
      'satori',
    ]);
    expect(dependencyPnpmArgs([], [])).toBeUndefined();
  });
});

describe('compatibilityDateFor', () => {
  const today = new Date('2026-10-02T05:00:00Z');

  it('holds today back to the newest date the installed runtime supports', () => {
    expect(compatibilityDateFor(today, '2026-09-23')).toBe('2026-09-23');
  });

  it('writes today when the runtime supports it or reports no date', () => {
    expect(compatibilityDateFor(today, '2026-10-02')).toBe('2026-10-02');
    expect(compatibilityDateFor(today, '2026-12-01')).toBe('2026-10-02');
    expect(compatibilityDateFor(today, undefined)).toBe('2026-10-02');
  });
});

/**
 * A mode switch must not leave the previous mode's build outputs standing.
 *
 * The one that bites is `.wrangler/deploy/config.json`: the Cloudflare adapter
 * writes it during an SSR build, pointing at `dist/server/wrangler.json`. A
 * switch to static rebuilds `dist/` without that file, and `wrangler dev` then
 * refuses to start at all —
 *
 *   There is a deploy configuration at ".wrangler/deploy/config.json".
 *   But the redirected configuration path it points to,
 *   "dist/server/wrangler.json", does not exist.
 *
 * — while `astro build`, `astro preview` and `quality:local` all stay green,
 * because none of them starts a Worker. `.wrangler/` is gitignored, so the
 * stale file is not drift either.
 */
describe('removeStaleModeArtifacts', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'switch-frontend-mode-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('names exactly the artifacts a switch invalidates', () => {
    // Pinned as a whole value: this list is the contract the removal keeps, and
    // a silently emptied list would make every assertion below vacuous.
    expect([...MODE_BUILD_ARTIFACTS]).toEqual(['.wrangler/deploy/config.json']);
  });

  it('removes the adapter deploy redirect and reports it', async () => {
    const redirect = path.join(root, '.wrangler/deploy/config.json');
    await fs.mkdir(path.dirname(redirect), { recursive: true });
    await fs.writeFile(redirect, '{"configPath":"../../dist/server/wrangler.json"}', 'utf8');

    expect(await removeStaleModeArtifacts(root)).toEqual(['.wrangler/deploy/config.json']);
    await expect(fs.access(redirect)).rejects.toThrow();
  });

  it('is a no-op, reporting nothing, when no artifact is present', async () => {
    // The switch runs on a tree that has never been built, and on one switched
    // twice in a row; neither may fail and neither may claim a removal.
    expect(await removeStaleModeArtifacts(root)).toEqual([]);
  });
});
