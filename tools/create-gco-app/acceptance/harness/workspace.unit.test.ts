/**
 * Unit coverage for `copyScaffold`'s symlink contract.
 *
 * A Phase-3 copy is only isolated if its `node_modules` still resolves inside
 * ITSELF. `fs.cp` does not do that by default: it resolves every relative
 * symlink against the source directory and writes an ABSOLUTE path into the
 * copy, so a copied pnpm store points back at the scaffold it came from. The
 * observable damage arrives much later and looks like nothing to do with
 * copying — the first `pnpm <script>` in the copy re-links the workspace
 * packages but not the virtual store, leaving two resolutions of the same
 * dependency and, for React, an "Invalid hook call … more than one copy of
 * React" at SSR prerender.
 *
 * These tests are deliberately not acceptance tests: the invariant is one flag
 * on one call, and it must be guarded by something that runs in seconds on
 * every `pnpm test`, not by a 20-minute T3 row.
 */

import {
  mkdir,
  readdir,
  readlink,
  realpath,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanupAll, copyScaffold, makeScenarioDir } from './workspace.js';

/**
 * The two link shapes, verbatim from a real pnpm workspace, that diverged in
 * the wild: the one a WORKSPACE PACKAGE resolves through, and the one a
 * dependency inside the VIRTUAL STORE resolves through. Keyed by their
 * location relative to the project root.
 */
const PNPM_LINKS = {
  'pkg/node_modules/dep': '../../node_modules/.pnpm/dep@1.0.0/node_modules/dep',
  'node_modules/.pnpm/consumer@1.0.0/node_modules/dep':
    '../../dep@1.0.0/node_modules/dep',
} as const;

/** Where both links above must land. */
const STORE_DEP = 'node_modules/.pnpm/dep@1.0.0/node_modules/dep';

/**
 * A link that ESCAPES the project, standing in for what `useLocalDeps`
 * materializes for each `link:`ed devkit package: relative text with enough
 * `..` to climb out of the project and back down to an external target. This is
 * the shape the depth invariant exists for — the store links above are
 * project-internal and survive any depth.
 */
const ESCAPING_LINK = 'node_modules/@galanov-and-co/external-dep';

/** Build a miniature pnpm-shaped project carrying `PNPM_LINKS`. */
async function makeStoreShapedScaffold(slug: string): Promise<string> {
  const scenarioDir = await makeScenarioDir(slug);
  const projectDir = path.join(scenarioDir, 'acceptance-app');
  await mkdir(path.join(projectDir, STORE_DEP), { recursive: true });
  await writeFile(
    path.join(projectDir, STORE_DEP, 'index.js'),
    'module.exports = 1;\n',
  );
  for (const [link, target] of Object.entries(PNPM_LINKS)) {
    const abs = path.join(projectDir, link);
    await mkdir(path.dirname(abs), { recursive: true });
    await symlink(target, abs);
  }
  return projectDir;
}

/**
 * Add `ESCAPING_LINK` to a scaffold, pointing at `externalTarget` by a RELATIVE
 * path — the same way `useLocalDeps` writes its `link:` overrides. Returns the
 * external target so the caller can assert the copy still reaches it.
 */
async function addEscapingLink(
  projectDir: string,
  externalTarget: string,
): Promise<string> {
  await mkdir(externalTarget, { recursive: true });
  await writeFile(path.join(externalTarget, 'index.js'), 'module.exports = 2;\n');
  const linkPath = path.join(projectDir, ESCAPING_LINK);
  await mkdir(path.dirname(linkPath), { recursive: true });
  await symlink(path.relative(path.dirname(linkPath), externalTarget), linkPath);
  return realpath(externalTarget);
}

describe('copyScaffold', () => {
  afterAll(async () => {
    await cleanupAll();
  });

  it('copies relative symlinks verbatim instead of absolutising them', async () => {
    const source = await makeStoreShapedScaffold('workspace-unit-verbatim');
    const copy = await copyScaffold(source, { label: 'verbatim' });

    for (const [link, target] of Object.entries(PNPM_LINKS)) {
      await expect(readlink(path.join(copy, link))).resolves.toBe(target);
    }
  });

  it('resolves every copied link inside the copy, never back into the source', async () => {
    const source = await makeStoreShapedScaffold('workspace-unit-isolation');
    const copy = await copyScaffold(source, { label: 'isolation' });

    // The discriminating assertion: with `fs.cp`'s default symlink handling
    // both of these realpath into `source`, and the copy silently executes the
    // shared scaffold's packages. Asserting only the link TEXT is not enough —
    // a link can be verbatim and still dangle.
    const expected = await realpath(path.join(copy, STORE_DEP));
    for (const link of Object.keys(PNPM_LINKS)) {
      await expect(
        realpath(path.join(copy, link)),
        `${link} must resolve inside the copy`,
      ).resolves.toBe(expected);
    }
  });

  it('keeps a project-ESCAPING relative link pointing at the same external target', async () => {
    // The property the depth invariant exists to preserve, and the one the
    // store-internal links above cannot show: a link whose target lies outside
    // the copied tree must still reach that target from the copy.
    const source = await makeStoreShapedScaffold('workspace-unit-escaping');
    const external = await addEscapingLink(
      source,
      path.join(path.dirname(path.dirname(source)), 'external-devkit', 'pkg'),
    );
    const copy = await copyScaffold(source, { label: 'escaping' });

    await expect(
      realpath(path.join(copy, ESCAPING_LINK)),
      'the escaping link must still resolve to the external target',
    ).resolves.toBe(external);
  });

  it('rejects a copy that would sit DEEPER than its source', async () => {
    // The damaging direction, and the realistic regression: `copyScaffold`
    // gaining one more path segment under `destParent`. The escaping links
    // then carry too few `..` to reach `/`, land mid-path, and dangle.
    // A source one level ABOVE the usual `<suiteRoot>/<mkdtemp>/<name>` makes
    // the copy relatively deeper by exactly that one segment.
    const shallowSource = await makeScenarioDir('workspace-unit-deeper');

    await expect(
      copyScaffold(shallowSource, { label: 'deeper' }),
    ).rejects.toThrow(/must equal the copy's depth/);
  });

  it('rejects a copy that would sit SHALLOWER than its source', async () => {
    // Harmless in practice (`..` clamps at `/`, so the links still resolve),
    // but equality is the invariant the construction guarantees, so a source
    // below the expected depth is a caller error too.
    const scenarioDir = await makeScenarioDir('workspace-unit-shallower');
    const nested = path.join(scenarioDir, 'acceptance-app', 'nested');
    await mkdir(nested, { recursive: true });

    await expect(copyScaffold(nested, { label: 'shallower' })).rejects.toThrow(
      /must equal the copy's depth/,
    );
  });

  it('leaves no orphan directory behind when the depth guard rejects', async () => {
    // The guard runs BEFORE `mkdtemp`, so a rejected copy must not have
    // created a temp dir — `withMutatedCopy`'s `finally` cannot reach one,
    // since the throw happens outside its `try`.
    const shallowSource = await makeScenarioDir('workspace-unit-orphan');
    const before = await readdir(path.dirname(shallowSource));

    await expect(copyScaffold(shallowSource, { label: 'orphan' })).rejects.toThrow();

    await expect(readdir(path.dirname(shallowSource))).resolves.toEqual(before);
  });
});
