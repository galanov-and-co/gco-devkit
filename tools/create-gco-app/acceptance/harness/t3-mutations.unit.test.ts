/**
 * Unit coverage for `mutateStaleOverride` — the Phase-3 mutation behind the
 * `deps:overrides:check` negative row.
 *
 * WHY A UNIT TEST FOR A MUTATION. The row it feeds asserts an exit code, and an
 * exit code is a poor witness: `check-stale-overrides@3` reserves **2** for
 * "could not do its job", and a `pnpm.overrides` block in the root
 * `package.json` is one of the things it refuses on —
 *
 *   package.json carries `pnpm.overrides` — pnpm 11 reads dependency-resolution
 *   settings from pnpm-workspace.yaml ONLY and ignores this block, so it
 *   suppresses nothing while reading as active mitigation.
 *
 * — so a mutation that writes that block provokes the refusal rather than the
 * staleness verdict, and the row goes non-zero without ever grading the defect
 * it claims to inject (gco-devkit#501). The mutation must therefore write the
 * workspace half and ONLY the workspace half, and that is cheap to assert here,
 * on every `pnpm test`, instead of once inside a multi-hour T3 run.
 *
 * The absent-workspace case is asserted too: the old form skipped the write
 * silently when `pnpm-workspace.yaml` was missing, which produced an unmutated
 * copy and a row that graded a healthy scaffold.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { mutateStaleOverride, STALE_OVERRIDE_NAME, STALE_OVERRIDE_VERSION } from './t3-mutations.js';

const created: string[] = [];

async function makeProject(options: { workspace: boolean }): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gco-mutate-override-'));
  created.push(dir);
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture-app', private: true, version: '0.0.0' }, null, 2) + '\n',
    'utf-8',
  );
  if (options.workspace) {
    await writeFile(
      path.join(dir, 'pnpm-workspace.yaml'),
      "packages:\n  - 'apps/*'\n",
      'utf-8',
    );
  }
  return dir;
}

afterEach(async () => {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe('mutateStaleOverride', () => {
  it('leaves the root package.json byte-for-byte unchanged', async () => {
    const dir = await makeProject({ workspace: true });
    const pkgPath = path.join(dir, 'package.json');
    const before = await readFile(pkgPath, 'utf-8');

    await mutateStaleOverride(dir);

    // Whole value, not a `pnpm.overrides` spot-check: any write into
    // package.json is a write the checker may refuse on, now or later.
    expect(await readFile(pkgPath, 'utf-8')).toBe(before);
  });

  it('adds exactly one overrides entry to pnpm-workspace.yaml and changes nothing else', async () => {
    const dir = await makeProject({ workspace: true });
    const wsPath = path.join(dir, 'pnpm-workspace.yaml');

    await mutateStaleOverride(dir);

    expect(parse(await readFile(wsPath, 'utf-8'))).toEqual({
      packages: ['apps/*'],
      overrides: { [STALE_OVERRIDE_NAME]: STALE_OVERRIDE_VERSION },
    });
  });

  it('refuses when the project carries no pnpm-workspace.yaml', async () => {
    const dir = await makeProject({ workspace: false });

    await expect(mutateStaleOverride(dir)).rejects.toThrow(
      `mutateStaleOverride: ${path.join(dir, 'pnpm-workspace.yaml')} does not exist, so the ` +
        'mutation would leave the copy unmutated and the row would grade a healthy scaffold.',
    );
  });
});
