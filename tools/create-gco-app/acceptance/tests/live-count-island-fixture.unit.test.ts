/**
 * The live-count island is an acceptance fixture (phase-7-cldr-data.md step 4): no template emits it. A fresh
 * scaffold with every component type is listed file by file, and neither a fixture file nor its budget entry may
 * appear.
 */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { createProject } from '../../src/create.js';
import { LIVE_COUNT_FIXTURE } from '../harness/live-count-island.js';

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(path.join(dir, entry.name), relative)));
    else files.push(relative);
  }
  return files;
}

describe('a fresh scaffold never emits the live-count fixture', () => {
  it('lists no fixture file, no live-count path, and no live-count budget entry', async () => {
    const parent = await mkdtemp(path.join(tmpdir(), 'cga-live-count-absent-'));
    dirs.push(parent);
    const targetDir = path.join(parent, 'app');
    await createProject({
      projectName: 'app',
      org: 'test-org',
      domain: 'app.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['api'], mobile: ['app'] },
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    const files = await listFiles(targetDir);
    const fixtureNames = new Set((await listFiles(LIVE_COUNT_FIXTURE)).map((file) => path.basename(file)));
    // Not vacuous: the fixture has its island, pages and declared types, and the scaffold has a frontend.
    expect([...fixtureNames]).toEqual(expect.arrayContaining(['LiveCount.svelte', 'hy.astro', 'pattern-types.ts']));
    expect(files).toContain(path.join('frontend', 'main', 'performance-budgets.json'));
    expect(files.filter((file) => /live-count/i.test(file) || fixtureNames.has(path.basename(file)))).toEqual([]);
    const budgets = await readFile(path.join(targetDir, 'frontend', 'main', 'performance-budgets.json'), 'utf-8');
    expect(budgets).not.toMatch(/live-count/);
  }, 120_000);
});
