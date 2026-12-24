// `overridesFor` is the one place that decides which databases bring the
// dependency floors (gco-devkit#637); `addDatabase` must defer to it rather than
// re-encode the rule. Here `overridesFor` is widened to give a Postgres database
// every floor, the mobile app's included, which the real rule gives only with a
// mobile app: were `addDatabase` to keep its own copy of the rule, `create`
// would emit a floor for a Postgres project while a Postgres `add` skipped it —
// the create/add gap gco-devkit#637 closed for D1.
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';

vi.mock('./dependencies/sources.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./dependencies/sources.js')>();
  return {
    ...actual,
    overridesFor: (
      components: readonly { type: string }[],
      databases: readonly { type: string }[],
    ) =>
      components.length > 0 || databases.length > 0 ? [...actual.DEPENDENCY_OVERRIDES] : [],
  };
});

const { createProject } = await import('./create.js');
const { DEPENDENCY_OVERRIDES } = await import('./dependencies/sources.js');
const { addDatabase } = await import('./add.js');

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('addDatabase overrides gate', () => {
  it('follows overridesFor when it counts a Postgres database', async () => {
    const targetDir = path.join(
      tmpdir(),
      `cga-overrides-gate-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'ws-overrides',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    await addDatabase('postgres', 'main', { projectRoot: targetDir, skipWorkflowRender: true });

    const parsed = parseYaml(
      await readFile(path.join(targetDir, 'pnpm-workspace.yaml'), 'utf-8'),
    ) as { overrides?: Record<string, string> };
    expect(parsed.overrides).toMatchObject(
      Object.fromEntries(DEPENDENCY_OVERRIDES.map((o) => [o.selector, o.floor])),
    );
    expect(parsed.overrides).toHaveProperty(['@expo/fingerprint>minimatch']);
  }, 180_000);
});
