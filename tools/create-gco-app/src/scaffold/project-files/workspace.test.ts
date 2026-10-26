/**
 * `ensureDependencyOverrides` — the `add` path's writer for the
 * `DEPENDENCY_OVERRIDES` floors (gco-devkit#593). `create` renders them into
 * `pnpm-workspace.yaml` once a component or a D1 database exists; `add` amends
 * the YAML document and never re-renders, so the first of them added to a
 * root-only project needs this to bring the floor with it. The create-then-add rows live in
 * `create.integration.test.ts`; these pin the amender's edges on hand-written
 * workspaces, asserted as whole files.
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEPENDENCY_OVERRIDES } from '../../dependencies/sources.js';
import { ensureDependencyOverrides } from './workspace.js';

const [UNDICI] = DEPENDENCY_OVERRIDES;

/** Any component calls for the floors; see `overridesFor`. */
const WORKER = [{ type: 'worker' }];

const RENDERED_ENTRY =
  `  # ${UNDICI!.reason}\n` +
  `  # RETIRE: ${UNDICI!.expiry}\n` +
  `  '${UNDICI!.selector}': ${UNDICI!.floor}\n`;

async function workspaceWith(content: string): Promise<{ root: string; wsPath: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'cga-ws-overrides-'));
  const wsPath = path.join(root, 'pnpm-workspace.yaml');
  await writeFile(wsPath, content, 'utf-8');
  return { root, wsPath };
}

describe('ensureDependencyOverrides', () => {
  it('appends an overrides block to a workspace that has none', async () => {
    const { root, wsPath } = await workspaceWith('packages:\n  - e2e\n');

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(
      `packages:\n  - e2e\noverrides:\n${RENDERED_ENTRY}`,
    );
  });

  // `overrides:` with nothing under it parses as a null value, not a missing
  // key and not a mapping. It is an empty block a person left behind, so it is
  // filled rather than refused.
  it('fills an overrides key that has nothing under it', async () => {
    const { root, wsPath } = await workspaceWith('packages:\n  - e2e\noverrides:\n');

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(
      `packages:\n  - e2e\noverrides:\n${RENDERED_ENTRY}`,
    );
  });

  it('adds the floor beside existing link: entries, keeping them and their comment', async () => {
    const original =
      'packages:\n  - e2e\n' +
      'overrides:\n' +
      '  # linked by scaffold:dev\n' +
      '  "@galanov-and-co/issues": link:../issues\n';
    const { root, wsPath } = await workspaceWith(original);

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(`${original}${RENDERED_ENTRY}`);
  });

  it("leaves a project's own edit of the floor alone, byte for byte", async () => {
    const original = "packages:\n  - e2e\noverrides:\n  'undici@7': ^7.30.0\n";
    const { root, wsPath } = await workspaceWith(original);

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(original);
  });

  // The file is not rewritten at all when nothing is missing, not merely
  // re-serialised: a YAML round trip is not byte-stable (four-space indents
  // become two, stacked blank lines collapse), so a pass that always wrote would
  // reformat a project's hand-kept workspace on every `add`.
  it('does not rewrite a workspace that already carries every floor, however it is formatted', async () => {
    const original = "packages:\n    - e2e\n\n\noverrides:\n    'undici@7':   ^7.29.0\n";
    const { root, wsPath } = await workspaceWith(original);

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(original);
  });

  it('writes nothing for a project with no components and no databases', async () => {
    const original = 'packages:\n  - e2e\n';
    const { root, wsPath } = await workspaceWith(original);

    await ensureDependencyOverrides(root, [], []);

    expect(await readFile(wsPath, 'utf-8')).toBe(original);
  });

  // gco-devkit#637: wrangler's miniflare 5 pins undici 7.29.1, below the floor,
  // so the first D1 database of a root-only project brings it too.
  it('appends the floor for a project whose only resource is a d1 database', async () => {
    const { root, wsPath } = await workspaceWith('packages:\n  - e2e\n');

    await ensureDependencyOverrides(root, [], [{ type: 'd1' }]);

    expect(await readFile(wsPath, 'utf-8')).toBe(
      `packages:\n  - e2e\noverrides:\n${RENDERED_ENTRY}`,
    );
  });

  it('writes nothing for a project whose only resource is a postgres database', async () => {
    const original = 'packages:\n  - e2e\n';
    const { root, wsPath } = await workspaceWith(original);

    await ensureDependencyOverrides(root, [], [{ type: 'postgres' }]);

    expect(await readFile(wsPath, 'utf-8')).toBe(original);
  });

  it('is idempotent: a second call writes nothing', async () => {
    const { root, wsPath } = await workspaceWith('packages:\n  - e2e\n');
    await ensureDependencyOverrides(root, WORKER, []);
    const once = await readFile(wsPath, 'utf-8');

    await ensureDependencyOverrides(root, WORKER, []);

    expect(await readFile(wsPath, 'utf-8')).toBe(once);
  });
});
